-- Payments to suppliers, and how much of a sales return was a credit note.
CREATE TABLE IF NOT EXISTS supplier_payments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  note        TEXT,
  created_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_supplier_payments_owner ON supplier_payments (owner_id, created_at DESC);

ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS credited NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS applied NUMERIC(14,2) NOT NULL DEFAULT 0;

-- Credit notes already saved: tax-inclusive value from the lines.
UPDATE sales_returns r
   SET credited = sub.credit,
       applied = sub.credit
  FROM (
    SELECT l.return_id,
           COALESCE(SUM(ROUND(l.amount * (1 + COALESCE(c.gst_percent, 0) / 100), 2)), 0) AS credit
      FROM sales_return_lines l
      LEFT JOIN catalog_items c ON c.id = l.item_id
     GROUP BY l.return_id
  ) sub
 WHERE r.id = sub.return_id
   AND r.credited = 0
   AND sub.credit > 0;

-- Money already paid to a supplier, before each payment was stored on its own.
INSERT INTO supplier_payments (owner_id, supplier_id, amount, note)
SELECT s.owner_id,
       s.id,
       ROUND((COALESCE(b.owed, 0) - s.balance)::numeric, 2),
       'Payment already made'
  FROM suppliers s
  LEFT JOIN (
    SELECT supplier_id, SUM(GREATEST(0, total - amount_paid)) AS owed
      FROM purchase_bills
     WHERE status = 'posted'
     GROUP BY supplier_id
  ) b ON b.supplier_id = s.id
 WHERE ROUND((COALESCE(b.owed, 0) - s.balance)::numeric, 2) > 0
   AND NOT EXISTS (
     SELECT 1 FROM supplier_payments p WHERE p.supplier_id = s.id
   );
