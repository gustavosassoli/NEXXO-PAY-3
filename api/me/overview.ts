import { json } from '../_lib/http.js';
import { requireSession } from '../_lib/session.js';
import { sql } from '../_lib/db.js';
import { withErrorHandler } from '../_lib/handler.js';
import { checkRateLimit, RATE_LIMIT_CONFIGS } from '../_lib/rateLimit.js';

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'Método não permitido.' }, 405);

  const session = await requireSession(request);
  if (session instanceof Response) return session;

  // Rate limiting: 60 req/min per user
  const rateLimitResult = await checkRateLimit(session.userId, RATE_LIMIT_CONFIGS.overview);
  if (!rateLimitResult.allowed) {
    const headers = new Headers({
      'X-RateLimit-Limit': RATE_LIMIT_CONFIGS.overview.maxRequests.toString(),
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

  const [profile] = await sql`
    SELECT u.id, u.display_name, w.address AS wallet_address
    FROM users u
    JOIN wallets w ON w.user_id = u.id AND w.is_primary = true
    WHERE u.id = ${session.userId}
    LIMIT 1
  `;
  const positions = await sql`
    SELECT ap.asset_symbol, ap.decimals, ap.amount, ap.chain_id, ap.observed_at
    FROM asset_positions ap
    JOIN wallets w ON w.id = ap.wallet_id
    WHERE w.user_id = ${session.userId}
    ORDER BY ap.asset_symbol
  `;
  const activities = await sql`
    SELECT id, status, asset_symbol, asset_decimals, asset_amount, pix_amount_cents,
      merchant_name, crypto_tx_hash, pix_end_to_end_id, created_at
    FROM payments
    WHERE user_id = ${session.userId}
    ORDER BY created_at DESC
    LIMIT 20
  `;

  return json({ profile, positions, activities });
}

export default { fetch: withErrorHandler(handler) };