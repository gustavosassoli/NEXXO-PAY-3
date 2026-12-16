import { describe, it, expect, vi, beforeEach } from 'vitest';
import { testDb } from '../_lib/test-db.js';
import { checkRateLimit, checkChallengeRateLimit, RATE_LIMIT_CONFIGS } from '../_lib/rateLimit.js';

describe('Rate Limiting', () => {
  beforeEach(() => {
    testDb.clear();
    vi.clearAllMocks();
  });

  it('allows requests within limit', async () => {
    const config = { windowMs: 60_000, maxRequests: 5, keyPrefix: 'test' };

    for (let i = 0; i < 5; i++) {
      const result = await checkRateLimit('192.168.1.1', config);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - i - 1);
    }
  });

  it('blocks requests exceeding limit', async () => {
    const config = { windowMs: 60_000, maxRequests: 3, keyPrefix: 'test' };

    // Make 3 allowed requests
    for (let i = 0; i < 3; i++) {
      const result = await checkRateLimit('192.168.1.1', config);
      expect(result.allowed).toBe(true);
    }

    // 4th request should be blocked
    const result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  it('rate limits are per-IP', async () => {
    const config = { windowMs: 60_000, maxRequests: 2, keyPrefix: 'test' };

    // IP 1 makes 2 requests
    await checkRateLimit('192.168.1.1', config);
    await checkRateLimit('192.168.1.1', config);
    const result1 = await checkRateLimit('192.168.1.1', config);
    expect(result1.allowed).toBe(false);

    // IP 2 should still be allowed
    const result2 = await checkRateLimit('192.168.1.2', config);
    expect(result2.allowed).toBe(true);
  });

  it('rate limit resets after window expires', async () => {
    const config = { windowMs: 1000, maxRequests: 2, keyPrefix: 'test' }; // 1 second window

    // Make 2 requests
    await checkRateLimit('192.168.1.1', config);
    await checkRateLimit('192.168.1.1', config);

    // Should be blocked
    let result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(false);

    // Wait for window to expire
    await new Promise(resolve => setTimeout(resolve, 1100));

    // Should be allowed again
    result = await checkRateLimit('192.168.1.1', config);
    expect(result.allowed).toBe(true);
  });

  it('uses default configs for different endpoints', () => {
    expect(RATE_LIMIT_CONFIGS.challengeIp).toEqual({ windowMs: 60_000, maxRequests: 10, keyPrefix: 'challenge:ip' });
    expect(RATE_LIMIT_CONFIGS.challengeAddr).toEqual({ windowMs: 60_000, maxRequests: 5, keyPrefix: 'challenge:addr' });
    expect(RATE_LIMIT_CONFIGS.verify).toEqual({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'verify:ip' });
    expect(RATE_LIMIT_CONFIGS.overview).toEqual({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'overview:user' });
    expect(RATE_LIMIT_CONFIGS.payments).toEqual({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'payments' });
    expect(RATE_LIMIT_CONFIGS.default).toEqual({ windowMs: 60_000, maxRequests: 100, keyPrefix: 'api' });
  });

  it('checkChallengeRateLimit checks both IP and address limits', async () => {
    const ip = '192.168.1.1';
    const address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

    // First request should be allowed for both
    let result = await checkChallengeRateLimit(ip, address);
    expect(result.ipAllowed).toBe(true);
    expect(result.addrAllowed).toBe(true);

    // Make 10 requests from same IP (exceeds limit)
    for (let i = 0; i < 9; i++) {
      await checkRateLimit(ip, RATE_LIMIT_CONFIGS.challengeIp);
    }
    result = await checkChallengeRateLimit(ip, address);
    expect(result.ipAllowed).toBe(false);
    expect(result.addrAllowed).toBe(true); // address limit is separate

    // Make 5 requests from same address (exceeds limit)
    for (let i = 0; i < 4; i++) {
      await checkRateLimit(address.toLowerCase(), RATE_LIMIT_CONFIGS.challengeAddr);
    }
    result = await checkChallengeRateLimit(ip, address);
    expect(result.ipAllowed).toBe(false);
    expect(result.addrAllowed).toBe(false);
  });
});