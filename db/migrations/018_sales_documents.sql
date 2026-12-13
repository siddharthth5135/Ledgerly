-- Quotes, sales orders, and delivery challans. Same chain as Zoho Books India.
-- A quote does not touch stock. An open sales order only reserves quantity.
-- A delivered challan takes the goods out. The invoice is what creates the sale.

CREATE TABLE IF NOT EXISTS sales_quotes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  number          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'ordered', 'invoiced')),
  customer_name   TEXT NOT NULL,
  customer_phone  TEXT,
  notes           TEXT,
  expiry_date     DATE,
  total           NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_quotes_number ON sales_quotes (owner_id, number);

CREATE TABLE IF NOT EXISTS sales_quote_lines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id      UUID NOT NULL REFERENCES sales_quotes(id) ON DELETE CASCADE,
  item_id       UUID REFERENCES catalog_items(id),
  description   TEXT NOT NULL,
  qty           NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  rate          NUMERIC(14,2) NOT NULL DEFAULT 0,
  gst_percent   NUMERIC(6,2) NOT NULL DEFAULT 0,
  amount        NUMERIC(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sales_orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  quote_id        UUID REFERENCES sales_quotes(id) ON DELETE SET NULL,
  number          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'open', 'invoiced', 'cancelled')),
  customer_name   TEXT NOT NULL,
  customer_phone  TEXT,
  notes           TEXT,
  total           NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_orders_number ON sales_orders (owner_id, number);

CREATE TABLE IF NOT EXISTS sales_order_lines (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        UUID NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  item_id         UUID REFERENCES catalog_items(id),
  description     TEXT NOT NULL,
  qty             NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  rate            NUMERIC(14,2) NOT NULL DEFAULT 0,
  gst_percent     NUMERIC(6,2) NOT NULL DEFAULT 0,
  amount          NUMERIC(14,2) NOT NULL DEFAULT 0,
  invoiced_qty    NUMERIC(14,3) NOT NULL DEFAULT 0,
  delivered_qty   NUMERIC(14,3) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS delivery_challans (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  order_id        UUID REFERENCES sales_orders(id) ON DELETE SET NULL,
  invoice_id      UUID REFERENCES invoices(id) ON DELETE SET NULL,
  number          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'delivered', 'returned', 'invoiced')),
  purpose         TEXT NOT NULL DEFAULT 'approval',
  customer_name   TEXT NOT NULL,
  customer_phone  TEXT,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_challans_number ON delivery_challans (owner_id, number);

CREATE TABLE IF NOT EXISTS delivery_challan_lines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challan_id    UUID NOT NULL REFERENCES delivery_challans(id) ON DELETE CASCADE,
  item_id       UUID REFERENCES catalog_items(id),
  description   TEXT NOT NULL,
  qty           NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  rate          NUMERIC(14,2) NOT NULL DEFAULT 0,
  gst_percent   NUMERIC(6,2) NOT NULL DEFAULT 0,
  unit_cost     NUMERIC(14,4) NOT NULL DEFAULT 0,
  returned_qty  NUMERIC(14,3) NOT NULL DEFAULT 0
);

-- One finished item made from other shop items. Assembling consumes the parts.
CREATE TABLE IF NOT EXISTS item_components (
  parent_id     UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  component_id  UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  qty_per       NUMERIC(14,3) NOT NULL CHECK (qty_per > 0),
  PRIMARY KEY (parent_id, component_id),
  CHECK (parent_id <> component_id)
);

-- A purchase that should be drafted again on a date. Publishing the draft is what adds stock.
CREATE TABLE IF NOT EXISTS recurring_purchases (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id        UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  supplier_id     UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  cadence         TEXT NOT NULL DEFAULT 'monthly'
                  CHECK (cadence IN ('weekly', 'monthly', 'quarterly')),
  next_run_date   DATE NOT NULL,
  lines_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_bill_id    UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_recurring_purchases_due
  ON recurring_purchases (owner_id, next_run_date) WHERE is_active;
