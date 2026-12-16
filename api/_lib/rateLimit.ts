import { sql } from './db.js';

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfter?: number;
}

/**
 * Rate limiting baseado em IP com janela deslizante usando tabela rate_limits no PostgreSQL.
 * Usa algoritmo de janela fixa com limpeza de entradas antigas.
 */
export async function checkRateLimit(
  identifier: string,
  config: RateLimitConfig
): Promise<RateLimitResult> {
  const { windowMs, maxRequests, keyPrefix = 'api' } = config;
  const key = `${keyPrefix}:${identifier}`;
  const windowSeconds = Math.ceil(windowMs / 1000);
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - windowSeconds;

  // Limpa entradas antigas e conta requisições na janela atual
  const result = await sql`
    WITH cleaned AS (
      DELETE FROM rate_limits
      WHERE window_start < ${windowStart}
    ),
    counted AS (
      SELECT COALESCE(SUM(request_count), 0) as total
      FROM rate_limits
      WHERE key = ${key} AND window_start >= ${windowStart}
    ),
    upserted AS (
      INSERT INTO rate_limits (key, window_start, request_count)
      VALUES (${key}, ${now}, 1)
      ON CONFLICT (key, window_start) DO UPDATE SET
        request_count = rate_limits.request_count + 1,
        updated_at = now()
      RETURNING request_count
    )
    SELECT
      COALESCE((SELECT request_count FROM upserted), (SELECT total + 1 FROM counted)) as current_count,
      ${windowStart + windowSeconds} as reset_at
  `;

  const currentCount = Number(result[0]?.current_count || 1);
  const resetAt = Number(result[0]?.reset_at || (now + windowSeconds)) * 1000;
  const allowed = currentCount <= maxRequests;
  const remaining = Math.max(0, maxRequests - currentCount);

  if (!allowed) {
    const retryAfter = Math.ceil((resetAt - Date.now()) / 1000);
    return { allowed: false, remaining: 0, resetAt, retryAfter: Math.max(1, retryAfter) };
  }

  return { allowed: true, remaining, resetAt };
}

/**
 * Configurações padrão de rate limiting por endpoint
 */
export const RATE_LIMIT_CONFIGS = {
  // Auth challenge: 10 req/min per IP + 5 req/min per address
  challengeIp: { windowMs: 60_000, maxRequests: 10, keyPrefix: 'challenge:ip' },
  challengeAddr: { windowMs: 60_000, maxRequests: 5, keyPrefix: 'challenge:addr' },

  // Auth verify: 20 req/min per IP
  verify: { windowMs: 60_000, maxRequests: 20, keyPrefix: 'verify:ip' },

  // Overview: 60 req/min per user
  overview: { windowMs: 60_000, maxRequests: 60, keyPrefix: 'overview:user' },

  // Payment endpoints - moderados
  payments: { windowMs: 60_000, maxRequests: 30, keyPrefix: 'payments' }, // 30 req/min

  // Default para outros endpoints
  default: { windowMs: 60_000, maxRequests: 100, keyPrefix: 'api' }, // 100 req/min
} as const;

/**
 * Check rate limit for challenge endpoint (dual: IP + address)
 */
export async function checkChallengeRateLimit(
  ip: string,
  address: string
): Promise<{ ipAllowed: boolean; addrAllowed: boolean; ipRetryAfter?: number; addrRetryAfter?: number }> {
  const [ipResult, addrResult] = await Promise.all([
    checkRateLimit(ip, RATE_LIMIT_CONFIGS.challengeIp),
    checkRateLimit(address.toLowerCase(), RATE_LIMIT_CONFIGS.challengeAddr),
  ]);

  return {
    ipAllowed: ipResult.allowed,
    addrAllowed: addrResult.allowed,
    ipRetryAfter: ipResult.retryAfter,
    addrRetryAfter: addrResult.retryAfter,
  };
}

/**
 * Middleware helper para aplicar rate limiting em handlers
 */
export function withRateLimit(
  handler: (request: Request, rateLimitInfo: RateLimitResult) => Promise<Response>,
  config: RateLimitConfig
) {
  return async (request: Request): Promise<Response> => {
    // Extrai IP do cliente (considera proxies)
    const forwardedFor = request.headers.get('x-forwarded-for');
    const ip = forwardedFor?.split(',')[0]?.trim() ||
               request.headers.get('x-real-ip') ||
               'unknown';

    const rateLimitResult = await checkRateLimit(ip, config);

    // Headers de rate limit
    const headers = new Headers({
      'X-RateLimit-Limit': config.maxRequests.toString(),
      'X-RateLimit-Remaining': rateLimitResult.remaining.toString(),
      'X-RateLimit-Reset': Math.ceil(rateLimitResult.resetAt / 1000).toString(),
    });

    if (!rateLimitResult.allowed) {
      headers.set('Retry-After', (rateLimitResult.retryAfter || 60).toString());
      return new Response(JSON.stringify({
        error: 'Muitas requisições. Tente novamente mais tarde.',
        retryAfter: rateLimitResult.retryAfter
      }), {
        status: 429,
        headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
      });
    }

    const response = await handler(request, rateLimitResult);

    // Adiciona headers de rate limit à resposta
    for (const [key, value] of headers) {
      response.headers.set(key, value);
    }

    return response;
  };
}