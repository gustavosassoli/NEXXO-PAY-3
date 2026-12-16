import { vi, beforeEach, afterEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';

// Rate limit store for tests - exported so it can be cleared
export const rateLimitStore = new Map<string, { count: number; windowStart: number; resetAt: number }>();

// Reset in-memory DB before each test
beforeEach(() => {
  testDb.clear();
  rateLimitStore.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Mock environment variables
vi.stubGlobal('process', {
  ...process,
  env: {
    ...process.env,
    NODE_ENV: 'test',
    NEXXO_APP_ORIGIN: 'http://localhost:3000',
    NEXXO_JWT_SECRET: 'test-secret-key-for-testing-only-32chars!!',
    VITE_WALLETCONNECT_PROJECT_ID: 'test-project-id',
    DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  },
});

// Mock @neondatabase/serverless - use testDb for all sql operations
const createMockSql = (testDb: any) => {
  // Use the exported rate limit store so it can be cleared in beforeEach
  // Track the address from the last nonce consumption for ON CONFLICT simulation
  let lastConsumedAddress: string | null = null;

  // Helper to create array-like result with rowCount (like neon does)
  const createResult = (rows: any[], rowCount: number) => {
    const result = rows.slice();
    result.rowCount = rowCount;
    return result;
  };

  return async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join('?').toLowerCase();

    // Debug logging
    console.log('Mock SQL query:', query);
    console.log('Mock SQL values:', values);

    // Cleanup expired nonces (challenge handler)
    if (query.includes('delete from auth_nonces')) {
      await testDb.cleanupExpiredNonces();
      return createResult([], 0);
    }

    // Insert nonce (challenge handler)
    if (query.includes('insert into auth_nonces')) {
      const [nonce, address, expiresAt, messageHash] = values;
      await testDb.insertNonce(nonce as string, address as string, expiresAt as string, messageHash as string);
      return createResult([], 1);
    }

    // Consume nonce (atomic update) - verify handler
    if (query.includes('update auth_nonces') && query.includes('set consumed_at')) {
      console.log('Matched UPDATE nonce query');
      const [nonce, address, messageHash] = values;
      console.log('Nonce:', nonce, 'Address:', address, 'MessageHash:', messageHash);
      const result = await testDb.consumeNonce(nonce as string, address as string, messageHash as string | undefined);
      console.log('Consume result:', result);
      // Store address for ON CONFLICT DO NOTHING simulation
      if (result) {
        lastConsumedAddress = (address as string).toLowerCase();
      }
      return createResult(result ? [{ nonce }] : [], result ? 1 : 0);
    }

    // Select nonce (for cleanup query in challenge)
    if (query.includes('select') && query.includes('from auth_nonces')) {
      const [nonce, address] = values;
      const record = await testDb.getNonce(nonce as string);
      // Compare addresses case-insensitively since testDb stores lowercase
      if (record && record.address === (address as string).toLowerCase() && !record.consumed_at && new Date(record.expires_at) > new Date()) {
        return createResult([record], 1);
      }
      return createResult([], 0);
    }

    // CTE query for user/wallet creation (verify handler) - detect by the wallet_lookup CTE pattern
    // MUST come before generic "insert into users" checks because the CTE contains those patterns
    console.log('[MOCK DEBUG] Query:', query.substring(0, 200));
    if (query.includes('with wallet_lookup as') && query.includes('select w.user_id') && query.includes('from wallets w')) {
      console.log('[MOCK DEBUG] Matched wallet_lookup CTE');
      // Values: [CHAIN_ID, normalizedAddress, normalizedAddress, CHAIN_ID]
      const [chainId, address, addressForWallet, chainIdForWallet] = values;
      const normalizedAddress = (address as string).toLowerCase();

      // Check if wallet already exists
      const existingWallet = await testDb.getWalletByAddress(normalizedAddress, chainId as number);
      if (existingWallet) {
        // Wallet exists - wallet_lookup returns user_id, wallet_upsert updates and returns same user_id
        return createResult([{ user_id: existingWallet.user_id }], 1);
      }

      // No wallet exists - user_insert creates new user, user_final returns that id, wallet_upsert creates wallet and returns user_id
      const user = await testDb.insertUser();
      await testDb.upsertWallet(user.id, normalizedAddress, chainId as number, true);
      return createResult([{ user_id: user.id }], 1);
    }

    // Insert user (verify handler) - ON CONFLICT DO NOTHING
    // Simulate conflict if wallet already exists for the address (reuse existing user)
    if (query.includes('insert into users') && query.includes('on conflict do nothing') && query.includes('returning id')) {
      // Check if wallet exists for the last consumed address
      if (lastConsumedAddress) {
        const wallet = await testDb.getWalletByAddress(lastConsumedAddress, 137);
        if (wallet) {
          // Simulate ON CONFLICT DO NOTHING - no row inserted
          return createResult([], 0);
        }
      }
      const user = await testDb.insertUser();
      return createResult([{ id: user.id }], 1);
    }

    // Insert user (verify handler) - fallback insert without ON CONFLICT
    if (query.includes('insert into users') && query.includes('returning id')) {
      const user = await testDb.insertUser();
      return createResult([{ id: user.id }], 1);
    }

    // Select wallet by address (verify handler fallback)
    if (query.includes('select') && query.includes('from wallets') && query.includes('address') && query.includes('chain_id')) {
      const [address, chainId] = values;
      const wallet = await testDb.getWalletByAddress(address as string, chainId as number);
      return createResult(wallet ? [{ user_id: wallet.user_id }] : [], wallet ? 1 : 0);
    }

    // Upsert wallet (verify handler)
    if (query.includes('insert into wallets') && query.includes('on conflict')) {
      const [userId, address, chainId] = values;
      await testDb.upsertWallet(userId as string, address as string, chainId as number, true);
      return createResult([], 1);
    }

    // Insert auth audit (verify handler) - SQL has hardcoded 'login' and true for action/success
    if (query.includes('insert into auth_audit')) {
      const [userId, walletAddress, ip, userAgent] = values;
      await testDb.insertAuthAudit(userId as string | null, walletAddress as string, 'login', ip as string | null, userAgent as string | null, true);
      return createResult([], 1);
    }

    // Select user profile (me/overview handler)
    if (query.includes('select') && query.includes('from users u') && query.includes('join wallets w')) {
      const [userId] = values;
      const user = await testDb.getUserById(userId as string);
      if (user) {
        const wallet = Array.from(testDb.wallets.values()).find(w => w.user_id === userId && w.is_primary);
        if (wallet) {
          return createResult([{ id: user.id, display_name: user.display_name, wallet_address: wallet.address }], 1);
        }
      }
      return createResult([], 0);
    }

    // Select asset positions (me/overview handler)
    if (query.includes('from asset_positions')) {
      return createResult([], 0);
    }

    // Select payments (me/overview handler)
    if (query.includes('from payments')) {
      const [userId] = values;
      const payments = Array.from(testDb.payments.values()).filter(p => p.user_id === userId);
      return createResult(payments, payments.length);
    }

    // Insert payment
    if (query.includes('insert into payments')) {
      return createResult([{ id: testDb.generateId() }], 1);
    }

    // Rate limit queries - handle the CTE query from rateLimit.ts
    // The query is a CTE with multiple statements, but we can detect it by the pattern
    if (query.includes('with cleaned as') || (query.includes('from rate_limits') && query.includes('insert into rate_limits'))) {
      // Extract parameters from the CTE query
      // The query parameters in order: windowStart, key, windowStart, key, now, windowStart + windowSeconds
      // Find the key (string that looks like a rate limit key with ':') and windowStart (number)
      let key = '';
      let windowStart = 0;
      let resetAt = 0;

      for (const val of values) {
        if (typeof val === 'string' && val.includes(':')) {
          key = val;
          break; // Use first matching key
        }
      }
      for (const val of values) {
        if (typeof val === 'number' && val > 1000000000 && val < 2000000000) {
          if (windowStart === 0) windowStart = val;
          else if (resetAt === 0) resetAt = val;
        }
      }

      // Use composite key (key:windowStart) to match SQL behavior where window_start is part of PK
      // This ensures proper reset when window changes
      if (key && windowStart) {
        const storeKey = `${key}:${windowStart}`;
        const existing = rateLimitStore.get(storeKey);
        const currentCount = (existing?.count || 0) + 1;
        const currentResetAt = resetAt || windowStart + 60; // default 60 seconds

        rateLimitStore.set(storeKey, { count: currentCount, windowStart, resetAt: currentResetAt });

        return createResult([{ current_count: currentCount, reset_at: currentResetAt }], 1);
      }

      // Fallback
      return createResult([{ current_count: 1, reset_at: Math.floor(Date.now() / 1000) + 60 }], 1);
    }

    // Rate limit cleanup query
    if (query.includes('delete from rate_limits') && query.includes('window_start')) {
      // Clear old entries
      const cutoff = values[0] as number;
      for (const [k, v] of rateLimitStore) {
        if (v.windowStart < cutoff) {
          rateLimitStore.delete(k);
        }
      }
      return createResult([], 0);
    }

    // Default empty response
    return createResult([], 0);
  };
};

const mockSql = createMockSql(testDb);

// Mock neon function that returns the mock sql function
const mockNeon = vi.fn(() => mockSql);

vi.mock('@neondatabase/serverless', () => ({
  neon: mockNeon,
  createPool: vi.fn(() => ({
    query: mockSql,
    connect: vi.fn(() => ({
      query: mockSql,
      release: vi.fn(),
    })),
    end: vi.fn(),
  })),
}));

// Mock viem modules
vi.mock('viem', async () => {
  const actual = await vi.importActual('viem');
  return {
    ...actual,
    getAddress: actual.getAddress,
    isAddress: actual.isAddress,
    verifyMessage: actual.verifyMessage,
    createPublicClient: actual.createPublicClient,
    http: actual.http,
    fallback: actual.fallback,
    parseAbi: actual.parseAbi,
    sha256: actual.sha256,
    createWalletClient: actual.createWalletClient,
    custom: actual.custom,
    toHex: actual.toHex,
  };
});

vi.mock('viem/siwe', async () => {
  const actual = await vi.importActual('viem/siwe');
  return {
    ...actual,
    createSiweMessage: actual.createSiweMessage,
    generateSiweNonce: actual.generateSiweNonce,
  };
});

vi.mock('viem/chains', async () => {
  const actual = await vi.importActual('viem/chains');
  return {
    ...actual,
    polygon: actual.polygon,
  };
});

// Note: viem/hash is not a valid export in viem v2, so we don't mock it
// sha256 is available directly from 'viem' module

// Mock jose
vi.mock('jose', async () => {
  const actual = await vi.importActual('jose');
  return {
    ...actual,
    SignJWT: actual.SignJWT,
    jwtVerify: actual.jwtVerify,
  };
});

// Test utilities
export function createMockRequest(overrides: Partial<Request> = {}): Request {
  const defaults = {
    method: 'POST',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
  return defaults as unknown as Request;
}