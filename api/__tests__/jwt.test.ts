import { describe, it, expect, vi, beforeEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';
import { getAddress, sha256 } from 'viem';
import { SignJWT, jwtVerify } from 'jose';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import { privateKeyToAccount } from 'viem/accounts';

let verifyHandler: any;
let meHandler: any;

const CHAIN_ID = 137;
const JWT_SECRET = new TextEncoder().encode('test-secret-key-for-testing-only-32chars!!');
const JWT_ISSUER = 'nexxo-pay';
const JWT_AUDIENCE = 'nexxo-pay-frontend';
const JWT_EXPIRY_SECONDS = 30 * 60;

// Anvil test accounts (deterministic) - correct address/private key pairs
const ANVIL_ACCOUNT_0_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const ANVIL_ACCOUNT_0_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const ANVIL_ACCOUNT_1_PRIVATE_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const ANVIL_ACCOUNT_1_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';
const ORIGIN = 'http://localhost:3000';
const DOMAIN = 'localhost:3000';

function createTestSiweMessage(address: string, nonce: string, overrides: Partial<{
  domain: string;
  uri: string;
  chainId: number;
  statement: string;
  version: string;
  issuedAt: Date;
  expirationTime: Date;
}> = {}) {
  const now = new Date();
  return createSiweMessage({
    domain: overrides.domain || DOMAIN,
    uri: overrides.uri || ORIGIN,
    address: getAddress(address),
    statement: overrides.statement || STATEMENT,
    version: overrides.version || '1',
    chainId: overrides.chainId ?? CHAIN_ID,
    nonce,
    issuedAt: overrides.issuedAt || now,
    expirationTime: overrides.expirationTime || new Date(now.getTime() + 5 * 60 * 1000),
  });
}

async function signSiweMessage(message: any, privateKey: string): Promise<string> {
  const account = privateKeyToAccount(privateKey as `0x${string}`);
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  const signature = await account.signMessage({ message: messageString });
  return signature;
}

async function insertValidNonce(address: string, nonce: string, message: any, expiresInMs = 5 * 60 * 1000) {
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  const messageHash = await sha256(new TextEncoder().encode(messageString));
  await testDb.insertNonce(nonce, address, new Date(Date.now() + expiresInMs).toISOString(), messageHash);
}

async function getValidToken(): Promise<string> {
  const nonce = generateSiweNonce();
  const message = createTestSiweMessage(ANVIL_ACCOUNT_0_ADDRESS, nonce);
  await insertValidNonce(ANVIL_ACCOUNT_0_ADDRESS, nonce, message);
  const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

  const req = new Request('http://localhost:3000/api/auth/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, signature, address: ANVIL_ACCOUNT_0_ADDRESS }),
  });
  const res = await verifyHandler(req);
  const body = await res.json();
  return body.token;
}

// Import handlers once before all tests
beforeAll(async () => {
  const verifyMod = await import('../auth/verify.ts');
  const meMod = await import('../me/overview.ts');
  verifyHandler = verifyMod.default.fetch;
  meHandler = meMod.default.fetch;
});

beforeEach(() => {
  // testDb is cleared in setup.ts beforeEach
  // handlers are stateless, so we can reuse them
});

describe('JWT Validation', () => {
  it('rejects expired JWT', async () => {
    // Create a token with very short expiry (already expired)
    const expiredToken = await new SignJWT({ sub: 'test-user', wallet: ANVIL_ACCOUNT_0_ADDRESS })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('0s') // Expired immediately
      .setJti(crypto.randomUUID())
      .sign(JWT_SECRET);

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${expiredToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('expirado');
  });

  it('rejects JWT with wrong audience', async () => {
    const wrongAudienceToken = await new SignJWT({ sub: 'test-user', wallet: ANVIL_ACCOUNT_0_ADDRESS })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(JWT_ISSUER)
      .setAudience('wrong-audience')
      .setIssuedAt()
      .setExpirationTime('30m')
      .setJti(crypto.randomUUID())
      .sign(JWT_SECRET);

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${wrongAudienceToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('Audience');
  });

  it('rejects JWT with wrong issuer', async () => {
    const wrongIssuerToken = await new SignJWT({ sub: 'test-user', wallet: ANVIL_ACCOUNT_0_ADDRESS })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('wrong-issuer')
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('30m')
      .setJti(crypto.randomUUID())
      .sign(JWT_SECRET);

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${wrongIssuerToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('Issuer');
  });

  it('rejects JWT with wrong signature (tampered)', async () => {
    const validToken = await getValidToken();
    // Tamper with the token (change last character of signature)
    const parts = validToken.split('.');
    const tamperedSignature = parts[2].slice(0, -1) + (parts[2].slice(-1) === 'a' ? 'b' : 'a');
    const tamperedToken = `${parts[0]}.${parts[1]}.${tamperedSignature}`;

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${tamperedToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain('Assinatura do token inválida');
  });

  it('rejects JWT with algorithm none', async () => {
    // Create a token with alg: none (security vulnerability)
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'test-user', wallet: ANVIL_ACCOUNT_0_ADDRESS })).toString('base64url');
    const noneToken = `${header}.${payload}.`;

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${noneToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
  });

  it('accepts valid JWT', async () => {
    const validToken = await getValidToken();

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${validToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('profile');
    expect(body).toHaveProperty('positions');
    expect(body).toHaveProperty('activities');
  });

  it('JWT has correct claims structure', async () => {
    const validToken = await getValidToken();
    const { payload } = await jwtVerify(validToken, JWT_SECRET);

    expect(payload.iss).toBe(JWT_ISSUER);
    expect(payload.aud).toBe(JWT_AUDIENCE);
    expect(payload.sub).toBeDefined();
    expect(payload.jti).toBeDefined();
    expect(payload.exp).toBeDefined();
    expect(payload.iat).toBeDefined();
    expect(payload.wallet).toBe(getAddress(ANVIL_ACCOUNT_0_ADDRESS));
    expect(payload.exp - payload.iat).toBe(JWT_EXPIRY_SECONDS);
  });

  it('rejects JWT missing required claims', async () => {
    const incompleteToken = await new SignJWT({ sub: 'test-user' }) // missing wallet
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('30m')
      .setJti(crypto.randomUUID())
      .sign(JWT_SECRET);

    const req = new Request('http://localhost:3000/api/me/overview', {
      method: 'GET',
      headers: { 'authorization': `Bearer ${incompleteToken}` },
    });
    const res = await meHandler(req);
    expect(res.status).toBe(401);
  });
});