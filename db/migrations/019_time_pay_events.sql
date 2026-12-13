-- Time, customer payments into a named account, bank lines to confirm the money arrived, and an activity list.

CREATE TABLE IF NOT EXISTS work_projects (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL,
  name          TEXT NOT NULL,
  billing       TEXT NOT NULL DEFAULT 'hourly' CHECK (billing IN ('hourly', 'fixed')),
  hourly_rate   NUMERIC(14,2) NOT NULL DEFAULT 0,
  fixed_amount  NUMERIC(14,2) NOT NULL DEFAULT 0,
  gst_percent   NUMERIC(6,2) NOT NULL DEFAULT 18,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  invoice_id    UUID REFERENCES invoices(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS work_tasks (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   UUID NOT NULL REFERENCES work_projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  hourly_rate  NUMERIC(14,2)
);

CREATE TABLE IF NOT EXISTS time_entries (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  project_id  UUID NOT NULL REFERENCES work_projects(id) ON DELETE CASCADE,
  task_id     UUID REFERENCES work_tasks(id) ON DELETE SET NULL,
  work_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  hours       NUMERIC(8,2) NOT NULL CHECK (hours > 0),
  note        TEXT,
  billable    BOOLEAN NOT NULL DEFAULT TRUE,
  invoice_id  UUID REFERENCES invoices(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_time_entries_owner ON time_entries (owner_id, work_date DESC);

CREATE TABLE IF NOT EXISTS customer_payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  number           TEXT NOT NULL,
  customer_name    TEXT NOT NULL,
  invoice_id       UUID REFERENCES invoices(id) ON DELETE SET NULL,
  money_account_id UUID REFERENCES money_accounts(id) ON DELETE SET NULL,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  mode             TEXT NOT NULL DEFAULT 'upi' CHECK (mode IN ('cash', 'upi', 'bank', 'cheque')),
  reference        TEXT,
  notes            TEXT,
  paid_on          DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_payments_number ON customer_payments (owner_id, number);
CREATE INDEX IF NOT EXISTS ix_customer_payments_invoice ON customer_payments (invoice_id);

CREATE TABLE IF NOT EXISTS bank_lines (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  money_account_id UUID NOT NULL REFERENCES money_accounts(id) ON DELETE CASCADE,
  txn_date         DATE NOT NULL DEFAULT CURRENT_DATE,
  amount           NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  narration        TEXT,
  reference        TEXT,
  payment_id       UUID REFERENCES customer_payments(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_bank_lines_owner ON bank_lines (owner_id, txn_date DESC);

CREATE TABLE IF NOT EXISTS activity_events (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id  UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  actor     TEXT,
  kind      TEXT NOT NULL,
  summary   TEXT NOT NULL,
  ref_type  TEXT,
  ref_id    UUID,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_activity_events_owner ON activity_events (owner_id, at DESC);
