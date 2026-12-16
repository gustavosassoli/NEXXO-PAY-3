import { describe, it, expect, vi, beforeEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';
import { getAddress, isAddress, verifyMessage, createWalletClient, custom, createPublicClient, http, sha256 } from 'viem';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import { privateKeyToAccount } from 'viem/accounts';
import { SignJWT, jwtVerify } from 'jose';

// The viem/hash import is mocked in setup.ts - we use sha256 from viem directly

// Import handler after mocks are set up
let verifyHandler: any;

// Anvil test accounts (deterministic) - correct address/private key pairs
// Anvil account 0
const ANVIL_ACCOUNT_0_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const ANVIL_ACCOUNT_0_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
// Anvil account 1
const ANVIL_ACCOUNT_1_PRIVATE_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const ANVIL_ACCOUNT_1_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

const CHAIN_ID = 137;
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

  // message is already a formatted SIWE string from createSiweMessage
  // Sign the message directly using account.signMessage
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  console.log('Signing message:', messageString);
  const signature = await account.signMessage({ message: messageString });
  console.log('Signature:', signature);
  return signature;
}

async function insertValidNonce(address: string, nonce: string, message: any, expiresInMs = 5 * 60 * 1000) {
  const messageString = typeof message === 'string' ? message : JSON.stringify(message);
  const messageHash = await sha256(new TextEncoder().encode(messageString));
  await testDb.insertNonce(nonce, address, new Date(Date.now() + expiresInMs).toISOString(), messageHash);
}

// Import handler once before all tests
beforeAll(async () => {
  const mod = await import('../auth/verify.ts');
  verifyHandler = mod.default.fetch;
});

beforeEach(() => {
  // testDb is cleared in setup.ts beforeEach
  // verifyHandler is stateless, so we can reuse it
});

describe('POST /api/auth/verify', () => {
  const validAddress = ANVIL_ACCOUNT_0_ADDRESS;
  const otherAddress = ANVIL_ACCOUNT_1_ADDRESS;

  it('returns 405 for non-POST methods', async () => {
    const req = new Request('http://localhost:3000/api/auth/verify', { method: 'GET' });
    const res = await verifyHandler(req);
    expect(res.status).toBe(405);
  });

  it('returns 400 for missing message', async () => {
    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signature: '0x123', address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Mensagem SIWE inválida ou ausente.');
  });

  it('returns 400 for missing signature', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Assinatura ausente ou inválida.');
  });

  it('returns 400 for invalid address in body', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature: '0x123', address: 'invalid' }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
  });

  it('returns 400 for wrong domain in message', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce, { domain: 'evil.com' });
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Domínio inválido na mensagem SIWE.');
  });

  it('returns 400 for wrong URI in message', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce, { uri: 'https://evil.com' });
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('URI inválida na mensagem SIWE.');
  });

  it('returns 400 for wrong chainId in message', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce, { chainId: 1 }); // Ethereum mainnet
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe(`Chain ID inválido. Esperado: ${CHAIN_ID}.`);
  });

  it('returns 400 for mismatched address in message', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(otherAddress, nonce); // Different address in message
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Endereço na mensagem não confere com o endereço assinado.');
  });

  it('returns 400 for wrong statement in message', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce, { statement: 'Outro statement' });
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Statement inválido na mensagem SIWE.');
  });

  it('returns 400 for wrong version in message', async () => {
    const nonce = generateSiweNonce();
    // Create raw SIWE string with version 2 (viem's createSiweMessage validates version must be '1')
    const message = `localhost:3000 wants you to sign in with your Ethereum account:
${getAddress(validAddress)}

Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.

URI: http://localhost:3000
Version: 2
Chain ID: 137
Nonce: ${nonce}
Issued At: ${new Date().toISOString()}
Expiration Time: ${new Date(Date.now() + 5 * 60 * 1000).toISOString()}`;
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Versão SIWE inválida.');
  });

  it('returns 401 for expired nonce (expirationTime in past)', async () => {
    const nonce = generateSiweNonce();
    const pastExpiration = new Date(Date.now() - 1000);
    const message = createTestSiweMessage(validAddress, nonce, { expirationTime: pastExpiration });
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Mensagem SIWE expirada.');
  });

  it('returns 400 for expired nonce (nonce expires_at in past)', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    // Insert nonce with past expiration
    await testDb.insertNonce(nonce, validAddress, new Date(Date.now() - 1000).toISOString());
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Nonce inválido, já consumido, expirado ou mensagem alterada.');
  });

  it('returns 400 for already consumed nonce (replay attack)', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    await testDb.consumeNonce(nonce, validAddress); // Mark as consumed
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Nonce inválido, já consumido, expirado ou mensagem alterada.');
  });

  it('returns 401 for signature from different address', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    // Sign with account 1 but message has account 0 address
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_1_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Assinatura inválida.');
  });

  it('consumes nonce atomically - concurrent verify with same nonce only one succeeds', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    // Fire two concurrent verify requests
    const req1 = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const req2 = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });

    const [res1, res2] = await Promise.all([
      verifyHandler(req1),
      verifyHandler(req2),
    ]);

    const statuses = [res1.status, res2.status].sort();
    // Exactly one should succeed (200), one should fail (400)
    expect(statuses).toEqual([200, 400]);

    // Nonce should be consumed
    const consumed = await testDb.getNonce(nonce);
    expect(consumed?.consumed_at).not.toBeNull();
  });

  it('returns JWT token on successful verification', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveProperty('token');
    expect(body).toHaveProperty('expiresIn', 30 * 60); // 30 minutes

    // Verify JWT structure
    const token = body.token;
    expect(typeof token).toBe('string');
    const parts = token.split('.');
    expect(parts.length).toBe(3);
  });

  it('JWT has correct claims (iss, aud, sub, jti, exp)', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    const body = await res.json();

    // Verify JWT
    const secret = new TextEncoder().encode('test-secret-key-for-testing-only-32chars!!');
    const { payload } = await jwtVerify(body.token, secret);

    expect(payload.iss).toBe('nexxo-pay');
    expect(payload.aud).toBe('nexxo-pay-frontend');
    expect(payload.sub).toBeDefined(); // user ID
    expect(payload.jti).toBeDefined(); // unique ID
    expect(payload.exp).toBeDefined();
    expect(payload.exp - payload.iat).toBe(30 * 60); // 30 min expiry
    expect(payload.wallet).toBe(getAddress(validAddress));
  });

  it('creates user and wallet on first login', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    const res = await verifyHandler(req);
    expect(res.status).toBe(200);

    // Verify user and wallet were created
    const user = await testDb.getUserByWalletAddress(validAddress, CHAIN_ID);
    expect(user).toBeDefined();

    const wallet = await testDb.getWalletByAddress(validAddress, CHAIN_ID);
    expect(wallet).toBeDefined();
    expect(wallet?.user_id).toBe(user?.id);
    expect(wallet?.is_primary).toBe(true);
  });

  it('reuses existing user on subsequent login', async () => {
    const nonce1 = generateSiweNonce();
    const message1 = createTestSiweMessage(validAddress, nonce1);
    await insertValidNonce(validAddress, nonce1, message1);
    const signature1 = await signSiweMessage(message1, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    // First login
    const req1 = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: message1, signature: signature1, address: validAddress }),
    });
    await verifyHandler(req1);

    const user1 = await testDb.getUserByWalletAddress(validAddress, CHAIN_ID);

    // Second login with new nonce
    const nonce2 = generateSiweNonce();
    const message2 = createTestSiweMessage(validAddress, nonce2);
    await insertValidNonce(validAddress, nonce2, message2);
    const signature2 = await signSiweMessage(message2, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req2 = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: message2, signature: signature2, address: validAddress }),
    });
    await verifyHandler(req2);

    const user2 = await testDb.getUserByWalletAddress(validAddress, CHAIN_ID);
    expect(user2?.id).toBe(user1?.id); // Same user
  });

  it('logs successful auth to audit table', async () => {
    const nonce = generateSiweNonce();
    const message = createTestSiweMessage(validAddress, nonce);
    await insertValidNonce(validAddress, nonce, message);
    const signature = await signSiweMessage(message, ANVIL_ACCOUNT_0_PRIVATE_KEY);

    const req = new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, signature, address: validAddress }),
    });
    await verifyHandler(req);

    // Check audit log
    const audits = testDb.authAudit;
    expect(audits.length).toBe(1);
    expect(audits[0].action).toBe('login');
    expect(audits[0].wallet_address).toBe(getAddress(validAddress));
    expect(audits[0].success).toBe(true);
  });
});