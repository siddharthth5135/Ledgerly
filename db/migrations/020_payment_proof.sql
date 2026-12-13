-- Every rupee on a bill is its own payment line with proof: cash in hand, waiting for the bank,
-- confirmed by the gateway, or seen on the bank statement. The bill's received amount is the sum.

ALTER TABLE money_accounts DROP CONSTRAINT IF EXISTS money_accounts_kind_check;
ALTER TABLE money_accounts ADD CONSTRAINT money_accounts_kind_check CHECK (kind IN ('cash', 'bank', 'gateway'));

ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS customer_payments_mode_check;
ALTER TABLE customer_payments ADD CONSTRAINT customer_payments_mode_check
  CHECK (mode IN ('cash', 'upi', 'card', 'bank', 'cheque'));

ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS source             TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS fee                NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refunded           NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_by         UUID,
  ADD COLUMN IF NOT EXISTS reversed_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reversed_reason    TEXT;

ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS customer_payments_source_check;
ALTER TABLE customer_payments ADD CONSTRAINT customer_payments_source_check
  CHECK (source IN ('manual', 'counter', 'gateway', 'statement', 'legacy'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_payments_gateway
  ON customer_payments (gateway_payment_id) WHERE gateway_payment_id IS NOT NULL;

ALTER TABLE bank_lines
  ADD COLUMN IF NOT EXISTS direction  TEXT NOT NULL DEFAULT 'in',
  ADD COLUMN IF NOT EXISTS source     TEXT NOT NULL DEFAULT 'typed',
  ADD COLUMN IF NOT EXISTS dedupe_key TEXT,
  ADD COLUMN IF NOT EXISTS ignored    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ignore_note TEXT;

ALTER TABLE bank_lines DROP CONSTRAINT IF EXISTS bank_lines_direction_check;
ALTER TABLE bank_lines ADD CONSTRAINT bank_lines_direction_check CHECK (direction IN ('in', 'out'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_lines_dedupe
  ON bank_lines (owner_id, money_account_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- One statement line can settle several payments (a gateway batch), less the fee it kept.
CREATE TABLE IF NOT EXISTS bank_matches (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  bank_line_id        UUID NOT NULL REFERENCES bank_lines(id) ON DELETE CASCADE,
  payment_id          UUID REFERENCES customer_payments(id) ON DELETE CASCADE,
  supplier_payment_id UUID REFERENCES supplier_payments(id) ON DELETE CASCADE,
  amount              NUMERIC(14,2) NOT NULL,
  fee                 NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((payment_id IS NULL) <> (supplier_payment_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_matches_payment ON bank_matches (payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_matches_supplier ON bank_matches (supplier_payment_id) WHERE supplier_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_bank_matches_line ON bank_matches (bank_line_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bank_lines' AND column_name = 'payment_id') THEN
    INSERT INTO bank_matches (owner_id, bank_line_id, payment_id, amount)
    SELECT b.owner_id, b.id, b.payment_id, p.amount
      FROM bank_lines b JOIN customer_payments p ON p.id = b.payment_id
     WHERE b.payment_id IS NOT NULL
    ON CONFLICT DO NOTHING;
    ALTER TABLE bank_lines DROP COLUMN payment_id;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS owner_payment_gateways (
  owner_id               UUID PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,
  provider               TEXT NOT NULL DEFAULT 'razorpay',
  key_id                 TEXT NOT NULL,
  key_secret_sealed      TEXT NOT NULL,
  webhook_secret_sealed  TEXT NOT NULL,
  webhook_token          TEXT NOT NULL UNIQUE,
  money_account_id       UUID REFERENCES money_accounts(id) ON DELETE SET NULL,
  last_event_at          TIMESTAMPTZ,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_links (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  invoice_id       UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL DEFAULT 'razorpay',
  gateway_link_id  TEXT NOT NULL,
  short_url        TEXT,
  amount           NUMERIC(14,2) NOT NULL,
  status           TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'cancelled', 'expired')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, gateway_link_id)
);
CREATE INDEX IF NOT EXISTS ix_payment_links_invoice ON payment_links (invoice_id, created_at DESC);

-- Every webhook the gateway sent, so a repeat delivery is ignored and the shop can see what came in.
CREATE TABLE IF NOT EXISTS gateway_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL DEFAULT 'razorpay',
  event_id    TEXT NOT NULL,
  event       TEXT NOT NULL,
  outcome     TEXT,
  payload     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_id)
);
CREATE INDEX IF NOT EXISTS ix_gateway_events_owner ON gateway_events (owner_id, created_at DESC);

-- Placeholder links were never real; a reminder must not send a customer to one.
UPDATE invoices SET razorpay_link = NULL WHERE razorpay_link LIKE 'https://rzp.io/i/demo%';

-- Money already marked received on a bill before payments had their own lines: keep it, as cash.
INSERT INTO customer_payments (owner_id, number, customer_name, invoice_id, money_account_id, amount, mode, source, notes, paid_on)
SELECT i.owner_id,
       'OLD-' || i.number,
       i.customer_name,
       i.id,
       (SELECT m.id FROM money_accounts m WHERE m.owner_id = i.owner_id AND m.kind = 'cash' AND m.is_active
         ORDER BY m.is_default DESC, m.created_at LIMIT 1),
       ROUND((i.amount_received - COALESCE(r.applied, 0) - COALESCE(p.paid, 0))::numeric, 2),
       'cash',
       'legacy',
       'Marked received before payment lines',
       i.issue_date
  FROM invoices i
  LEFT JOIN (SELECT invoice_id, SUM(applied) AS applied FROM sales_returns GROUP BY invoice_id) r ON r.invoice_id = i.id
  LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM customer_payments GROUP BY invoice_id) p ON p.invoice_id = i.id
 WHERE i.status NOT IN ('draft', 'cancelled')
   AND ROUND((i.amount_received - COALESCE(r.applied, 0) - COALESCE(p.paid, 0))::numeric, 2) > 0
ON CONFLICT (owner_id, number) DO NOTHING;
