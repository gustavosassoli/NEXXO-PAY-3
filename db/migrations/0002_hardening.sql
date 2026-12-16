-- NEXXO PAY — Migração 0002: Hardening (idempotente)
-- Adiciona tabelas de auditoria, rate limiting, migrações, constraints e máquina de estados no banco

-- 1) Tabela schema_migrations (controle de migrações aplicadas)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checksum TEXT
);

-- 2) Tabela audit_log (auditoria genérica de ações sensíveis)
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  wallet_address TEXT,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  ip TEXT,
  user_agent TEXT,
  success BOOLEAN NOT NULL,
  error_message TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_user_created_idx ON audit_log (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_wallet_created_idx ON audit_log (wallet_address, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_action_created_idx ON audit_log (action, created_at DESC);

-- 3) Tabela rate_limits
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  window_start BIGINT NOT NULL,
  request_count BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_start);

-- 4) Índice único de carteira por (chain_id, lower(address)) — case-insensitive
CREATE UNIQUE INDEX IF NOT EXISTS wallets_chain_id_lower_address_unique
  ON wallets (chain_id, lower(address));

-- 5) Remover unicidade global de idempotency_key e criar UNIQUE (user_id, idempotency_key)
-- A constraint UNIQUE (user_id, idempotency_key) já existe na 0001, mas garantimos aqui
DO $do$ BEGIN
  ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_idempotency_key_key;
EXCEPTION WHEN undefined_object THEN NULL; END $do$;

-- 6) Novas colunas em payments
ALTER TABLE payments ADD COLUMN IF NOT EXISTS quote_id UUID;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS chain_id INTEGER;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS asset_address TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS quote_rate_brl_cents_per_unit BIGINT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS service_fee_bps INTEGER;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS fee_breakdown JSONB;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS quote_expires_at TIMESTAMPTZ;

-- 7) Índice para quote_id
CREATE INDEX IF NOT EXISTS payments_quote_id_idx ON payments (quote_id);

-- 8) Colunas em payment_events: actor e metadata (já incluídas na 0001, mas garantimos)
ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS actor TEXT;
ALTER TABLE payment_events ADD COLUMN IF NOT EXISTS metadata JSONB;

-- 9) Função payment_transition_allowed(de payment_status, para payment_status)
-- Implementa exatamente a tabela de transições permitidas
CREATE OR REPLACE FUNCTION payment_transition_allowed(
  from_status payment_status,
  to_status payment_status
) RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $fn$
BEGIN
  -- Tabela de transições permitidas (espelha ALLOWED_TRANSITIONS do TypeScript)
  CASE from_status
    WHEN 'CREATED' THEN
      RETURN to_status IN ('QUOTED', 'FAILED');
    WHEN 'QUOTED' THEN
      RETURN to_status IN ('AWAITING_CRYPTO', 'EXPIRED', 'FAILED');
    WHEN 'AWAITING_CRYPTO' THEN
      RETURN to_status IN ('CRYPTO_CONFIRMED', 'EXPIRED', 'FAILED');
    WHEN 'CRYPTO_CONFIRMED' THEN
      RETURN to_status IN ('PAYING_PIX', 'REFUNDING');
    WHEN 'PAYING_PIX' THEN
      RETURN to_status IN ('COMPLETED', 'PIX_PENDING', 'REFUNDING');
    WHEN 'PIX_PENDING' THEN
      RETURN to_status IN ('COMPLETED', 'REFUNDING');
    WHEN 'REFUNDING' THEN
      RETURN to_status IN ('REFUNDED', 'FAILED');
    WHEN 'COMPLETED' THEN
      RETURN false;
    WHEN 'REFUNDED' THEN
      RETURN false;
    WHEN 'EXPIRED' THEN
      RETURN false;
    WHEN 'FAILED' THEN
      RETURN false;
    ELSE
      RETURN false;
  END CASE;
END;
$fn$;

-- 10) Trigger BEFORE UPDATE OF status em payments
-- Rejeita transição inválida; se válida, insere em payment_events e atualiza updated_at
DROP TRIGGER IF EXISTS payments_status_transition ON payments;

CREATE OR REPLACE FUNCTION payments_status_transition_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_actor TEXT := current_setting('app.current_actor', true);
  v_metadata JSONB := current_setting('app.current_metadata', true)::jsonb;
BEGIN
  -- Se status não mudou, não faz nada
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  -- Valida transição
  IF NOT payment_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Transição de status inválida: % -> %', OLD.status, NEW.status
      USING ERRCODE = 'P0001';
  END IF;

  -- Atualiza updated_at
  NEW.updated_at = now();

  -- Insere evento em payment_events
  INSERT INTO payment_events (payment_id, status, reason, actor, metadata)
  VALUES (NEW.id, NEW.status, NEW.merchant_name, v_actor, v_metadata);

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER payments_status_transition
  BEFORE UPDATE OF status ON payments
  FOR EACH ROW
  EXECUTE FUNCTION payments_status_transition_trigger();