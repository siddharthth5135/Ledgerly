-- Inventory: suppliers, purchase bills, godowns, packs, batches, serials, returns, price lists.
-- Posting a purchase bill is what adds stock. A draft does not.

ALTER TABLE catalog_items
  ADD COLUMN IF NOT EXISTS category TEXT,
  ADD COLUMN IF NOT EXISTS barcode TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS track_batch BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS track_serial BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS pack_unit TEXT,
  ADD COLUMN IF NOT EXISTS pack_size NUMERIC(14,3) NOT NULL DEFAULT 1;

ALTER TABLE stock_moves
  ADD COLUMN IF NOT EXISTS warehouse_id UUID,
  ADD COLUMN IF NOT EXISTS batch_no TEXT,
  ADD COLUMN IF NOT EXISTS serial_no TEXT,
  ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS ref_type TEXT,
  ADD COLUMN IF NOT EXISTS ref_id UUID;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS price_list_id UUID;

CREATE TABLE IF NOT EXISTS warehouses (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_owner_name ON warehouses (owner_id, lower(name));

CREATE TABLE IF NOT EXISTS warehouse_stock (
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  warehouse_id  UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  qty           NUMERIC(14,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (warehouse_id, item_id)
);

CREATE TABLE IF NOT EXISTS item_batches (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  warehouse_id  UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  batch_no      TEXT NOT NULL,
  expiry_date   DATE,
  qty           NUMERIC(14,3) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_item_batch
  ON item_batches (item_id, warehouse_id, lower(batch_no));

CREATE TABLE IF NOT EXISTS item_serials (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  warehouse_id  UUID REFERENCES warehouses(id) ON DELETE SET NULL,
  serial_no     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'in_stock',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_item_serial ON item_serials (owner_id, item_id, lower(serial_no));

CREATE TABLE IF NOT EXISTS suppliers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  phone       TEXT,
  gstin       TEXT,
  address     TEXT,
  balance     NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_owner_name ON suppliers (owner_id, lower(name));

CREATE TABLE IF NOT EXISTS purchase_bills (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  supplier_id   UUID NOT NULL REFERENCES suppliers(id),
  warehouse_id  UUID REFERENCES warehouses(id),
  number        TEXT NOT NULL,
  bill_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  status        TEXT NOT NULL DEFAULT 'draft',
  taxable       NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax           NUMERIC(14,2) NOT NULL DEFAULT 0,
  total         NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount_paid   NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes         TEXT,
  created_by    UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_lines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id       UUID NOT NULL REFERENCES purchase_bills(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id),
  qty           NUMERIC(14,3) NOT NULL,
  as_pack       BOOLEAN NOT NULL DEFAULT FALSE,
  sale_qty      NUMERIC(14,3) NOT NULL,
  rate          NUMERIC(14,2) NOT NULL DEFAULT 0,
  gst_percent   NUMERIC(6,2) NOT NULL DEFAULT 0,
  line_amount   NUMERIC(14,2) NOT NULL DEFAULT 0,
  batch_no      TEXT,
  expiry_date   DATE,
  serials       TEXT
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  supplier_id  UUID REFERENCES suppliers(id),
  number       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'draft',
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id  UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id   UUID NOT NULL REFERENCES catalog_items(id),
  qty       NUMERIC(14,3) NOT NULL,
  rate      NUMERIC(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS price_lists (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_price_lists_name ON price_lists (owner_id, lower(name));

CREATE TABLE IF NOT EXISTS price_list_rates (
  price_list_id UUID NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  rate          NUMERIC(14,2) NOT NULL,
  PRIMARY KEY (price_list_id, item_id)
);

CREATE TABLE IF NOT EXISTS sales_returns (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  invoice_id   UUID REFERENCES invoices(id) ON DELETE SET NULL,
  number       TEXT NOT NULL,
  notes        TEXT,
  total        NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_return_lines (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_id   UUID NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
  item_id     UUID REFERENCES catalog_items(id),
  description TEXT NOT NULL,
  qty         NUMERIC(14,3) NOT NULL,
  amount      NUMERIC(14,2) NOT NULL DEFAULT 0,
  batch_no    TEXT,
  serial_no   TEXT
);
