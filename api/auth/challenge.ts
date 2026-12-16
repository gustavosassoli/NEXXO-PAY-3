import { getAddress, isAddress, sha256 } from 'viem';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import { sql } from '../_lib/db.js';
import { badRequest, json } from '../_lib/http.js';
import { withErrorHandler } from '../_lib/handler.js';
import { checkChallengeRateLimit, checkRateLimit, RATE_LIMIT_CONFIGS } from '../_lib/rateLimit.js';

const CHAIN_ID = 137;
const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';
const EXPIRATION_MINUTES = 5;

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);

  const body = await request.json().catch(() => null);
  const address = body?.address;
  if (typeof address !== 'string' || !isAddress(address)) {
    return badRequest('Endereço de carteira inválido.');
  }

  let normalizedAddress: string;
  try {
    normalizedAddress = getAddress(address);
  } catch {
    return badRequest('Endereço de carteira inválido.');
  }

  // Rate limiting: 10 req/min per IP + 5 req/min per address
  const forwardedFor = request.headers.get('x-forwarded-for');
  const ip = forwardedFor?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';

  const rateLimitResult = await checkChallengeRateLimit(ip, normalizedAddress);
  if (!rateLimitResult.ipAllowed || !rateLimitResult.addrAllowed) {
    const retryAfter = Math.max(rateLimitResult.ipRetryAfter || 0, rateLimitResult.addrRetryAfter || 0);
    const headers = new Headers({
      'X-RateLimit-Limit': '10',
      'X-RateLimit-Remaining': '0',
      'Retry-After': retryAfter.toString(),
    });
    return new Response(JSON.stringify({
      error: 'Muitas requisições. Tente novamente mais tarde.',
      retryAfter,
    }), {
      status: 429,
      headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' },
    });
  }

  const origin = process.env.NEXXO_APP_ORIGIN || new URL(request.url).origin;
  const nonce = generateSiweNonce();
  const now = new Date();
  const expirationTime = new Date(now.getTime() + EXPIRATION_MINUTES * 60_000);

  const siweMessage = createSiweMessage({
    domain: new URL(origin).host,
    uri: origin,
    address: normalizedAddress,
    statement: STATEMENT,
    version: '1',
    chainId: CHAIN_ID,
    nonce,
    issuedAt: now,
    expirationTime,
  });

  // siweMessage is already a formatted SIWE string, use it directly for hash
  const messageHash = await sha256(new TextEncoder().encode(siweMessage));

  await sql`DELETE FROM auth_nonces WHERE expires_at < now() OR consumed_at IS NOT NULL`;
  await sql`
    INSERT INTO auth_nonces (nonce, address, expires_at, message_hash)
    VALUES (${nonce}, ${normalizedAddress}, ${expirationTime}, ${messageHash})
  `;

  return json({ message: siweMessage, nonce, expiresAt: expirationTime.toISOString(), chainId: CHAIN_ID });
}

export default { fetch: withErrorHandler(handler) };