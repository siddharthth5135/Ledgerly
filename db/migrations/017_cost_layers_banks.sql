-- What each purchase still has left, so a sale takes the oldest cost first.
CREATE TABLE IF NOT EXISTS cost_layers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  item_id       UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  warehouse_id  UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  batch_no      TEXT,
  qty_left      NUMERIC(14,3) NOT NULL CHECK (qty_left >= 0),
  unit_cost     NUMERIC(14,4) NOT NULL DEFAULT 0,
  source        TEXT NOT NULL DEFAULT 'opening',
  ref_id        UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_cost_layers_item
  ON cost_layers (item_id, warehouse_id, created_at)
  WHERE qty_left > 0;

-- One layer for stock already on the shelf, at the item's current purchase price.
INSERT INTO cost_layers (owner_id, item_id, warehouse_id, qty_left, unit_cost, source)
SELECT ws.owner_id, ws.item_id, ws.warehouse_id, ws.qty, COALESCE(c.purchase_rate, 0), 'opening'
  FROM warehouse_stock ws
  JOIN catalog_items c ON c.id = ws.item_id
 WHERE ws.qty > 0
   AND NOT EXISTS (
     SELECT 1 FROM cost_layers l WHERE l.item_id = ws.item_id AND l.warehouse_id = ws.warehouse_id AND l.qty_left > 0
   );

CREATE TABLE IF NOT EXISTS money_accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      UUID NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('cash', 'bank')),
  bank_name     TEXT,
  account_no    TEXT,
  ifsc          TEXT,
  is_default    BOOLEAN NOT NULL DEFAULT FALSE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_money_accounts_name
  ON money_accounts (owner_id, lower(name))
  WHERE is_active;

INSERT INTO money_accounts (owner_id, name, kind, is_default)
SELECT o.id, 'Cash', 'cash', TRUE
  FROM owners o
 WHERE NOT EXISTS (SELECT 1 FROM money_accounts m WHERE m.owner_id = o.id AND m.kind = 'cash' AND m.is_active);

ALTER TABLE supplier_payments
  ADD COLUMN IF NOT EXISTS money_account_id UUID REFERENCES money_accounts(id) ON DELETE SET NULL;

UPDATE supplier_payments p
   SET money_account_id = m.id
  FROM money_accounts m
 WHERE p.money_account_id IS NULL
   AND m.owner_id = p.owner_id
   AND m.kind = 'cash'
   AND m.is_default;
