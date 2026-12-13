-- Vendors, bills and purchase orders shaped like Zoho Inventory / Vyapar.

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS pan TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_person TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS payment_days INT NOT NULL DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS gst_checked JSONB;

ALTER TABLE purchase_bills ADD COLUMN IF NOT EXISTS vendor_bill_no TEXT;
ALTER TABLE purchase_bills ADD COLUMN IF NOT EXISTS due_date DATE;
ALTER TABLE purchase_bills ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES purchase_orders(id) ON DELETE SET NULL;
ALTER TABLE purchase_bills ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE purchase_bills ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ;
UPDATE purchase_bills SET posted_at = created_at WHERE status <> 'draft' AND posted_at IS NULL;

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS order_date DATE NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS expected_date DATE;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS warehouse_id UUID REFERENCES warehouses(id);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS total NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS sent_via TEXT;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE purchase_order_lines ADD COLUMN IF NOT EXISTS gst_percent NUMERIC(6,2) NOT NULL DEFAULT 0;

-- Old "received" orders were turned into bills straight away: call them billed.
UPDATE purchase_orders SET status = 'billed' WHERE status = 'received';

UPDATE purchase_orders o
   SET total = sub.total
  FROM (
    SELECT order_id, ROUND(SUM(qty * rate), 2) AS total FROM purchase_order_lines GROUP BY order_id
  ) sub
 WHERE sub.order_id = o.id AND o.total = 0;

-- Duplicate numbers made by two clicks at once get a fresh number before the rule goes in.
DO $$
DECLARE
  t TEXT;
  p TEXT;
  r RECORD;
  n INT;
BEGIN
  FOR t, p IN SELECT * FROM (VALUES ('purchase_orders', 'PO'), ('purchase_bills', 'PUR'), ('sales_returns', 'RET')) v(t, p) LOOP
    FOR r IN EXECUTE format(
      'SELECT id, owner_id FROM (
         SELECT id, owner_id, row_number() OVER (PARTITION BY owner_id, number ORDER BY created_at, id) AS rn FROM %I
       ) x WHERE rn > 1', t)
    LOOP
      EXECUTE format(
        'SELECT COALESCE(MAX(CASE WHEN number ~ $2 THEN substring(number FROM $3)::INT END), 1000) + 1 FROM %I WHERE owner_id = $1', t)
        INTO n USING r.owner_id, '^' || p || '-[0-9]+$', length(p) + 2;
      EXECUTE format('UPDATE %I SET number = $2 WHERE id = $1', t) USING r.id, p || '-' || n;
    END LOOP;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_orders_number ON purchase_orders (owner_id, number);
CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_bills_number ON purchase_bills (owner_id, number);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_returns_number ON sales_returns (owner_id, number);
CREATE INDEX IF NOT EXISTS ix_stock_moves_item_reason ON stock_moves (item_id, reason, created_at);
