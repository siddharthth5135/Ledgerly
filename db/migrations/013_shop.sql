-- Shop setup: one stock figure per product (the counter). Warehouses come later.
ALTER TABLE owners
  ADD COLUMN IF NOT EXISTS shop_type TEXT;

ALTER TABLE catalog_items
  ADD COLUMN IF NOT EXISTS purchase_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS stock_qty NUMERIC(14,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS supplier_name TEXT,
  ADD COLUMN IF NOT EXISTS track_stock BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS stock_moves (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  item_id      UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  qty_delta    NUMERIC(14,3) NOT NULL,
  stock_after  NUMERIC(14,3) NOT NULL,
  reason       TEXT NOT NULL,
  note         TEXT,
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_stock_moves_owner ON stock_moves (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_stock_moves_item ON stock_moves (item_id, created_at DESC);
