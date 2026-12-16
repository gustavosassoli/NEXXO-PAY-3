/**
 * NEXXO PAY — In-memory database mock for Vitest
 * Implements the same interface as @neondatabase/serverless sql``
 * but stores data in Maps/Arrays for fast, isolated tests.
 */

import type { NeonQueryFunction } from '@neondatabase/serverless';

export interface User {
  id: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface Wallet {
  id: string;
  user_id: string;
  address: string;
  chain_id: number;
  is_primary: boolean;
  created_at: string;
}

export interface AuthNonce {
  nonce: string;
  address: string;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
  message_hash?: string;
}

export interface Payment {
  id: string;
  user_id: string;
  wallet_id: string;
  idempotency_key: string;
  status: string;
  asset_symbol: string;
  asset_decimals: number;
  asset_amount: string;
  pix_amount_cents: number;
  fee_amount_cents: number;
  pix_txid: string | null;
  pix_end_to_end_id: string | null;
  crypto_tx_hash: string | null;
  merchant_name: string | null;
  quote_id: string | null;
  chain_id: number | null;
  asset_address: string | null;
  quote_rate_brl_cents_per_unit: number | null;
  service_fee_bps: number | null;
  fee_breakdown: unknown | null;
  quote_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentEvent {
  id: number;
  payment_id: string;
  status: string;
  reason: string | null;
  actor: string | null;
  metadata: unknown | null;
  created_at: string;
}

export interface AuthAudit {
  id: number;
  user_id: string | null;
  wallet_address: string;
  action: string;
  ip: string | null;
  user_agent: string | null;
  success: boolean;
  error_message: string | null;
  metadata: unknown | null;
  created_at: string;
}

export interface RateLimit {
  key: string;
  window_start: number;
  request_count: number;
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: number;
  user_id: string | null;
  wallet_address: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  ip: string | null;
  user_agent: string | null;
  success: boolean;
  error_message: string | null;
  metadata: unknown | null;
  created_at: string;
}

export interface SchemaMigration {
  version: string;
  name: string;
  applied_at: string;
  checksum: string | null;
}

export class InMemoryDB {
  users = new Map<string, User>();
  wallets = new Map<string, Wallet>(); // key: `${chain_id}:${address.toLowerCase()}`
  authNonces = new Map<string, AuthNonce>();
  payments = new Map<string, Payment>();
  paymentEvents: PaymentEvent[] = [];
  authAudit: AuthAudit[] = [];
  rateLimits = new Map<string, RateLimit>(); // key: `${key}:${window_start}`
  auditLog: AuditLog[] = [];
  schemaMigrations = new Map<string, SchemaMigration>();

  private paymentEventId = 1;
  private authAuditId = 1;
  private auditLogId = 1;

  generateId(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  now(): string {
    return new Date().toISOString();
  }

  // ---- sql`` tag function compatible interface ----
  sql(strings: TemplateStringsArray, ...values: unknown[]): { rows: unknown[]; rowCount: number } {
    // This is a simplified implementation - real tests use the specific methods below
    const query = strings.join('?');
    console.debug('[InMemoryDB] Query:', query, values);
    return { rows: [], rowCount: 0 };
  }

  // ---- Users ----
  async insertUser(displayName: string | null = null): Promise<User> {
    const id = this.generateId();
    const now = this.now();
    const user: User = { id, display_name: displayName, created_at: now, updated_at: now };
    this.users.set(id, user);
    return user;
  }

  async getUserById(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByWalletAddress(address: string, chainId: number): Promise<User | undefined> {
    const walletKey = `${chainId}:${address.toLowerCase()}`;
    const wallet = this.wallets.get(walletKey);
    if (!wallet) return undefined;
    return this.users.get(wallet.user_id);
  }

  // ---- Wallets ----
  async upsertWallet(userId: string, address: string, chainId: number, isPrimary = true): Promise<Wallet> {
    const walletKey = `${chainId}:${address.toLowerCase()}`;
    const existing = this.wallets.get(walletKey);
    const now = this.now();

    if (existing) {
      const updated: Wallet = { ...existing, user_id: userId, is_primary: isPrimary, created_at: existing.created_at };
      this.wallets.set(walletKey, updated);
      return updated;
    }

    const wallet: Wallet = {
      id: this.generateId(),
      user_id: userId,
      address: address.toLowerCase(),
      chain_id: chainId,
      is_primary: isPrimary,
      created_at: now,
    };
    this.wallets.set(walletKey, wallet);
    return wallet;
  }

  async getWalletByAddress(address: string, chainId: number): Promise<Wallet | undefined> {
    return this.wallets.get(`${chainId}:${address.toLowerCase()}`);
  }

  // ---- Auth Nonces ----
  async insertNonce(nonce: string, address: string, expiresAt: string, messageHash?: string): Promise<void> {
    this.authNonces.set(nonce, {
      nonce,
      address: address.toLowerCase(),
      expires_at: expiresAt,
      consumed_at: null,
      created_at: this.now(),
      message_hash: messageHash,
    });
  }

  async consumeNonce(nonce: string, address: string, messageHash?: string): Promise<AuthNonce | null> {
    const record = this.authNonces.get(nonce);
    if (!record) return null;
    if (record.address !== address.toLowerCase()) return null;
    if (record.consumed_at) return null;
    if (new Date(record.expires_at) < new Date()) return null;
    if (messageHash && record.message_hash !== messageHash) return null;

    record.consumed_at = this.now();
    this.authNonces.set(nonce, record);
    return record;
  }

  async getNonce(nonce: string): Promise<AuthNonce | undefined> {
    return this.authNonces.get(nonce);
  }

  async cleanupExpiredNonces(): Promise<number> {
    let count = 0;
    const now = new Date();
    for (const [nonce, record] of this.authNonces) {
      if (new Date(record.expires_at) < now || record.consumed_at) {
        this.authNonces.delete(nonce);
        count++;
      }
    }
    return count;
  }

  // ---- Payments ----
  async insertPayment(payment: Omit<Payment, 'id' | 'created_at' | 'updated_at'>): Promise<Payment> {
    const id = this.generateId();
    const now = this.now();
    const full: Payment = { ...payment, id, created_at: now, updated_at: now };
    this.payments.set(id, full);
    return full;
  }

  async getPaymentById(id: string): Promise<Payment | undefined> {
    return this.payments.get(id);
  }

  async getPaymentByUserAndIdempotencyKey(userId: string, idempotencyKey: string): Promise<Payment | undefined> {
    for (const payment of this.payments.values()) {
      if (payment.user_id === userId && payment.idempotency_key === idempotencyKey) {
        return payment;
      }
    }
    return undefined;
  }

  async updatePaymentStatus(id: string, status: string, metadata?: Record<string, unknown>): Promise<Payment | null> {
    const payment = this.payments.get(id);
    if (!payment) return null;
    payment.status = status;
    payment.updated_at = this.now();
    if (metadata) {
      Object.assign(payment, metadata);
    }
    this.payments.set(id, payment);
    return payment;
  }

  // ---- Payment Events ----
  async insertPaymentEvent(
    paymentId: string,
    status: string,
    reason: string | null = null,
    actor: string | null = null,
    metadata: unknown = null
  ): Promise<PaymentEvent> {
    const event: PaymentEvent = {
      id: this.paymentEventId++,
      payment_id: paymentId,
      status,
      reason,
      actor,
      metadata,
      created_at: this.now(),
    };
    this.paymentEvents.push(event);
    return event;
  }

  async getPaymentEvents(paymentId: string): Promise<PaymentEvent[]> {
    return this.paymentEvents.filter(e => e.payment_id === paymentId);
  }

  // ---- Auth Audit ----
  async insertAuthAudit(
    userId: string | null,
    walletAddress: string,
    action: string,
    ip: string | null,
    userAgent: string | null,
    success: boolean,
    errorMessage: string | null = null,
    metadata: unknown = null
  ): Promise<AuthAudit> {
    const audit: AuthAudit = {
      id: this.authAuditId++,
      user_id: userId,
      wallet_address: walletAddress,
      action,
      ip,
      user_agent: userAgent,
      success,
      error_message: errorMessage,
      metadata,
      created_at: this.now(),
    };
    this.authAudit.push(audit);
    return audit;
  }

  // ---- Rate Limits ----
  async incrementRateLimit(key: string, windowStart: number): Promise<RateLimit> {
    const rlKey = `${key}:${windowStart}`;
    const existing = this.rateLimits.get(rlKey);
    const now = this.now();

    if (existing) {
      existing.request_count++;
      existing.updated_at = now;
      return existing;
    }

    const rl: RateLimit = {
      key,
      window_start: windowStart,
      request_count: 1,
      created_at: now,
      updated_at: now,
    };
    this.rateLimits.set(rlKey, rl);
    return rl;
  }

  async getRateLimitCount(key: string, windowStart: number): Promise<number> {
    const rlKey = `${key}:${windowStart}`;
    return this.rateLimits.get(rlKey)?.request_count ?? 0;
  }

  async cleanupRateLimits(beforeWindowStart: number): Promise<number> {
    let count = 0;
    for (const [k, v] of this.rateLimits) {
      if (v.window_start < beforeWindowStart) {
        this.rateLimits.delete(k);
        count++;
      }
    }
    return count;
  }

  // ---- Audit Log ----
  async insertAuditLog(entry: Omit<AuditLog, 'id' | 'created_at'>): Promise<AuditLog> {
    const log: AuditLog = {
      ...entry,
      id: this.auditLogId++,
      created_at: this.now(),
    };
    this.auditLog.push(log);
    return log;
  }

  // ---- Schema Migrations ----
  async recordMigration(version: string, name: string, checksum: string): Promise<void> {
    this.schemaMigrations.set(version, {
      version,
      name,
      applied_at: this.now(),
      checksum,
    });
  }

  async getMigration(version: string): Promise<SchemaMigration | undefined> {
    return this.schemaMigrations.get(version);
  }

  // ---- Reset for test isolation ----
  clear(): void {
    this.users.clear();
    this.wallets.clear();
    this.authNonces.clear();
    this.payments.clear();
    this.paymentEvents = [];
    this.authAudit = [];
    this.rateLimits.clear();
    this.auditLog = [];
    this.schemaMigrations.clear();
    this.paymentEventId = 1;
    this.authAuditId = 1;
    this.auditLogId = 1;
  }
}

// Global instance for tests
export const testDb = new InMemoryDB();

// Helper to create a mock sql function that uses testDb
export function createMockSql(testDb: InMemoryDB) {
  return async function mockSql(strings: TemplateStringsArray, ...values: unknown[]) {
    // This is a very basic implementation for the specific queries used in tests
    // Real implementation would parse the SQL template strings
    const query = strings.join('?').toLowerCase();

    // For now, throw to indicate this shouldn't be used directly
    // Tests should use testDb methods directly
    throw new Error(`Mock SQL not fully implemented for: ${query}`);
  };
}