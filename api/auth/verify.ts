import { getAddress, isAddress, verifyMessage, sha256 } from 'viem';
import { parseSiweMessage } from 'viem/siwe';
import { sql } from '../_lib/db.js';
import { badRequest, json, unauthorized } from '../_lib/http.js';
import { withErrorHandler } from '../_lib/handler.js';
import { createSession, JWT_EXPIRY_SECONDS } from '../_lib/session.js';
import { checkRateLimit, RATE_LIMIT_CONFIGS } from '../_lib/rateLimit.js';

const CHAIN_ID = 137;
const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';
const JWT_ISSUER = 'nexxo-pay';
const JWT_AUDIENCE = 'nexxo-pay-frontend';

/**
 * Parse SIWE message from string or return object as-is
 */
function parseMessage(message: unknown): Record<string, unknown> | null {
  if (!message) return null;
  if (typeof message === 'string') {
    try {
      return parseSiweMessage(message) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (typeof message === 'object') {
    return message as Record<string, unknown>;
  }
  return null;
}

/**
 * Hash IP address with salt from JWT secret for audit logging
 * Returns first 16 chars of SHA-256(salt + ip) to avoid storing raw IPs
 */
async function hashIp(ip: string, jwtSecret: Uint8Array): Promise<string> {
  const salt = new TextDecoder().decode(jwtSecret).slice(0, 32);
  const hash = await sha256(new TextEncoder().encode(salt + ip));
  return hash.slice(0, 18); // '0x' + 16 chars
}

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  // Rate limiting: 20 req/min per IP
  const forwardedFor = request.headers.get('x-forwarded-for');
  const ip = forwardedFor?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';

  const rateLimitResult = await checkRateLimit(ip, RATE_LIMIT_CONFIGS.verify);
  if (!rateLimitResult.allowed) {
    const headers = new Headers({
      'X-RateLimit-Limit': RATE_LIMIT_CONFIGS.verify.maxRequests.toString(),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': Math.ceil(rateLimitResult.resetAt / 1000).toString(),
      'Retry-After': (rateLimitResult.retryAfter || 60).toString(),
    });
    return new Response(JSON.stringify({
      error: 'Muitas requisições. Tente novamente mais tarde.',
      retryAfter: rateLimitResult.retryAfter,
    }), {
      status: 429,
      headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
    });
  }

  const body = await request.json().catch(() => null);
  const { message, signature, address: addressFromBody } = body || {};

  // Parse message (accepts both formatted string and object)
  const parsedMessage = parseMessage(message);

  // Validação básica dos campos obrigatórios
  if (!parsedMessage) {
    return badRequest('Mensagem SIWE inválida ou ausente.');
  }
  if (!signature || typeof signature !== 'string') {
    return badRequest('Assinatura ausente ou inválida.');
  }

  const address = addressFromBody || parsedMessage.address;
  if (!address || typeof address !== 'string' || !isAddress(address)) {
    return badRequest('Endereço de carteira inválido na mensagem.');
  }
  const normalizedAddress = getAddress(address);

  // Validação dos campos críticos da mensagem SIWE
  const appOrigin = process.env.NEXXO_APP_ORIGIN || new URL(request.url).origin;
  const appHost = new URL(appOrigin).host;

  if (parsedMessage.domain !== appHost) {
    return badRequest('Domínio inválido na mensagem SIWE.');
  }
  if (parsedMessage.uri !== appOrigin) {
    return badRequest('URI inválida na mensagem SIWE.');
  }
  if (parsedMessage.chainId !== CHAIN_ID) {
    return badRequest(`Chain ID inválido. Esperado: ${CHAIN_ID}.`);
  }
  if (parsedMessage.address.toLowerCase() !== normalizedAddress.toLowerCase()) {
    return badRequest('Endereço na mensagem não confere com o endereço assinado.');
  }
  if (parsedMessage.statement !== STATEMENT) {
    return badRequest('Statement inválido na mensagem SIWE.');
  }
  if (parsedMessage.version !== '1') {
    return badRequest('Versão SIWE inválida.');
  }
  if (!parsedMessage.nonce || typeof parsedMessage.nonce !== 'string') {
    return badRequest('Nonce ausente na mensagem SIWE.');
  }
  if (!parsedMessage.issuedAt || !parsedMessage.expirationTime) {
    return badRequest('issuedAt ou expirationTime ausentes na mensagem SIWE.');
  }

  // Validação de tempo: issuedAt não pode ser no futuro, expirationTime não pode ser no passado
  const now = new Date();
  const issuedAt = new Date(parsedMessage.issuedAt);
  const expirationTime = new Date(parsedMessage.expirationTime);

  if (issuedAt > now) {
    return badRequest('issuedAt não pode estar no futuro.');
  }
  if (expirationTime < now) {
    return unauthorized('Mensagem SIWE expirada.');
  }

  // Verificação do hash da mensagem SIWE (replay protection)
  // O nonce foi armazenado com message_hash = SHA-256(messageString) no challenge
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  const messageHash = await sha256(new TextEncoder().encode(messageString));

  // Consumo atômico do nonce + verificação do message_hash
  const consumedNonce = await sql`
    UPDATE auth_nonces
    SET consumed_at = now()
    WHERE nonce = ${parsedMessage.nonce}
      AND address = ${normalizedAddress}
      AND consumed_at IS NULL
      AND expires_at > now()
      AND message_hash = ${messageHash}
    RETURNING nonce
  `;

  if (consumedNonce.length === 0) {
    return badRequest('Nonce inválido, já consumido, expirado ou mensagem alterada.');
  }

  // Verificação da assinatura usando viem
  const isValidSignature = await verifyMessage({
    address: normalizedAddress,
    message: messageString,
    signature: signature as `0x${string}`,
  });

  if (!isValidSignature) {
    return unauthorized('Assinatura inválida.');
  }

  // Criação/obtenção do usuário e carteira em transação única (CTE)
  // Lookup wallet by chain_id + lower(address) to avoid case issues
  // Never reassign wallet to different user
  const userResult = await sql`
    WITH wallet_lookup AS (
      SELECT w.user_id
      FROM wallets w
      WHERE w.chain_id = ${CHAIN_ID}
        AND lower(w.address) = lower(${normalizedAddress})
      LIMIT 1
    ),
    user_insert AS (
      INSERT INTO users (display_name)
      SELECT NULL
      WHERE NOT EXISTS (SELECT 1 FROM wallet_lookup)
      RETURNING id
    ),
    user_final AS (
      SELECT id FROM user_insert
      UNION ALL
      SELECT user_id FROM wallet_lookup
      LIMIT 1
    ),
    wallet_upsert AS (
      INSERT INTO wallets (user_id, address, chain_id, is_primary)
      SELECT u.id, ${normalizedAddress}, ${CHAIN_ID}, true
      FROM user_final u
      ON CONFLICT (chain_id, lower(address)) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        is_primary = true
      RETURNING user_id
    )
    SELECT user_id FROM wallet_upsert
    UNION ALL
    SELECT id FROM user_final
    LIMIT 1
  `;

  if (userResult.length === 0) {
    return unauthorized('Erro ao criar ou obter usuário.');
  }

  const userId = userResult[0].user_id;

  // Gera JWT usando session.ts centralizado
  const token = await createSession(userId, normalizedAddress);

  // Log de auditoria com IP hasheado
  const jwtSecret = await (async () => {
    const value = process.env.NEXXO_JWT_SECRET;
    if (!value || value.length < 32) {
      throw new Error('NEXXO_JWT_SECRET deve ter no mínimo 32 caracteres.');
    }
    return new TextEncoder().encode(value);
  })();

  const auditIp = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown';
  const hashedIp = await hashIp(auditIp, jwtSecret);
  const userAgent = request.headers.get('user-agent') || 'unknown';

  await sql`
    INSERT INTO auth_audit (user_id, wallet_address, action, ip, user_agent, success)
    VALUES (${userId}, ${normalizedAddress}, 'login', ${hashedIp}, ${userAgent}, true)
  `;

  return json({ token, expiresIn: JWT_EXPIRY_SECONDS });
}

export default { fetch: withErrorHandler(handler) };