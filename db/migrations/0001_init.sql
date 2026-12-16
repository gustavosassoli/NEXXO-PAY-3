-- NEXXO PAY — Migração 0001: Schema inicial (idempotente)
-- Seguro para rodar em banco já criado. Cada bloco usa sintaxe idempotente adequada.

-- 1) Extensão pgcrypto
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2) Tabela users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3) Tabela wallets
CREATE TABLE IF NOT EXISTS wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chain_id, address)
);

-- 4) Índice único: uma primary wallet por usuário
CREATE UNIQUE INDEX IF NOT EXISTS wallets_one_primary_per_user
  ON wallets (user_id) WHERE is_primary;

-- 5) Tabela auth_nonces
CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  message_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6) Tipo payment_status (idempotente via DO block)
DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_status') THEN
    CREATE TYPE payment_status AS ENUM (
      'CREATED', 'QUOTED', 'AWAITING_CRYPTO', 'CRYPTO_CONFIRMED',
      'PAYING_PIX', 'PIX_PENDING', 'COMPLETED', 'REFUNDING',
      'REFUNDED', 'EXPIRED', 'FAILED'
    );
  END IF;
END $do$;

-- 7) Tabela payments
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  wallet_id UUID NOT NULL REFERENCES wallets(id),
  idempotency_key TEXT NOT NULL,
  status payment_status NOT NULL,
  asset_symbol TEXT NOT NULL,
  asset_decimals SMALLINT NOT NULL,
  asset_amount NUMERIC(78, 0) NOT NULL,
  pix_amount_cents BIGINT NOT NULL,
  fee_amount_cents BIGINT NOT NULL DEFAULT 0,
  pix_txid TEXT,
  pix_end_to_end_id TEXT,
  crypto_tx_hash TEXT,
  merchant_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

-- 8) Tabela payment_events
CREATE TABLE IF NOT EXISTS payment_events (
  id BIGSERIAL PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  status payment_status NOT NULL,
  reason TEXT,
  actor TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9) Tabela asset_positions
CREATE TABLE IF NOT EXISTS asset_positions (
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  chain_id INTEGER NOT NULL,
  asset_symbol TEXT NOT NULL,
  decimals SMALLINT NOT NULL,
  amount NUMERIC(78, 0) NOT NULL,
  block_number BIGINT,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet_id, chain_id, asset_symbol)
);

-- 10) Índices
CREATE INDEX IF NOT EXISTS payments_user_created_idx ON payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_events_payment_idx ON payment_events (payment_id, created_at);