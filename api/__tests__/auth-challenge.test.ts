import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';
import { getAddress, isAddress, createPublicClient, http, createWalletClient, custom, sha256 } from 'viem';
import { createSiweMessage, generateSiweNonce } from 'viem/siwe';
import { privateKeyToAccount } from 'viem/accounts';

// Import handler once before all tests
let challengeHandler: any;

beforeAll(async () => {
  const mod = await import('../auth/challenge.ts');
  challengeHandler = mod.default.fetch;
});

beforeEach(() => {
  // testDb is cleared in setup.ts beforeEach
  // challengeHandler is stateless, so we can reuse it
});

describe('POST /api/auth/challenge', () => {
  const validAddress = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'; // Anvil account #0

  it('returns 405 for non-POST methods', async () => {
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'GET',
    });
    const res = await challengeHandler(req);
    expect(res.status).toBe(405);
    const body = await res.json();
    expect(body.error).toBe('Método não permitido.');
  });

  it('returns 400 for missing address', async () => {
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await challengeHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Endereço de carteira inválido.');
  });

  it('returns 400 for invalid address format', async () => {
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: 'not-an-address' }),
    });
    const res = await challengeHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Endereço de carteira inválido.');
  });

  it('returns 400 for checksum-invalid address', async () => {
    // Address with invalid checksum (wrong mixed case) - last char changed from 8 to 9
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C9' }), // Invalid checksum
    });
    const res = await challengeHandler(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Endereço de carteira inválido.');
  });

  it('returns valid SIWE message for valid address', async () => {
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: validAddress }),
    });
    const res = await challengeHandler(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveProperty('message');
    expect(body).toHaveProperty('nonce');
    expect(body).toHaveProperty('expiresAt');
    expect(body).toHaveProperty('chainId', 137);

    // message is a formatted SIWE string, not an object
    const msg = body.message;
    expect(typeof msg).toBe('string');
    expect(msg).toContain('localhost:3000 wants you to sign in with your Ethereum account');
    expect(msg).toContain(getAddress(validAddress));
    expect(msg).toContain('Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.');
    expect(msg).toContain('URI: http://localhost:3000');
    expect(msg).toContain('Version: 1');
    expect(msg).toContain('Chain ID: 137');
    expect(msg).toContain('Nonce:');
    expect(msg).toContain('Issued At:');
    expect(msg).toContain('Expiration Time:');
    expect(body.nonce).toBeDefined();
    expect(typeof body.nonce).toBe('string');
    expect(body.nonce.length).toBeGreaterThan(0);
  });

  it('stores nonce with message hash in database', async () => {
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: validAddress }),
    });
    const res = await challengeHandler(req);
    const body = await res.json();

    // Verify nonce was stored by checking we can retrieve it
    const stored = await testDb.getNonce(body.nonce);
    expect(stored).toBeDefined();
    expect(stored?.address).toBe(getAddress(validAddress).toLowerCase());
    expect(stored?.message_hash).toBeDefined();
    expect(stored?.consumed_at).toBeNull();
  });

  it('cleans up expired/consumed nonces on each request', async () => {
    // Insert an expired nonce
    const expiredNonce = generateSiweNonce();
    await testDb.insertNonce(expiredNonce, validAddress, new Date(Date.now() - 1000).toISOString());

    // Insert a consumed nonce
    const consumedNonce = generateSiweNonce();
    await testDb.insertNonce(consumedNonce, validAddress, new Date(Date.now() + 60000).toISOString());
    await testDb.consumeNonce(consumedNonce, validAddress);

    // Make a new challenge request
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: validAddress }),
    });
    await challengeHandler(req);

    // Old nonces should be cleaned up
    expect(await testDb.getNonce(expiredNonce)).toBeUndefined();
    expect(await testDb.getNonce(consumedNonce)).toBeUndefined();
  });

  it('normalizes address to checksum format', async () => {
    const lowerAddress = validAddress.toLowerCase();
    const req = new Request('http://localhost:3000/api/auth/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: lowerAddress }),
    });
    const res = await challengeHandler(req);
    const body = await res.json();

    // message is a formatted SIWE string, check it contains the checksum address
    expect(body.message).toContain(getAddress(validAddress));
  });
});