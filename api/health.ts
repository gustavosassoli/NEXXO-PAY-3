import { json } from './_lib/http.js';
import { withErrorHandler } from './_lib/handler.js';

async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET') return json({ error: 'Método não permitido.' }, 405);
  return json({ service: 'nexxo-pay-api', status: 'ok', timestamp: new Date().toISOString() });
}

export default { fetch: withErrorHandler(handler) };
