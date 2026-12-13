/**
 * One shop, one stock number per item.
 * A second warehouse is a later phase — a new shop should be able to bill today.
 */
import { getPool, query, queryOne, queryRows } from "./db";
import { applyMove, recordMove } from "./inventory";

import { type ParsedItem } from "./shop-sheet";

export const SHOP_TYPES = [
  { id: "kirana", label: "Kirana / grocery", blurb: "Rice, oil, soap, biscuits" },
  { id: "hardware", label: "Hardware", blurb: "Cement, pipes, paint, tools" },
  { id: "garments", label: "Garments", blurb: "Shirts, fabric, stitched sets" },
  { id: "pharmacy", label: "Pharmacy", blurb: "Common medicines and wellness" },
  { id: "wholesale", label: "Wholesale", blurb: "Cartons and trade packs" },
  { id: "factory", label: "Factory", blurb: "More than one godown, packs, and batches" },
  { id: "electronics", label: "Electronics", blurb: "One serial number per piece" },
  { id: "restaurant", label: "Restaurant", blurb: "Ingredients by kg or litre" },
  { id: "distributor", label: "Distributor", blurb: "Godowns and carton purchases" },
  { id: "services", label: "Services", blurb: "Repair, rent, consulting — no stock count" },
  { id: "other", label: "My own list", blurb: "Blank shop. Add only what you sell." },
] as const;

export type ShopTypeId = (typeof SHOP_TYPES)[number]["id"];

export type ShopItem = {
  name: string;
  hsn: string;
  sale: number;
  purchase: number;
  stock: number;
  reorder: number;
  unit: string;
  gst: number;
  supplier: string;
  track: boolean;
  /** False when the sheet has no stock column, so an update must not wipe the counter. */
  stockKnown?: boolean;
  category?: string;
  barcode?: string;
  imageUrl?: string;
  trackBatch?: boolean;
  trackSerial?: boolean;
  packUnit?: string;
  packSize?: number;
};

const STARTERS: Record<ShopTypeId, ShopItem[]> = {
  kirana: [
    { name: "Rice 1 kg", hsn: "1006", sale: 60, purchase: 48, stock: 40, reorder: 10, unit: "kg", gst: 5, supplier: "", track: true },
    { name: "Wheat flour 1 kg", hsn: "1101", sale: 42, purchase: 34, stock: 30, reorder: 8, unit: "kg", gst: 5, supplier: "", track: true },
    { name: "Sunflower oil 1 L", hsn: "1512", sale: 145, purchase: 128, stock: 24, reorder: 6, unit: "L", gst: 5, supplier: "", track: true },
    { name: "Sugar 1 kg", hsn: "1701", sale: 48, purchase: 42, stock: 20, reorder: 8, unit: "kg", gst: 5, supplier: "", track: true },
    { name: "Toor dal 1 kg", hsn: "0713", sale: 150, purchase: 130, stock: 15, reorder: 5, unit: "kg", gst: 5, supplier: "", track: true },
    { name: "Bath soap", hsn: "3401", sale: 40, purchase: 28, stock: 36, reorder: 12, unit: "pcs", gst: 18, supplier: "", track: true },
    { name: "Detergent 1 kg", hsn: "3402", sale: 110, purchase: 88, stock: 12, reorder: 4, unit: "kg", gst: 18, supplier: "", track: true },
    { name: "Biscuits pack", hsn: "1905", sale: 20, purchase: 14, stock: 48, reorder: 12, unit: "pcs", gst: 18, supplier: "", track: true },
  ],
  hardware: [
    { name: "Cement bag", hsn: "2523", sale: 380, purchase: 340, stock: 50, reorder: 15, unit: "bag", gst: 28, supplier: "", track: true },
    { name: "PVC pipe 1 inch", hsn: "3917", sale: 95, purchase: 72, stock: 40, reorder: 10, unit: "pcs", gst: 18, supplier: "", track: true },
    { name: "Paint 1 L", hsn: "3208", sale: 280, purchase: 220, stock: 16, reorder: 4, unit: "L", gst: 18, supplier: "", track: true },
    { name: "Steel nail 1 kg", hsn: "7317", sale: 90, purchase: 70, stock: 20, reorder: 5, unit: "kg", gst: 18, supplier: "", track: true },
    { name: "Tap mixer", hsn: "8481", sale: 650, purchase: 480, stock: 8, reorder: 2, unit: "pcs", gst: 18, supplier: "", track: true },
  ],
  garments: [
    { name: "Cotton shirt", hsn: "6205", sale: 699, purchase: 420, stock: 20, reorder: 5, unit: "pcs", gst: 5, supplier: "", track: true },
    { name: "Trouser", hsn: "6203", sale: 899, purchase: 540, stock: 15, reorder: 4, unit: "pcs", gst: 12, supplier: "", track: true },
    { name: "Saree", hsn: "5208", sale: 1499, purchase: 980, stock: 10, reorder: 3, unit: "pcs", gst: 5, supplier: "", track: true },
    { name: "Kids T-shirt", hsn: "6109", sale: 299, purchase: 160, stock: 24, reorder: 6, unit: "pcs", gst: 5, supplier: "", track: true },
  ],
  pharmacy: [
    { name: "Paracetamol 500", hsn: "3004", sale: 30, purchase: 18, stock: 40, reorder: 10, unit: "strip", gst: 12, supplier: "", track: true },
    { name: "ORS packet", hsn: "3004", sale: 22, purchase: 14, stock: 30, reorder: 10, unit: "pcs", gst: 12, supplier: "", track: true },
    { name: "Antiseptic liquid", hsn: "3004", sale: 95, purchase: 70, stock: 12, reorder: 4, unit: "pcs", gst: 12, supplier: "", track: true },
    { name: "Bandage roll", hsn: "3005", sale: 35, purchase: 20, stock: 20, reorder: 6, unit: "pcs", gst: 12, supplier: "", track: true },
  ],
  wholesale: [
    { name: "Rice 25 kg bag", hsn: "1006", sale: 1400, purchase: 1220, stock: 40, reorder: 10, unit: "bag", gst: 5, supplier: "", track: true },
    { name: "Oil 15 L tin", hsn: "1512", sale: 2100, purchase: 1880, stock: 20, reorder: 5, unit: "tin", gst: 5, supplier: "", track: true },
    { name: "Soap carton", hsn: "3401", sale: 900, purchase: 720, stock: 15, reorder: 4, unit: "ctn", gst: 18, supplier: "", track: true },
  ],
  factory: [
    { name: "Raw sugar", hsn: "1701", sale: 0, purchase: 40, stock: 0, reorder: 100, unit: "kg", gst: 5, supplier: "", track: true },
    { name: "Finished pack", hsn: "1701", sale: 55, purchase: 42, stock: 0, reorder: 20, unit: "kg", gst: 5, supplier: "", track: true },
  ],
  electronics: [
    { name: "Mobile phone", hsn: "8517", sale: 15000, purchase: 12000, stock: 0, reorder: 2, unit: "pc", gst: 18, supplier: "", track: true },
  ],
  restaurant: [
    { name: "Cooking oil", hsn: "1512", sale: 0, purchase: 140, stock: 0, reorder: 5, unit: "L", gst: 5, supplier: "", track: true },
    { name: "Thali", hsn: "9963", sale: 180, purchase: 0, stock: 0, reorder: 0, unit: "pc", gst: 5, supplier: "", track: false },
  ],
  distributor: [
    { name: "Soap carton", hsn: "3401", sale: 900, purchase: 720, stock: 0, reorder: 4, unit: "pc", gst: 18, supplier: "", track: true },
  ],
  services: [
    { name: "Service visit", hsn: "9987", sale: 500, purchase: 0, stock: 0, reorder: 0, unit: "job", gst: 18, supplier: "", track: false },
    { name: "Monthly contract", hsn: "9987", sale: 5000, purchase: 0, stock: 0, reorder: 0, unit: "mo", gst: 18, supplier: "", track: false },
  ],
  other: [],
};

export function isShopType(v: string): v is ShopTypeId {
  return SHOP_TYPES.some((t) => t.id === v);
}

export type ProductRow = {
  id: string;
  name: string;
  hsn: string | null;
  default_rate: string;
  purchase_rate: string;
  gst_percent: string;
  unit: string | null;
  stock_qty: string;
  reorder_level: string;
  supplier_name: string | null;
  track_stock: boolean;
  is_active: boolean;
  category?: string | null;
  barcode?: string | null;
  image_url?: string | null;
  track_batch?: boolean;
  track_serial?: boolean;
  pack_unit?: string | null;
  pack_size?: string | null;
};

export function isLow(p: { stock_qty: string | number; reorder_level: string | number; track_stock: boolean }) {
  if (!p.track_stock) return false;
  const stock = Number(p.stock_qty);
  const reorder = Number(p.reorder_level);
  if (reorder > 0) return stock <= reorder;
  return stock <= 0;
}

export function cleanItemName(name: string) {
  return name.trim().replace(/\s+/g, " ").slice(0, 120);
}

const NAME_SQL = `lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower($2)`;

export async function listProducts(ownerId: string) {
  const owner = await queryOne<{ shop_type: string | null }>(
    `SELECT shop_type FROM owners WHERE id = $1`,
    [ownerId]
  );
  const products = await queryRows<ProductRow>(
    `SELECT id, name, hsn, default_rate, purchase_rate, gst_percent, unit,
            stock_qty, reorder_level, supplier_name, track_stock, is_active,
            category, barcode, image_url, track_batch, track_serial, pack_unit, pack_size
       FROM catalog_items
      WHERE owner_id = $1 AND is_active
      ORDER BY lower(name)`,
    [ownerId]
  );
  return {
    shopType: owner?.shop_type || null,
    products,
    low: products.filter(isLow),
  };
}

async function insertItem(ownerId: string, item: ShopItem) {
  return queryOne<{ id: string }>(
    `INSERT INTO catalog_items
       (owner_id, name, hsn, default_rate, gst_percent, unit, purchase_rate, stock_qty, reorder_level, supplier_name, track_stock,
        category, barcode, image_url, track_batch, track_serial, pack_unit, pack_size)
     VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      ownerId,
      cleanItemName(item.name),
      item.hsn || null,
      item.sale,
      item.gst,
      item.unit || "pcs",
      item.purchase,
      item.track ? item.reorder : 0,
      item.supplier || null,
      item.track,
      item.category || null,
      item.barcode || null,
      item.imageUrl || null,
      Boolean(item.trackBatch),
      Boolean(item.trackSerial),
      item.packUnit || null,
      item.packSize && item.packSize > 0 ? item.packSize : 1,
    ]
  );
}

export async function setupShop(ownerId: string, userId: string, shopType: ShopTypeId) {
  await query(`UPDATE owners SET shop_type = $2, updated_at = NOW() WHERE id = $1`, [ownerId, shopType]);
  const count = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM catalog_items WHERE owner_id = $1 AND is_active`,
    [ownerId]
  );
  const seeded: string[] = [];
  if (Number(count?.n || 0) === 0) {
    for (const item of STARTERS[shopType]) {
      const row = await insertItem(ownerId, item);
      if (row && item.track && item.stock > 0) {
        await recordMove(ownerId, userId, {
          itemId: row.id,
          qtyDelta: item.stock,
          reason: "opening",
          note: "Shop setup",
          unitCost: item.purchase,
        });
      }
      seeded.push(item.name);
    }
  }
  await writeAudit(ownerId, userId, "shop.setup", "owner", ownerId, null, { shopType, seeded: seeded.length });
  return listProducts(ownerId);
}

export async function addProduct(ownerId: string, userId: string, item: ShopItem) {
  const name = cleanItemName(item.name);
  if (!name) throw new Error("Item name is required");
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM catalog_items WHERE owner_id = $1 AND ${NAME_SQL} AND is_active`,
    [ownerId, name]
  );
  if (existing) throw new Error("That item is already in the shop. Edit it instead of adding it again.");
  if (item.trackBatch && item.trackSerial) throw new Error("Track either batches or serial numbers for an item, not both.");
  if ((item.trackBatch || item.trackSerial) && item.track && item.stock > 0) {
    throw new Error(
      `Opening stock of a ${item.trackBatch ? "batch" : "serial-number"} item needs its ${item.trackBatch ? "batch numbers" : "serial numbers"}. Save the item with stock 0, then enter the stock on a purchase bill.`
    );
  }
  if (item.track && item.stock > 0 && !(item.purchase > 0)) {
    throw new Error("Enter the purchase price. Opening stock is recorded in the books at that cost.");
  }
  if (item.barcode) {
    const clash = await queryOne<{ name: string }>(
      `SELECT name FROM catalog_items WHERE owner_id = $1 AND is_active AND barcode = $2`,
      [ownerId, item.barcode]
    );
    if (clash) throw new Error(`Barcode ${item.barcode} is already on ${clash.name}.`);
  }
  const row = await insertItem(ownerId, item);
  if (row && item.track && item.stock > 0) {
    await recordMove(ownerId, userId, {
      itemId: row.id,
      qtyDelta: item.stock,
      reason: "opening",
      note: "Added item",
      unitCost: item.purchase,
    });
  }
  await writeAudit(ownerId, userId, "product.create", "catalog_item", row?.id || null, null, item);
  return row;
}

export async function updateProduct(
  ownerId: string,
  userId: string,
  id: string,
  patch: Partial<ShopItem> & { active?: boolean; setStock?: boolean }
) {
  const before = await queryOne<ProductRow>(
    `SELECT id, name, hsn, default_rate, purchase_rate, gst_percent, unit, stock_qty, reorder_level, supplier_name, track_stock, is_active,
            category, barcode, image_url, track_batch, track_serial, pack_unit, pack_size
       FROM catalog_items WHERE id = $1 AND owner_id = $2`,
    [id, ownerId]
  );
  if (!before) throw new Error("Item not found");
  const name = patch.name ? cleanItemName(patch.name) || before.name : before.name;
  const wantsBatch = patch.trackBatch !== undefined ? patch.trackBatch : Boolean(before.track_batch);
  const wantsSerial = patch.trackSerial !== undefined ? patch.trackSerial : Boolean(before.track_serial);
  if (wantsBatch && wantsSerial) throw new Error("Track either batches or serial numbers for an item, not both.");
  if (Number(before.stock_qty) > 0 && ((wantsBatch && !before.track_batch) || (wantsSerial && !before.track_serial))) {
    throw new Error(
      `${before.name} already has ${Number(before.stock_qty)} in stock without ${wantsBatch ? "batch numbers" : "serial numbers"}. Count it to 0 first, or make a new item for the tracked stock.`
    );
  }
  if (patch.barcode && patch.barcode !== before.barcode) {
    const clash = await queryOne<{ name: string }>(
      `SELECT name FROM catalog_items WHERE owner_id = $1 AND is_active AND barcode = $2 AND id <> $3`,
      [ownerId, patch.barcode, id]
    );
    if (clash) throw new Error(`Barcode ${patch.barcode} is already on ${clash.name}.`);
  }
  await query(
    `UPDATE catalog_items
        SET name = $3,
            hsn = $4,
            default_rate = $5,
            purchase_rate = $6,
            gst_percent = $7,
            unit = $8,
            reorder_level = $9,
            supplier_name = $10,
            track_stock = $11,
            is_active = $12,
            category = $13,
            barcode = $14,
            image_url = $15,
            track_batch = $16,
            track_serial = $17,
            pack_unit = $18,
            pack_size = $19,
            updated_at = NOW()
      WHERE id = $1 AND owner_id = $2`,
    [
      id,
      ownerId,
      name,
      patch.hsn !== undefined ? patch.hsn || null : before.hsn,
      patch.sale !== undefined ? patch.sale : Number(before.default_rate),
      patch.purchase !== undefined ? patch.purchase : Number(before.purchase_rate),
      patch.gst !== undefined ? patch.gst : Number(before.gst_percent),
      patch.unit !== undefined ? patch.unit || "pcs" : before.unit,
      patch.reorder !== undefined ? patch.reorder : Number(before.reorder_level),
      patch.supplier !== undefined ? patch.supplier || null : before.supplier_name,
      patch.track !== undefined ? patch.track : before.track_stock,
      patch.active !== undefined ? patch.active : before.is_active,
      patch.category !== undefined ? patch.category || null : before.category || null,
      patch.barcode !== undefined ? patch.barcode || null : before.barcode || null,
      patch.imageUrl !== undefined ? patch.imageUrl || null : before.image_url || null,
      patch.trackBatch !== undefined ? patch.trackBatch : Boolean(before.track_batch),
      patch.trackSerial !== undefined ? patch.trackSerial : Boolean(before.track_serial),
      patch.packUnit !== undefined ? patch.packUnit || null : before.pack_unit || null,
      patch.packSize !== undefined ? patch.packSize : Number(before.pack_size || 1),
    ]
  );
  if (patch.setStock && patch.stock !== undefined && patch.stock !== Number(before.stock_qty)) {
    await recordMove(ownerId, userId, {
      itemId: id,
      qtyDelta: patch.stock - Number(before.stock_qty),
      reason: "count",
      note: "Sheet import",
    });
  }
  await writeAudit(ownerId, userId, "product.update", "catalog_item", id, before, patch);
}

/** Extra stock that did not come on a supplier bill (opening stock). A purchase bill is the normal way stock arrives. */
export async function receiveStock(
  ownerId: string,
  userId: string,
  id: string,
  qty: number,
  purchaseRate?: number,
  supplier?: string
) {
  if (!(qty > 0)) throw new Error("Enter how many arrived");
  const before = await queryOne<{ id: string; stock_qty: string }>(
    `SELECT id, stock_qty FROM catalog_items WHERE id = $1 AND owner_id = $2 AND is_active`,
    [id, ownerId]
  );
  if (!before) throw new Error("Item not found");
  if (purchaseRate != null && purchaseRate >= 0) {
    await query(`UPDATE catalog_items SET purchase_rate = $3, supplier_name = COALESCE(NULLIF($4,''), supplier_name) WHERE id = $1 AND owner_id = $2`, [
      id,
      ownerId,
      purchaseRate,
      supplier || "",
    ]);
  }
  await recordMove(ownerId, userId, {
    itemId: id,
    qtyDelta: qty,
    reason: "opening",
    note: supplier ? `Opening from ${supplier}` : "Opening stock",
    unitCost: purchaseRate,
  });
  const after = await queryOne<{ stock_qty: string }>(`SELECT stock_qty FROM catalog_items WHERE id = $1`, [id]);
  return Number(after?.stock_qty || 0);
}

/** Called after a bill is saved. Uses the same stock engine as purchase bills, so godown and batch stay in step. */
export async function deductSoldLines(
  ownerId: string,
  userId: string,
  lines: Array<{ description: string; qty: number; batchNo?: string; serial?: string }>,
  invoiceId?: string,
  warehouseId?: string
) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const warehouses = warehouseId
      ? (
          await client.query<{ id: string; name: string }>(
            `SELECT id, name FROM warehouses WHERE id = $1 AND owner_id = $2 AND is_active`,
            [warehouseId, ownerId]
          )
        ).rows
      : (
          await client.query<{ id: string; name: string }>(
            `SELECT id, name FROM warehouses WHERE owner_id = $1 AND is_active ORDER BY is_default DESC, name`,
            [ownerId]
          )
        ).rows;
    if (!warehouses.length) throw new Error("Add a godown before selling stock.");
    for (const line of lines) {
      const name = line.description.trim();
      if (!name || !(line.qty > 0)) continue;
      const found = await client.query<{ id: string; name: string; unit: string | null; track_stock: boolean; purchase_rate: string }>(
        `SELECT id, name, unit, track_stock, purchase_rate FROM catalog_items
          WHERE owner_id = $1 AND ${NAME_SQL} AND is_active LIMIT 1`,
        [ownerId, name]
      );
      const item = found.rows[0];
      if (!item || !item.track_stock) continue;
      let left = line.qty;
      for (const wh of warehouses) {
        if (left <= 1e-9) break;
        const row = await client.query<{ qty: string }>(
          `SELECT qty FROM warehouse_stock WHERE warehouse_id = $1 AND item_id = $2`,
          [wh.id, item.id]
        );
        const here = Number(row.rows[0]?.qty || 0);
        const take = warehouseId ? left : Math.min(left, here);
        if (take <= 1e-9) continue;
        await applyMove(client, ownerId, userId, {
          itemId: item.id,
          warehouseId: wh.id,
          qtyDelta: -take,
          reason: "sale",
          note: "Sale",
          batchNo: line.batchNo,
          serial: line.serial,
          unitCost: Number(item.purchase_rate),
          refType: invoiceId ? "invoice" : undefined,
          refId: invoiceId,
        });
        left -= take;
      }
      if (left > 1e-9) {
        const where = warehouses.map((w) => w.name).join(", ");
        throw new Error(
          `Only ${line.qty - left} ${item.unit || ""} of ${item.name} can be sold from ${where}. Move stock or lower the quantity.`
        );
      }
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function importProducts(ownerId: string, userId: string, items: ParsedItem[]) {
  let added = 0;
  let updated = 0;
  const failed: string[] = [];
  for (const item of items) {
    const name = cleanItemName(item.name);
    if (!name) continue;
    try {
      const existing = await queryOne<{ id: string }>(
        `SELECT id FROM catalog_items WHERE owner_id = $1 AND ${NAME_SQL} ORDER BY is_active DESC LIMIT 1`,
        [ownerId, name]
      );
      if (!existing) {
        await addProduct(ownerId, userId, {
          name,
          hsn: item.hsn || "",
          sale: item.sale ?? 0,
          purchase: item.purchase ?? 0,
          stock: item.stock ?? 0,
          reorder: item.reorder ?? 0,
          unit: item.unit || "pcs",
          gst: item.gst ?? 18,
          supplier: item.supplier || "",
          track: item.track !== false,
        });
        added += 1;
      } else {
        await updateProduct(ownerId, userId, existing.id, {
          name,
          active: true,
          setStock: item.stock !== undefined,
          stock: item.stock,
          ...(item.hsn !== undefined ? { hsn: item.hsn } : {}),
          ...(item.sale !== undefined ? { sale: item.sale } : {}),
          ...(item.purchase !== undefined ? { purchase: item.purchase } : {}),
          ...(item.unit !== undefined ? { unit: item.unit } : {}),
          ...(item.gst !== undefined ? { gst: item.gst } : {}),
          ...(item.supplier !== undefined ? { supplier: item.supplier } : {}),
          ...(item.reorder !== undefined ? { reorder: item.reorder } : {}),
        });
        updated += 1;
      }
    } catch (e) {
      failed.push(`${name}: ${e instanceof Error ? e.message : "could not save"}`);
    }
  }
  return { added, updated, failed };
}

/** A bill line must be a live shop item, and the quantity cannot pass the stock on hand. */
export async function applyShopToLines<T extends { description: string; qty: number; rate: number; hsn?: string; gst_percent?: number; serial?: string }>(
  ownerId: string,
  lines: T[]
): Promise<T[]> {
  const { products } = await listProducts(ownerId);
  if (!products.length) throw new Error("Add items in Shop before you make a bill.");
  const used = new Map<string, number>();
  const out: T[] = [];
  for (const line of lines) {
    const name = cleanItemName(line.description);
    const hit = products.find((p) => cleanItemName(p.name).toLowerCase() === name.toLowerCase());
    if (!hit) throw new Error(`“${name || "This line"}” is not in your shop. Choose an item from the list.`);
    const nextQty = (used.get(hit.id) || 0) + line.qty;
    used.set(hit.id, nextQty);
    const stock = Number(hit.stock_qty);
    const reserved = hit.track_stock
      ? Number(
          (
            await query<{ q: string }>(
              `SELECT COALESCE(SUM(l.qty - l.invoiced_qty - l.delivered_qty), 0) AS q
                 FROM sales_order_lines l
                 JOIN sales_orders o ON o.id = l.order_id
                WHERE o.owner_id = $1 AND o.status = 'open' AND l.item_id = $2`,
              [ownerId, hit.id]
            )
          ).rows[0]?.q || 0
        )
      : 0;
    if (hit.track_serial && !String(line.serial || "").trim()) {
      throw new Error(`${hit.name} is tracked by serial number. Enter the serial on the bill.`);
    }
    const free = stock - reserved;
    if (hit.track_stock && nextQty > free + 1e-9) {
      const left = Math.max(0, free);
      const held = reserved > 0 ? ` ${reserved} ${hit.unit || "pcs"} is promised on an open sales order.` : "";
      throw new Error(`Only ${left} ${hit.unit || "pcs"} of ${hit.name} is free to sell.${held}`);
    }
    out.push({
      ...line,
      description: hit.name,
      hsn: hit.hsn || line.hsn || "",
      gst_percent: Number(hit.gst_percent),
    } as T);
  }
  return out;
}

async function writeAudit(
  ownerId: string,
  userId: string,
  action: string,
  entityType: string,
  entityId: string | null,
  before: unknown,
  after: unknown
) {
  await query(
    `INSERT INTO audit_logs (owner_id, user_id, action, entity_type, entity_id, meta)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [ownerId, userId, action, entityType, entityId, JSON.stringify({ before, after })]
  );
}
