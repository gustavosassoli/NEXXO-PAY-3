import { SignJWT, jwtVerify } from 'jose';
import { unauthorized } from './http.js';

const issuer = 'nexxo-pay';
const audience = 'nexxo-pay-frontend';
export const JWT_EXPIRY_SECONDS = 30 * 60; // 30 minutes

function secret(): Uint8Array {
  const value = process.env.NEXXO_JWT_SECRET;
  if (!value || value.length < 32) {
    throw new Error('NEXXO_JWT_SECRET deve ter no mínimo 32 caracteres.');
  }
  return new TextEncoder().encode(value);
}

export async function createSession(userId: string, walletAddress: string): Promise<string> {
  return new SignJWT({ wallet: walletAddress })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(`${JWT_EXPIRY_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(secret());
}

export async function requireSession(request: Request): Promise<
  { userId: string; walletAddress: string } | Response
> {
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return unauthorized();

  try {
    const sec = secret();
    const { payload } = await jwtVerify(token, sec, { issuer, audience });
    // Token uses 'wallet' claim (set by verify handler), not 'walletAddress'
    if (!payload.sub || typeof payload.wallet !== 'string') return unauthorized('Sessão inválida: claims obrigatórias ausentes.');
    return { userId: payload.sub, walletAddress: payload.wallet };
  } catch (error) {
    // jose throws specific error classes - check error name/code
    const errorName = error?.constructor?.name || '';
    const errorCode = (error as any)?.code || '';
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';

    // Check for specific error types
    if (errorName === 'JWTExpired' || errorCode === 'ERR_JWT_EXPIRED' || errorMessage.includes('expired')) {
      return unauthorized('Token expirado.');
    }
    if (errorName === 'JWTClaimValidationFailed' || errorCode === 'ERR_JWT_CLAIM_VALIDATION_FAILED' || errorName === 'JWTInvalid' || errorCode === 'ERR_JWT_INVALID' || errorName === 'JWSSignatureVerificationFailed' || errorCode === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') {
      // Check the specific cause
      if (errorMessage.includes('aud') || errorMessage.includes('audience')) {
        return unauthorized('Audience inválida.');
      }
      if (errorMessage.includes('iss') || errorMessage.includes('issuer')) {
        return unauthorized('Issuer inválido.');
      }
      if (errorMessage.includes('signature') || errorMessage.includes('verification failed')) {
        return unauthorized('Assinatura do token inválida.');
      }
      if (errorMessage.includes('algorithm') || errorMessage.includes('alg')) {
        return unauthorized('Algoritmo não permitido.');
      }
    }
    return unauthorized('Sessão inválida ou expirada.');
  }
}
