/**
 * Stock changes only inside a document: a posted purchase bill, a sale, a return,
 * a count, or a godown transfer. A draft purchase bill does not touch stock.
 */
import type { PoolClient } from "pg";
import { getPool, query, queryRows } from "./db";
import { isValidGstinChecksum, lookupGstin } from "./gst-compliance";
import { gstEntityKind, panFromGstin, stateFromGstin } from "./gst-states";
import { findExactByGstin } from "./suppliers";

type Db = Pick<PoolClient, "query">;

export type PurchaseLineIn = {
  itemId: string;
  qty: number;
  asPack?: boolean;
  rate?: number;
  gst?: number;
  batchNo?: string;
  expiry?: string;
  serials?: string;
};

async function defaultWarehouse(db: Db, ownerId: string) {
  const existing = await db.query(
    `SELECT id, name FROM warehouses
      WHERE owner_id = $1 AND is_active
      ORDER BY is_default DESC, created_at
      LIMIT 1`,
    [ownerId]
  );
  const row = existing.rows[0] as { id: string; name: string } | undefined;
  if (row) {
    await db.query(
      `INSERT INTO warehouse_stock (owner_id, warehouse_id, item_id, qty)
       SELECT $1, $2, id, stock_qty FROM catalog_items
        WHERE owner_id = $1 AND track_stock
       ON CONFLICT (warehouse_id, item_id) DO NOTHING`,
      [ownerId, row.id]
    );
    return row;
  }
  const created = await db.query(
    `INSERT INTO warehouses (owner_id, name, is_default) VALUES ($1, 'Main counter', TRUE) RETURNING id, name`,
    [ownerId]
  );
  const wh = created.rows[0] as { id: string; name: string };
  await db.query(
    `INSERT INTO warehouse_stock (owner_id, warehouse_id, item_id, qty)
     SELECT $1, $2, id, stock_qty FROM catalog_items WHERE owner_id = $1 AND track_stock
     ON CONFLICT (warehouse_id, item_id) DO NOTHING`,
    [ownerId, wh.id]
  );
  return wh;
}

type CostSlice = { qty: number; unitCost: number; batchNo: string | null };

async function insertLayer(
  db: Db,
  ownerId: string,
  itemId: string,
  warehouseId: string,
  slice: CostSlice,
  source: string,
  refId?: string
) {
  if (!(slice.qty > 0)) return;
  await db.query(
    `INSERT INTO cost_layers (owner_id, item_id, warehouse_id, batch_no, qty_left, unit_cost, source, ref_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [ownerId, itemId, warehouseId, slice.batchNo, slice.qty, slice.unitCost, source, refId || null]
  );
}

/** Stock coming in keeps its own cost. A later sale takes the oldest layer first. */
async function addCost(
  db: Db,
  ownerId: string,
  itemId: string,
  warehouseId: string,
  move: { qtyDelta: number; reason: string; batchNo?: string; unitCost?: number; refId?: string; inboundSlices?: CostSlice[] }
): Promise<CostSlice[]> {
  if (move.inboundSlices?.length) {
    for (const slice of move.inboundSlices) await insertLayer(db, ownerId, itemId, warehouseId, slice, move.reason, move.refId);
    return move.inboundSlices;
  }
  const slice = {
    qty: move.qtyDelta,
    unitCost: move.unitCost != null ? move.unitCost : 0,
    batchNo: move.batchNo || null,
  };
  await insertLayer(db, ownerId, itemId, warehouseId, slice, move.reason, move.refId);
  return [slice];
}

/** Oldest purchase first. Cancelling a bill removes that bill's layer before older ones. */
async function takeCost(
  db: Db,
  ownerId: string,
  itemId: string,
  warehouseId: string,
  qty: number,
  opts: { batchNo?: string; preferRefId?: string; fallback: number }
): Promise<CostSlice[]> {
  const rows = (
    await db.query(
      `SELECT id, qty_left, unit_cost, batch_no
         FROM cost_layers
        WHERE owner_id = $1 AND item_id = $2 AND warehouse_id = $3 AND qty_left > 0
          AND ($4::text IS NULL OR batch_no = $4)
        ORDER BY CASE WHEN $5::uuid IS NOT NULL AND ref_id = $5::uuid THEN 0 ELSE 1 END, created_at, id
        FOR UPDATE`,
      [ownerId, itemId, warehouseId, opts.batchNo || null, opts.preferRefId || null]
    )
  ).rows as { id: string; qty_left: string; unit_cost: string; batch_no: string | null }[];
  const out: CostSlice[] = [];
  let left = qty;
  for (const row of rows) {
    if (left <= 1e-9) break;
    const take = Math.min(left, Number(row.qty_left));
    await db.query(`UPDATE cost_layers SET qty_left = qty_left - $2 WHERE id = $1`, [row.id, take]);
    out.push({ qty: take, unitCost: Number(row.unit_cost), batchNo: row.batch_no });
    left -= take;
  }
  if (left > 1e-6) out.push({ qty: left, unitCost: opts.fallback, batchNo: opts.batchNo || null });
  return out;
}

export async function applyMove(
  db: Db,
  ownerId: string,
  userId: string,
  move: {
    itemId: string;
    warehouseId?: string;
    qtyDelta: number;
    reason: string;
    note?: string;
    batchNo?: string;
    expiry?: string | null;
    serial?: string;
    unitCost?: number;
    refType?: string;
    refId?: string;
    inboundSlices?: CostSlice[];
  }
): Promise<{ unitCost: number; slices: CostSlice[] }> {
  if (!move.qtyDelta) return { unitCost: 0, slices: [] };
  const wh = move.warehouseId
    ? ((
        await db.query(`SELECT id, name FROM warehouses WHERE id = $1 AND owner_id = $2 AND is_active`, [
          move.warehouseId,
          ownerId,
        ])
      ).rows[0] as { id: string; name: string } | undefined)
    : await defaultWarehouse(db, ownerId);
  if (!wh) throw new Error("That godown is not in this business.");

  const item = (
    await db.query(
      `SELECT id, name, unit, track_stock, track_batch, track_serial, purchase_rate
         FROM catalog_items WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
      [move.itemId, ownerId]
    )
  ).rows[0] as
    | {
        id: string;
        name: string;
        unit: string | null;
        track_stock: boolean;
        track_batch: boolean;
        track_serial: boolean;
        purchase_rate: string;
      }
    | undefined;
  if (!item) throw new Error("Item not found");
  if (!item.track_stock) return { unitCost: 0, slices: [] };

  await db.query(
    `INSERT INTO warehouse_stock (owner_id, warehouse_id, item_id, qty) VALUES ($1,$2,$3,0)
     ON CONFLICT (warehouse_id, item_id) DO NOTHING`,
    [ownerId, wh.id, item.id]
  );
  const before = Number(
    (
      await db.query(`SELECT qty FROM warehouse_stock WHERE warehouse_id = $1 AND item_id = $2 FOR UPDATE`, [
        wh.id,
        item.id,
      ])
    ).rows[0].qty
  );
  const after = before + move.qtyDelta;
  if (after < -1e-9) {
    throw new Error(`Only ${Math.max(0, before)} ${item.unit || ""} of ${item.name} left in ${wh.name}.`);
  }
  await db.query(`UPDATE warehouse_stock SET qty = $3 WHERE warehouse_id = $1 AND item_id = $2`, [
    wh.id,
    item.id,
    after,
  ]);

  if (item.track_batch) {
    if (move.batchNo) {
      const batch = (
        await db.query(
          `SELECT id, qty FROM item_batches
            WHERE item_id = $1 AND warehouse_id = $2 AND lower(batch_no) = lower($3)
            FOR UPDATE`,
          [item.id, wh.id, move.batchNo]
        )
      ).rows[0] as { id: string; qty: string } | undefined;
      if (!batch) {
        if (move.qtyDelta < 0) throw new Error(`Batch ${move.batchNo} of ${item.name} is not in ${wh.name}.`);
        await db.query(
          `INSERT INTO item_batches (owner_id, item_id, warehouse_id, batch_no, expiry_date, qty)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [ownerId, item.id, wh.id, move.batchNo, move.expiry || null, move.qtyDelta]
        );
      } else {
        const bAfter = Number(batch.qty) + move.qtyDelta;
        if (bAfter < -1e-9) throw new Error(`Only ${batch.qty} left in batch ${move.batchNo}.`);
        await db.query(
          `UPDATE item_batches SET qty = $2, expiry_date = COALESCE($3::date, expiry_date) WHERE id = $1`,
          [batch.id, bAfter, move.expiry || null]
        );
      }
    } else if (move.qtyDelta < 0) {
      let left = -move.qtyDelta;
      const batches = (
        await db.query(
          `SELECT id, batch_no, qty FROM item_batches
            WHERE item_id = $1 AND warehouse_id = $2 AND qty > 0
            ORDER BY expiry_date NULLS LAST, batch_no
            FOR UPDATE`,
          [item.id, wh.id]
        )
      ).rows as { id: string; batch_no: string; qty: string }[];
      for (const batch of batches) {
        if (left <= 1e-9) break;
        const take = Math.min(left, Number(batch.qty));
        await db.query(`UPDATE item_batches SET qty = qty - $2 WHERE id = $1`, [batch.id, take]);
        left -= take;
      }
      if (left > 1e-9) {
        throw new Error(`${item.name} needs a batch with enough stock. Receive it on a purchase bill first.`);
      }
    }
  }

  if (move.serial) {
    const serial = move.serial.trim();
    const found = (
      await db.query(
        `SELECT id, status FROM item_serials
          WHERE owner_id = $1 AND item_id = $2 AND lower(serial_no) = lower($3)
          FOR UPDATE`,
        [ownerId, item.id, serial]
      )
    ).rows[0] as { id: string; status: string } | undefined;
    if (move.qtyDelta < 0) {
      if (!found || found.status !== "in_stock") throw new Error(`Serial ${serial} is not in stock.`);
      await db.query(`UPDATE item_serials SET status = 'sold' WHERE id = $1`, [found.id]);
    } else if (found) {
      await db.query(`UPDATE item_serials SET status = 'in_stock', warehouse_id = $2 WHERE id = $1`, [found.id, wh.id]);
    } else {
      await db.query(
        `INSERT INTO item_serials (owner_id, item_id, warehouse_id, serial_no, status) VALUES ($1,$2,$3,$4,'in_stock')`,
        [ownerId, item.id, wh.id, serial]
      );
    }
  } else if (item.track_serial && move.qtyDelta < 0) {
    throw new Error(`${item.name} is tracked by serial number. Enter the serial on the bill.`);
  }

  const total = Number(
    (await db.query(`SELECT COALESCE(SUM(qty), 0) AS q FROM warehouse_stock WHERE item_id = $1`, [item.id])).rows[0].q
  );
  await db.query(`UPDATE catalog_items SET stock_qty = $2, updated_at = NOW() WHERE id = $1`, [item.id, total]);
  const fallback = move.unitCost != null ? move.unitCost : Number(item.purchase_rate);
  const slices =
    move.qtyDelta > 0
      ? await addCost(db, ownerId, item.id, wh.id, move)
      : await takeCost(db, ownerId, item.id, wh.id, -move.qtyDelta, {
          batchNo: move.batchNo,
          preferRefId: move.reason === "purchase_cancel" ? move.refId : undefined,
          fallback,
        });
  const takenQty = slices.reduce((s, x) => s + x.qty, 0);
  const takenValue = slices.reduce((s, x) => s + x.qty * x.unitCost, 0);
  const cost = takenQty > 0 ? Math.round((takenValue / takenQty) * 10000) / 10000 : fallback;
  await db.query(
    `INSERT INTO stock_moves
       (owner_id, item_id, qty_delta, stock_after, reason, note, created_by, warehouse_id, batch_no, serial_no, unit_cost, ref_type, ref_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      ownerId,
      item.id,
      move.qtyDelta,
      total,
      move.reason,
      move.note || null,
      userId,
      wh.id,
      move.batchNo || null,
      move.serial || null,
      cost,
      move.refType || null,
      move.refId || null,
    ]
  );
  return { unitCost: cost, slices };
}

async function withTx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await getPool().connect();
  try {
    await db.query("BEGIN");
    const out = await fn(db);
    await db.query("COMMIT");
    return out;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}

/** Must run inside withTx: the lock holds until COMMIT, so two clicks cannot take the same number. */
async function nextNumber(db: Db, ownerId: string, table: string, prefix: string) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${ownerId}:${table}`]);
  const r = await db.query(
    `SELECT COALESCE(MAX(CASE WHEN number ~ $2 THEN substring(number FROM $3::int)::INT END), 1000) AS n
       FROM ${table} WHERE owner_id = $1`,
    [ownerId, `^${prefix}-[0-9]+$`, prefix.length + 2]
  );
  return `${prefix}-${Number(r.rows[0].n) + 1}`;
}

function serialList(raw: string | undefined) {
  return (raw || "")
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function saleQtyFor(db: Db, ownerId: string, line: PurchaseLineIn) {
  const item = (
    await db.query(
      `SELECT id, name, pack_size, track_batch, track_serial, gst_percent, purchase_rate
         FROM catalog_items WHERE id = $1 AND owner_id = $2`,
      [line.itemId, ownerId]
    )
  ).rows[0] as
    | {
        id: string;
        name: string;
        pack_size: string;
        track_batch: boolean;
        track_serial: boolean;
        gst_percent: string;
        purchase_rate: string;
      }
    | undefined;
  if (!item) throw new Error("One of the lines is not in your shop.");
  const serials = serialList(line.serials);
  let saleQty = line.qty;
  if (serials.length) saleQty = serials.length;
  else if (line.asPack) saleQty = line.qty * Math.max(1, Number(item.pack_size) || 1);
  if (!(saleQty > 0)) throw new Error(`Enter a quantity for ${item.name}.`);
  if (item.track_batch && !line.batchNo) throw new Error(`${item.name} needs a batch number on the purchase bill.`);
  if (item.track_serial && !serials.length) throw new Error(`${item.name} needs the serial numbers on the purchase bill.`);
  const rate = line.rate != null ? line.rate : Number(item.purchase_rate);
  const gst = line.gst != null ? line.gst : Number(item.gst_percent);
  const amount = Math.round(line.qty * rate * 100) / 100;
  return { item, saleQty, serials, rate, gst, amount };
}

export async function savePurchaseBill(
  ownerId: string,
  userId: string,
  input: {
    id?: string;
    supplierId: string;
    warehouseId?: string;
    billDate?: string;
    dueDate?: string;
    vendorBillNo?: string;
    orderId?: string;
    source?: string;
    notes?: string;
    amountPaid?: number;
    post: boolean;
    lines: PurchaseLineIn[];
  }
) {
  if (!input.lines.length) throw new Error("Add at least one item on the supplier bill.");
  return withTx(async (db) => {
    const supplier = (
      await db.query(`SELECT id, name, payment_days FROM suppliers WHERE id = $1 AND owner_id = $2 AND is_active`, [
        input.supplierId,
        ownerId,
      ])
    ).rows[0] as { id: string; name: string; payment_days: number } | undefined;
    if (!supplier) throw new Error("Choose a vendor first.");
    const vendorBillNo = (input.vendorBillNo || "").trim();
    if (vendorBillNo) {
      const dup = (
        await db.query(
          `SELECT number FROM purchase_bills
            WHERE owner_id = $1 AND supplier_id = $2 AND lower(vendor_bill_no) = lower($3) AND status <> 'cancelled'
              AND id <> COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000')`,
          [ownerId, supplier.id, vendorBillNo, input.id || null]
        )
      ).rows[0] as { number: string } | undefined;
      if (dup) throw new Error(`${supplier.name}'s bill ${vendorBillNo} is already entered as ${dup.number}.`);
    }
    if (input.orderId) {
      const order = (
        await db.query(`SELECT status, supplier_id FROM purchase_orders WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [input.orderId, ownerId])
      ).rows[0] as { status: string; supplier_id: string | null } | undefined;
      if (!order) throw new Error("Purchase order not found");
      if (order.status === "billed") throw new Error("This purchase order is already billed.");
      if (order.status === "cancelled") throw new Error("This purchase order is cancelled.");
    }
    const billDate = input.billDate || new Date().toISOString().slice(0, 10);
    const dueDate =
      input.dueDate ||
      (supplier.payment_days > 0
        ? new Date(new Date(`${billDate}T00:00:00Z`).getTime() + supplier.payment_days * 86400000).toISOString().slice(0, 10)
        : billDate);
    if (dueDate < billDate) throw new Error("The due date cannot be before the bill date.");
    const wh = input.warehouseId
      ? ((await db.query(`SELECT id, name FROM warehouses WHERE id = $1 AND owner_id = $2`, [input.warehouseId, ownerId]))
          .rows[0] as { id: string; name: string } | undefined)
      : await defaultWarehouse(db, ownerId);
    if (!wh) throw new Error("Choose a godown.");

    const priced = [];
    for (const line of input.lines) priced.push(await saleQtyFor(db, ownerId, line));
    const taxable = priced.reduce((s, l) => s + l.amount, 0);
    const tax = priced.reduce((s, l) => s + Math.round((l.amount * l.gst) / 100 * 100) / 100, 0);
    const total = Math.round((taxable + tax) * 100) / 100;
    const paid = Math.max(0, Number(input.amountPaid || 0));

    let billId = input.id || "";
    if (billId) {
      const prev = (
        await db.query(`SELECT status FROM purchase_bills WHERE id = $1 AND owner_id = $2`, [billId, ownerId])
      ).rows[0] as { status: string } | undefined;
      if (!prev) throw new Error("Purchase bill not found");
      if (prev.status !== "draft") throw new Error("A published bill cannot be edited. Cancel it and make a new one.");
      await db.query(`DELETE FROM purchase_lines WHERE bill_id = $1`, [billId]);
      await db.query(
        `UPDATE purchase_bills
            SET supplier_id = $2, warehouse_id = $3, bill_date = $4::date, due_date = $11::date,
                notes = $5, taxable = $6, tax = $7, total = $8, amount_paid = $9, status = $10,
                vendor_bill_no = $12, order_id = COALESCE($13::uuid, order_id),
                posted_at = CASE WHEN $10 = 'posted' THEN NOW() ELSE NULL END
          WHERE id = $1`,
        [
          billId,
          supplier.id,
          wh.id,
          billDate,
          input.notes || null,
          taxable,
          tax,
          total,
          paid,
          input.post ? "posted" : "draft",
          dueDate,
          vendorBillNo || null,
          input.orderId || null,
        ]
      );
    } else {
      const number = await nextNumber(db, ownerId, "purchase_bills", "PUR");
      const inserted = await db.query(
        `INSERT INTO purchase_bills
           (owner_id, supplier_id, warehouse_id, number, bill_date, status, taxable, tax, total, amount_paid, notes, created_by,
            due_date, vendor_bill_no, order_id, source, posted_at)
         VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15,$16, CASE WHEN $6 = 'posted' THEN NOW() END)
         RETURNING id, number`,
        [
          ownerId,
          supplier.id,
          wh.id,
          number,
          billDate,
          input.post ? "posted" : "draft",
          taxable,
          tax,
          total,
          paid,
          input.notes || null,
          userId,
          dueDate,
          vendorBillNo || null,
          input.orderId || null,
          input.source === "scan" ? "scan" : input.orderId ? "order" : "manual",
        ]
      );
      billId = inserted.rows[0].id;
    }
    if (input.orderId) {
      await db.query(
        `UPDATE purchase_orders SET status = $2, updated_at = NOW() WHERE id = $1`,
        [input.orderId, input.post ? "billed" : "issued"]
      );
    }

    for (let i = 0; i < input.lines.length; i++) {
      const src = input.lines[i];
      const line = priced[i];
      await db.query(
        `INSERT INTO purchase_lines
           (bill_id, item_id, qty, as_pack, sale_qty, rate, gst_percent, line_amount, batch_no, expiry_date, serials)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          billId,
          src.itemId,
          src.qty,
          Boolean(src.asPack),
          line.saleQty,
          line.rate,
          line.gst,
          line.amount,
          src.batchNo || null,
          src.expiry || null,
          line.serials.join(", ") || null,
        ]
      );
      if (input.post) {
        if (line.serials.length) {
          for (const serial of line.serials) {
            await applyMove(db, ownerId, userId, {
              itemId: src.itemId,
              warehouseId: wh.id,
              qtyDelta: 1,
              reason: "purchase",
              note: `Purchase ${supplier.name}`,
              batchNo: src.batchNo,
              expiry: src.expiry,
              serial,
              unitCost: line.rate,
              refType: "purchase_bill",
              refId: billId,
            });
          }
        } else {
          await applyMove(db, ownerId, userId, {
            itemId: src.itemId,
            warehouseId: wh.id,
            qtyDelta: line.saleQty,
            reason: "purchase",
            note: `Purchase ${supplier.name}`,
            batchNo: src.batchNo,
            expiry: src.expiry,
            unitCost: line.rate,
            refType: "purchase_bill",
            refId: billId,
          });
        }
        await db.query(
          `UPDATE catalog_items SET purchase_rate = $2, supplier_name = $3, updated_at = NOW() WHERE id = $1`,
          [src.itemId, line.rate, supplier.name]
        );
      }
    }

    if (input.post) {
      await db.query(`UPDATE suppliers SET balance = balance + $2 WHERE id = $1`, [supplier.id, Math.max(0, total - paid)]);
    }
    const bill = (await db.query(`SELECT * FROM purchase_bills WHERE id = $1`, [billId])).rows[0];
    return bill;
  });
}

/** Names of this bill's items that were sold after the bill was published ($1 = bill id). */
const SOLD_SINCE_BILL = `(
  SELECT array_agg(DISTINCT c.name ORDER BY c.name)
    FROM purchase_lines l
    JOIN purchase_bills pb ON pb.id = l.bill_id
    JOIN catalog_items c ON c.id = l.item_id
   WHERE l.bill_id = $1
     AND EXISTS (
       SELECT 1 FROM stock_moves m
        WHERE m.item_id = l.item_id AND m.reason = 'sale'
          AND m.created_at >= COALESCE(pb.posted_at, pb.created_at)
     )
)`;

export async function cancelPurchaseBill(ownerId: string, userId: string, billId: string) {
  return withTx(async (db) => {
    const bill = (
      await db.query(`SELECT * FROM purchase_bills WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [billId, ownerId])
    ).rows[0] as
      | { id: string; status: string; supplier_id: string; warehouse_id: string; total: string; amount_paid: string; number: string }
      | undefined;
    if (!bill) throw new Error("Purchase bill not found");
    if (bill.status !== "posted") throw new Error("Only a published bill can be cancelled.");
    const sold = (await db.query(`SELECT ${SOLD_SINCE_BILL} AS names`, [bill.id])).rows[0] as { names: string[] | null };
    if (sold.names?.length) {
      throw new Error(
        `${sold.names.join(", ")} from this bill ${sold.names.length === 1 ? "has" : "have"} already been sold since this bill, so it can no longer be cancelled. If the vendor sends a correction, enter it as a new bill.`
      );
    }
    const lines = (
      await db.query(`SELECT * FROM purchase_lines WHERE bill_id = $1`, [billId])
    ).rows as {
      item_id: string;
      sale_qty: string;
      batch_no: string | null;
      serials: string | null;
      rate: string;
    }[];
    for (const line of lines) {
      const serials = serialList(line.serials || "");
      if (serials.length) {
        for (const serial of serials) {
          await applyMove(db, ownerId, userId, {
            itemId: line.item_id,
            warehouseId: bill.warehouse_id,
            qtyDelta: -1,
            reason: "purchase_cancel",
            note: `Cancel ${bill.number}`,
            batchNo: line.batch_no || undefined,
            serial,
            unitCost: Number(line.rate),
            refType: "purchase_bill",
            refId: bill.id,
          });
        }
      } else {
        await applyMove(db, ownerId, userId, {
          itemId: line.item_id,
          warehouseId: bill.warehouse_id,
          qtyDelta: -Number(line.sale_qty),
          reason: "purchase_cancel",
          note: `Cancel ${bill.number}`,
          batchNo: line.batch_no || undefined,
          unitCost: Number(line.rate),
          refType: "purchase_bill",
          refId: bill.id,
        });
      }
    }
    const owed = Math.max(0, Number(bill.total) - Number(bill.amount_paid));
    await db.query(`UPDATE suppliers SET balance = balance - $2 WHERE id = $1`, [bill.supplier_id, owed]);
    await db.query(`UPDATE purchase_bills SET status = 'cancelled' WHERE id = $1`, [bill.id]);
    await db.query(
      `UPDATE purchase_orders SET status = 'issued', updated_at = NOW()
        WHERE id = (SELECT order_id FROM purchase_bills WHERE id = $1) AND status = 'billed'`,
      [bill.id]
    );
    return { ok: true };
  });
}

export async function paySupplier(
  ownerId: string,
  userId: string,
  supplierId: string,
  amount: number,
  moneyAccountId?: string
) {
  if (!(amount > 0)) throw new Error("Enter the amount you paid.");
  return withTx(async (db) => {
    const account = moneyAccountId
      ? (
          await db.query(`SELECT id, name FROM money_accounts WHERE id = $1 AND owner_id = $2 AND is_active`, [
            moneyAccountId,
            ownerId,
          ])
        ).rows[0]
      : (
          await db.query(
            `SELECT id, name FROM money_accounts WHERE owner_id = $1 AND is_active ORDER BY is_default DESC, kind LIMIT 1`,
            [ownerId]
          )
        ).rows[0];
    if (!account) throw new Error("Add a cash or bank account before recording a payment.");
    const row = await db.query(
      `UPDATE suppliers SET balance = balance - $3 WHERE id = $1 AND owner_id = $2 RETURNING balance`,
      [supplierId, ownerId, amount]
    );
    if (!row.rows[0]) throw new Error("Supplier not found");
    await db.query(
      `INSERT INTO supplier_payments (owner_id, supplier_id, amount, note, created_by, money_account_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [ownerId, supplierId, amount, "Payment", userId, account.id]
    );
    return Number(row.rows[0].balance);
  });
}

export async function listMoneyAccounts(ownerId: string) {
  return queryRows(
    `SELECT id, name, kind, bank_name, account_no, ifsc, is_default
       FROM money_accounts WHERE owner_id = $1 AND is_active ORDER BY is_default DESC, name`,
    [ownerId]
  );
}

export async function saveMoneyAccount(
  ownerId: string,
  input: { name: string; kind: "cash" | "bank"; bankName?: string; accountNo?: string; ifsc?: string }
) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Name the account.");
  if (input.kind === "bank" && !input.accountNo?.trim()) throw new Error("Enter the bank account number.");
  const row = await query<{ id: string }>(
    `INSERT INTO money_accounts (owner_id, name, kind, bank_name, account_no, ifsc, is_default)
     VALUES ($1,$2,$3,$4,$5,$6,FALSE) RETURNING id`,
    [ownerId, name, input.kind === "bank" ? "bank" : "cash", input.bankName?.trim() || null, input.accountNo?.trim() || null, input.ifsc?.trim().toUpperCase() || null]
  );
  return row.rows[0].id;
}

export type SupplierIn = {
  id?: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  state?: string;
  address?: string;
  paymentDays?: number;
};

export async function saveSupplier(ownerId: string, input: SupplierIn) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Enter the vendor's name.");
  const gstin = (input.gstin || "").trim().toUpperCase();
  if (gstin && !isValidGstinChecksum(gstin)) {
    throw new Error(`${gstin} is not a valid GSTIN. Check the 15 characters on the vendor's bill.`);
  }
  const email = (input.email || "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That email address is not complete.");
  const phone = (input.phone || "").replace(/[^\d+]/g, "");
  if (phone && phone.replace(/^\+?91/, "").length !== 10) throw new Error("Enter a 10-digit mobile number.");

  const sameName = await queryRows<{ id: string; name: string }>(
    `SELECT id, name FROM suppliers WHERE owner_id = $1 AND lower(name) = lower($2) AND id <> COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000')`,
    [ownerId, name, input.id || null]
  );
  if (sameName[0]) {
    throw new Error(`A vendor named “${sameName[0].name}” is already saved. Open it from the vendor list, or use a different name.`);
  }
  if (gstin) {
    const sameGstin = await queryRows<{ name: string }>(
      `SELECT name FROM suppliers WHERE owner_id = $1 AND upper(gstin) = $2 AND id <> COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000')`,
      [ownerId, gstin, input.id || null]
    );
    if (sameGstin[0]) throw new Error(`GSTIN ${gstin} is already saved on vendor “${sameGstin[0].name}”.`);
  }
  const values = [
    name,
    phone || null,
    gstin || null,
    (input.address || "").trim() || null,
    email || null,
    (gstin ? stateFromGstin(gstin) : "") || (input.state || "").trim() || null,
    panFromGstin(gstin) || null,
    (input.contactPerson || "").trim() || null,
    Math.max(0, Math.min(365, Math.round(Number(input.paymentDays) || 0))),
  ];
  try {
    if (input.id) {
      const r = await query(
        `UPDATE suppliers SET name=$3, phone=$4, gstin=$5, address=$6, email=$7, state=$8, pan=$9, contact_person=$10, payment_days=$11
          WHERE id=$1 AND owner_id=$2`,
        [input.id, ownerId, ...values]
      );
      if (!r.rowCount) throw new Error("Vendor not found");
      return input.id;
    }
    const row = await query<{ id: string }>(
      `INSERT INTO suppliers (owner_id, name, phone, gstin, address, email, state, pan, contact_person, payment_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [ownerId, ...values]
    );
    return row.rows[0].id;
  } catch (e) {
    if ((e as { code?: string }).code === "23505") {
      throw new Error(`A vendor named “${name}” is already saved. Open it from the vendor list.`);
    }
    throw e;
  }
}

/** What we know about a GSTIN before the first purchase: the GST check, the trust network, and our own past bills. */
export async function checkVendorGstin(ownerId: string, raw: string) {
  const gstin = raw.trim().toUpperCase();
  const lookup = await lookupGstin(gstin);
  const network = lookup.validChecksum ? findExactByGstin(gstin) : undefined;
  const [buys, sales, saved] = await Promise.all([
    queryRows<{ bills: string; total: string; last: string | null }>(
      `SELECT COUNT(*)::text AS bills, COALESCE(SUM(b.total),0)::text AS total, MAX(b.bill_date)::text AS last
         FROM purchase_bills b JOIN suppliers s ON s.id = b.supplier_id
        WHERE b.owner_id = $1 AND upper(s.gstin) = $2 AND b.status = 'posted'`,
      [ownerId, gstin]
    ),
    queryRows<{ bills: string; total: string; last: string | null; name: string | null }>(
      `SELECT COUNT(*)::text AS bills, COALESCE(SUM(total_amount),0)::text AS total, MAX(issue_date)::text AS last, MAX(customer_name) AS name
         FROM invoices WHERE owner_id = $1 AND upper(customer_gstin) = $2 AND status NOT IN ('draft','cancelled')`,
      [ownerId, gstin]
    ),
    queryRows<{ id: string; name: string }>(`SELECT id, name FROM suppliers WHERE owner_id = $1 AND upper(gstin) = $2`, [ownerId, gstin]),
  ]);
  return {
    gstin,
    validFormat: lookup.validFormat,
    validChecksum: lookup.validChecksum,
    source: lookup.source,
    legalName: lookup.legalName || network?.name || null,
    tradeName: lookup.tradeName || network?.tradeName || null,
    registration: lookup.status || network?.status || null,
    state: stateFromGstin(gstin),
    pan: panFromGstin(gstin),
    kind: lookup.validFormat ? gstEntityKind(gstin) : "",
    network: network
      ? { trustScore: network.trustScore, riskLevel: network.riskLevel, badge: network.badge, city: network.city }
      : null,
    history: {
      purchaseBills: Number(buys[0]?.bills || 0),
      purchased: Number(buys[0]?.total || 0),
      lastPurchase: buys[0]?.last || null,
      salesBills: Number(sales[0]?.bills || 0),
      sold: Number(sales[0]?.total || 0),
      lastSale: sales[0]?.last || null,
      customerName: sales[0]?.name || null,
    },
    savedAs: saved[0] || null,
    error: lookup.error || null,
  };
}

export async function addWarehouse(ownerId: string, name: string) {
  const clean = name.trim();
  if (!clean) throw new Error("Name the godown.");
  await withTx(async (db) => {
    await defaultWarehouse(db, ownerId);
    return null;
  });
  const row = await query<{ id: string }>(
    `INSERT INTO warehouses (owner_id, name, is_default) VALUES ($1,$2,FALSE) RETURNING id`,
    [ownerId, clean]
  );
  return row.rows[0].id;
}

export async function transferStock(
  ownerId: string,
  userId: string,
  input: { itemId: string; fromId: string; toId: string; qty: number }
) {
  if (!(input.qty > 0)) throw new Error("Enter how much to move.");
  if (input.fromId === input.toId) throw new Error("Pick two different godowns.");
  return withTx(async (db) => {
    const out = await applyMove(db, ownerId, userId, {
      itemId: input.itemId,
      warehouseId: input.fromId,
      qtyDelta: -input.qty,
      reason: "transfer",
      note: "Moved out",
    });
    await applyMove(db, ownerId, userId, {
      itemId: input.itemId,
      warehouseId: input.toId,
      qtyDelta: input.qty,
      reason: "transfer",
      note: "Moved in",
      inboundSlices: out.slices,
    });
    return { ok: true };
  });
}

export async function adjustStock(
  ownerId: string,
  userId: string,
  input: { itemId: string; warehouseId?: string; counted: number; reason: string; note?: string }
) {
  const reason = ["count", "damage", "theft"].includes(input.reason) ? input.reason : "count";
  return withTx(async (db) => {
    const wh = input.warehouseId
      ? ((await db.query(`SELECT id FROM warehouses WHERE id=$1 AND owner_id=$2`, [input.warehouseId, ownerId])).rows[0] as
          | { id: string }
          | undefined)
      : await defaultWarehouse(db, ownerId);
    if (!wh) throw new Error("Godown not found");
    await db.query(
      `INSERT INTO warehouse_stock (owner_id, warehouse_id, item_id, qty) VALUES ($1,$2,$3,0)
       ON CONFLICT (warehouse_id, item_id) DO NOTHING`,
      [ownerId, wh.id, input.itemId]
    );
    const current = Number(
      (await db.query(`SELECT qty FROM warehouse_stock WHERE warehouse_id=$1 AND item_id=$2`, [wh.id, input.itemId])).rows[0]
        .qty
    );
    const delta = input.counted - current;
    if (Math.abs(delta) < 1e-9) return { ok: true, unchanged: true };
    await applyMove(db, ownerId, userId, {
      itemId: input.itemId,
      warehouseId: wh.id,
      qtyDelta: delta,
      reason,
      note: input.note || `Counted ${input.counted}`,
    });
    return { ok: true, delta };
  });
}

export async function postSalesReturn(
  ownerId: string,
  userId: string,
  input: {
    invoiceId?: string;
    notes?: string;
    warehouseId?: string;
    lines: { description: string; qty: number; rate?: number; batchNo?: string; serial?: string }[];
  }
) {
  const lines = input.lines.filter((l) => l.qty > 0 && l.description.trim());
  if (!lines.length) throw new Error("Enter what came back and how much.");
  return withTx(async (db) => {
    const wh = input.warehouseId ? { id: input.warehouseId } : await defaultWarehouse(db, ownerId);
    const number = await nextNumber(db, ownerId, "sales_returns", "RET");
    let total = 0;
    let credit = 0;
    const ret = await db.query(
      `INSERT INTO sales_returns (owner_id, invoice_id, number, notes, total, created_by)
       VALUES ($1,$2,$3,$4,0,$5) RETURNING id`,
      [ownerId, input.invoiceId || null, number, input.notes || null, userId]
    );
    const returnId = ret.rows[0].id as string;
    for (const line of lines) {
      const item = (
        await db.query(
          `SELECT id, purchase_rate, default_rate, gst_percent FROM catalog_items
            WHERE owner_id = $1 AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower($2) AND is_active
            LIMIT 1`,
          [ownerId, line.description.trim().replace(/\s+/g, " ")]
        )
      ).rows[0] as { id: string; purchase_rate: string; default_rate: string; gst_percent: string } | undefined;
      const amount = Math.round(line.qty * Number(line.rate ?? (item ? item.default_rate : 0)) * 100) / 100;
      const withTax = Math.round(amount * (1 + Number(item?.gst_percent || 0) / 100) * 100) / 100;
      total += amount;
      credit += withTax;
      await db.query(
        `INSERT INTO sales_return_lines (return_id, item_id, description, qty, amount, batch_no, serial_no)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [returnId, item?.id || null, line.description.trim(), line.qty, amount, line.batchNo || null, line.serial || null]
      );
      if (item) {
        let unitCost = Number(item.purchase_rate);
        if (input.invoiceId) {
          const sale = (
            await db.query(
              `SELECT unit_cost FROM stock_moves
                WHERE ref_type = 'invoice' AND ref_id = $1 AND item_id = $2 AND reason = 'sale'
                ORDER BY created_at DESC LIMIT 1`,
              [input.invoiceId, item.id]
            )
          ).rows[0] as { unit_cost: string } | undefined;
          if (sale) unitCost = Number(sale.unit_cost);
        }
        await applyMove(db, ownerId, userId, {
          itemId: item.id,
          warehouseId: wh.id,
          qtyDelta: line.qty,
          reason: "return",
          note: number,
          batchNo: line.batchNo,
          serial: line.serial,
          unitCost,
          refType: "sales_return",
          refId: returnId,
        });
      }
    }
    let credited = 0;
    if (input.invoiceId && credit > 0) {
      const inv = (
        await db.query(
          `SELECT total_amount, amount_received, status FROM invoices WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
          [input.invoiceId, ownerId]
        )
      ).rows[0] as { total_amount: string; amount_received: string; status: string } | undefined;
      if (!inv) throw new Error("That bill was not found.");
      if (inv.status === "cancelled" || inv.status === "draft") throw new Error("A draft or cancelled bill cannot take a return.");
      const due = Math.max(0, Number(inv.total_amount) - Number(inv.amount_received));
      credited = Math.min(credit, due);
      if (credited > 0) {
        const next = Math.round((Number(inv.amount_received) + credited) * 100) / 100;
        const settled = next >= Number(inv.total_amount) - 0.009;
        await db.query(
          `UPDATE invoices
              SET amount_received = $2,
                  money_received = $3,
                  status = CASE WHEN $3 THEN 'paid'::invoice_status ELSE status END,
                  updated_at = NOW()
            WHERE id = $1`,
          [input.invoiceId, next, settled]
        );
      }
    }
    await db.query(`UPDATE sales_returns SET total = $2, credited = $3, applied = $4 WHERE id = $1`, [
      returnId,
      total,
      credit,
      credited,
    ]);
    return { id: returnId, number, total, credited };
  });
}

export type OrderLineIn = { itemId: string; qty: number; rate?: number; gst?: number };

async function priceOrderLines(db: Db, ownerId: string, lines: OrderLineIn[]) {
  const out: { itemId: string; qty: number; rate: number; gst: number }[] = [];
  for (const line of lines) {
    const item = (
      await db.query(`SELECT name, purchase_rate, gst_percent FROM catalog_items WHERE id = $1 AND owner_id = $2 AND is_active`, [
        line.itemId,
        ownerId,
      ])
    ).rows[0] as { name: string; purchase_rate: string; gst_percent: string } | undefined;
    if (!item) throw new Error("One of the lines is not an item in your shop.");
    if (!(line.qty > 0)) throw new Error(`Enter a quantity for ${item.name}.`);
    const rate = line.rate != null && line.rate >= 0 ? line.rate : Number(item.purchase_rate);
    const gst = line.gst != null && line.gst >= 0 ? line.gst : Number(item.gst_percent);
    out.push({ itemId: line.itemId, qty: line.qty, rate, gst });
  }
  const total = out.reduce((s, l) => s + Math.round(l.qty * l.rate * (1 + l.gst / 100) * 100) / 100, 0);
  return { lines: out, total: Math.round(total * 100) / 100 };
}

async function writeOrderLines(db: Db, orderId: string, lines: { itemId: string; qty: number; rate: number; gst: number }[]) {
  await db.query(`DELETE FROM purchase_order_lines WHERE order_id = $1`, [orderId]);
  for (const l of lines) {
    await db.query(`INSERT INTO purchase_order_lines (order_id, item_id, qty, rate, gst_percent) VALUES ($1,$2,$3,$4,$5)`, [
      orderId,
      l.itemId,
      l.qty,
      l.rate,
      l.gst,
    ]);
  }
}

export async function savePurchaseOrder(
  ownerId: string,
  input: {
    id?: string;
    supplierId: string;
    orderDate?: string;
    expectedDate?: string;
    warehouseId?: string;
    notes?: string;
    lines: OrderLineIn[];
  }
) {
  const lines = input.lines.filter((l) => l.itemId);
  if (!lines.length) throw new Error("Add at least one item to the purchase order.");
  return withTx(async (db) => {
    const supplier = (
      await db.query(`SELECT id FROM suppliers WHERE id = $1 AND owner_id = $2 AND is_active`, [input.supplierId, ownerId])
    ).rows[0];
    if (!supplier) throw new Error("Choose the vendor for this order.");
    const priced = await priceOrderLines(db, ownerId, lines);
    if (input.id) {
      const prev = (
        await db.query(`SELECT status, number FROM purchase_orders WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [input.id, ownerId])
      ).rows[0] as { status: string; number: string } | undefined;
      if (!prev) throw new Error("Purchase order not found");
      if (prev.status === "billed" || prev.status === "cancelled") throw new Error(`${prev.number} is ${prev.status} and cannot be edited.`);
      await db.query(
        `UPDATE purchase_orders
            SET supplier_id = $3, order_date = COALESCE($4::date, order_date), expected_date = $5::date,
                warehouse_id = $6, notes = $7, total = $8, updated_at = NOW()
          WHERE id = $1 AND owner_id = $2`,
        [input.id, ownerId, input.supplierId, input.orderDate || null, input.expectedDate || null, input.warehouseId || null, input.notes || null, priced.total]
      );
      await writeOrderLines(db, input.id, priced.lines);
      return { id: input.id, number: prev.number };
    }
    const number = await nextNumber(db, ownerId, "purchase_orders", "PO");
    const row = (
      await db.query(
        `INSERT INTO purchase_orders (owner_id, supplier_id, number, status, order_date, expected_date, warehouse_id, notes, total)
         VALUES ($1,$2,$3,'draft',COALESCE($4::date, CURRENT_DATE),$5::date,$6,$7,$8) RETURNING id`,
        [ownerId, input.supplierId, number, input.orderDate || null, input.expectedDate || null, input.warehouseId || null, input.notes || null, priced.total]
      )
    ).rows[0] as { id: string };
    await writeOrderLines(db, row.id, priced.lines);
    return { id: row.id, number };
  });
}

export async function purchaseOrderDetail(ownerId: string, orderId: string) {
  const head = (
    await queryRows<Record<string, unknown>>(
      `SELECT o.id, o.number, o.status, o.notes, o.total, o.order_date::text AS order_date, o.expected_date::text AS expected_date,
              o.warehouse_id, o.sent_at, o.sent_via, o.supplier_id,
              s.name AS supplier, s.phone AS supplier_phone, s.email AS supplier_email, s.gstin AS supplier_gstin
         FROM purchase_orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
        WHERE o.id = $1 AND o.owner_id = $2`,
      [orderId, ownerId]
    )
  )[0];
  if (!head) throw new Error("Purchase order not found");
  const lines = await queryRows(
    `SELECT l.item_id, l.qty, l.rate, l.gst_percent, c.name, c.unit, c.hsn
       FROM purchase_order_lines l JOIN catalog_items c ON c.id = l.item_id
      WHERE l.order_id = $1 ORDER BY c.name`,
    [orderId]
  );
  return { ...head, lines };
}

export async function setOrderStatus(ownerId: string, orderId: string, action: "sent" | "cancel" | "delete" | "reopen", via?: string) {
  return withTx(async (db) => {
    const order = (
      await db.query(`SELECT status, number FROM purchase_orders WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [orderId, ownerId])
    ).rows[0] as { status: string; number: string } | undefined;
    if (!order) throw new Error("Purchase order not found");
    if (order.status === "billed") throw new Error(`${order.number} is already billed.`);
    if (action === "sent") {
      if (order.status === "cancelled") throw new Error(`${order.number} is cancelled.`);
      await db.query(
        `UPDATE purchase_orders SET status = 'issued', sent_at = NOW(), sent_via = $2, updated_at = NOW() WHERE id = $1`,
        [orderId, via === "email" ? "email" : via === "whatsapp" ? "whatsapp" : "manual"]
      );
    } else if (action === "cancel") {
      await db.query(`UPDATE purchase_orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [orderId]);
    } else if (action === "reopen") {
      if (order.status !== "cancelled") throw new Error(`${order.number} is not cancelled.`);
      await db.query(`UPDATE purchase_orders SET status = 'draft', updated_at = NOW() WHERE id = $1`, [orderId]);
    } else {
      if (order.status !== "draft" && order.status !== "cancelled") {
        throw new Error(`${order.number} was already sent to the vendor. Cancel it instead of deleting it.`);
      }
      await db.query(`DELETE FROM purchase_orders WHERE id = $1`, [orderId]);
    }
    return { number: order.number };
  });
}

/** Zoho “pending replenishments”: low items, what is already on order, and a suggested quantity. */
export async function reorderSuggestions(ownerId: string) {
  const rows = await queryRows<{
    id: string;
    name: string;
    unit: string | null;
    stock_qty: string;
    reorder_level: string;
    purchase_rate: string;
    gst_percent: string;
    supplier_name: string | null;
    supplier_id: string | null;
    on_order: string;
    sold_30: string;
  }>(
    `SELECT c.id, c.name, c.unit, c.stock_qty, c.reorder_level, c.purchase_rate, c.gst_percent, c.supplier_name,
            s.id AS supplier_id,
            COALESCE((
              SELECT SUM(l.qty) FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.order_id
               WHERE l.item_id = c.id AND o.status IN ('draft','issued')
            ), 0) AS on_order,
            COALESCE((
              SELECT SUM(-m.qty_delta) FROM stock_moves m
               WHERE m.item_id = c.id AND m.reason = 'sale' AND m.created_at >= NOW() - INTERVAL '30 days'
            ), 0) AS sold_30
       FROM catalog_items c
       LEFT JOIN suppliers s ON s.owner_id = c.owner_id AND s.is_active AND lower(s.name) = lower(btrim(c.supplier_name))
      WHERE c.owner_id = $1 AND c.is_active AND c.track_stock AND c.reorder_level > 0 AND c.stock_qty <= c.reorder_level
      ORDER BY (c.stock_qty / NULLIF(c.reorder_level, 0)), c.name`,
    [ownerId]
  );
  return rows.map((r) => {
    const stock = Number(r.stock_qty);
    const level = Number(r.reorder_level);
    const onOrder = Number(r.on_order);
    const sold30 = Number(r.sold_30);
    // Fill up to twice the reorder level, or a month of sales if that is more.
    const target = Math.max(level * 2, Math.ceil(sold30));
    const suggested = Math.max(0, Math.ceil(target - stock - onOrder));
    return {
      itemId: r.id,
      name: r.name,
      unit: r.unit,
      stock,
      reorderLevel: level,
      onOrder,
      sold30,
      suggested,
      rate: Number(r.purchase_rate),
      gst: Number(r.gst_percent),
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
    };
  });
}

export async function createOrdersFromSuggestions(
  ownerId: string,
  picks: { itemId: string; qty: number; supplierId: string; rate?: number }[]
) {
  const chosen = picks.filter((p) => p.itemId && p.qty > 0);
  if (!chosen.length) throw new Error("Tick at least one item and enter a quantity.");
  const missing = chosen.find((p) => !p.supplierId);
  if (missing) throw new Error("Choose a vendor for every ticked item.");
  const groups = new Map<string, typeof chosen>();
  for (const p of chosen) groups.set(p.supplierId, [...(groups.get(p.supplierId) || []), p]);
  const made: { id: string; number: string }[] = [];
  for (const [supplierId, lines] of groups) {
    made.push(
      await savePurchaseOrder(ownerId, {
        supplierId,
        notes: "From the reorder list",
        lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, rate: l.rate })),
      })
    );
  }
  return made;
}

export async function purchaseBillDetail(ownerId: string, billId: string) {
  const head = (
    await queryRows<Record<string, unknown>>(
      `SELECT b.id, b.number, b.status, b.supplier_id, b.warehouse_id, b.bill_date::text AS bill_date, b.due_date::text AS due_date,
              b.vendor_bill_no, b.order_id, b.notes, b.taxable, b.tax, b.total, b.amount_paid, b.source,
              s.name AS supplier, s.gstin AS supplier_gstin, o.number AS order_number
         FROM purchase_bills b
         JOIN suppliers s ON s.id = b.supplier_id
         LEFT JOIN purchase_orders o ON o.id = b.order_id
        WHERE b.id = $1 AND b.owner_id = $2`,
      [billId, ownerId]
    )
  )[0];
  if (!head) throw new Error("Purchase bill not found");
  const lines = await queryRows(
    `SELECT l.item_id, l.qty, l.as_pack, l.sale_qty, l.rate, l.gst_percent, l.line_amount, l.batch_no,
            l.expiry_date::text AS expiry_date, l.serials, c.name, c.unit, c.hsn
       FROM purchase_lines l JOIN catalog_items c ON c.id = l.item_id
      WHERE l.bill_id = $1`,
    [billId]
  );
  return { ...head, lines };
}

export async function deleteDraftBill(ownerId: string, billId: string) {
  const r = await query(`DELETE FROM purchase_bills WHERE id = $1 AND owner_id = $2 AND status = 'draft' RETURNING order_id`, [billId, ownerId]);
  if (!r.rowCount) throw new Error("Only a draft bill can be deleted. Cancel a published bill instead.");
}

export async function savePrice(ownerId: string, listName: string, itemId: string, rate: number) {
  const name = listName.trim();
  if (!name) throw new Error("Name the price list.");
  const existing = await query<{ id: string }>(
    `SELECT id FROM price_lists WHERE owner_id = $1 AND lower(name) = lower($2)`,
    [ownerId, name]
  );
  const id =
    existing.rows[0]?.id ||
    (
      await query<{ id: string }>(`INSERT INTO price_lists (owner_id, name) VALUES ($1,$2) RETURNING id`, [
        ownerId,
        name,
      ])
    ).rows[0].id;
  await query(
    `INSERT INTO price_list_rates (price_list_id, item_id, rate) VALUES ($1,$2,$3)
     ON CONFLICT (price_list_id, item_id) DO UPDATE SET rate = EXCLUDED.rate`,
    [id, itemId, rate]
  );
  return id;
}

export async function applyCustomerPrices<T extends { description: string; rate: number }>(
  ownerId: string,
  priceListId: string | null | undefined,
  lines: T[]
): Promise<T[]> {
  if (!priceListId) return lines;
  const rates = await queryRows<{ name: string; rate: string }>(
    `SELECT c.name, r.rate
       FROM price_list_rates r
       JOIN catalog_items c ON c.id = r.item_id
      WHERE r.price_list_id = $1 AND c.owner_id = $2`,
    [priceListId, ownerId]
  );
  const map = new Map(rates.map((r) => [r.name.trim().toLowerCase(), Number(r.rate)]));
  return lines.map((line) => {
    const rate = map.get(line.description.trim().toLowerCase());
    return rate != null ? { ...line, rate } : line;
  });
}

export async function grossProfit(ownerId: string) {
  const sales = await query<{ taxable: string; bills: string }>(
    `SELECT COALESCE(SUM(taxable_amount),0) AS taxable, COUNT(*)::text AS bills
       FROM invoices
      WHERE owner_id = $1 AND status <> 'draft'
        AND issue_date >= date_trunc('month', CURRENT_DATE)::date`,
    [ownerId]
  );
  const cost = await query<{ cogs: string }>(
    `SELECT COALESCE(SUM(-qty_delta * COALESCE(unit_cost, 0)), 0) AS cogs
       FROM stock_moves
      WHERE owner_id = $1 AND reason = 'sale'
        AND created_at >= date_trunc('month', CURRENT_DATE)`,
    [ownerId]
  );
  const taxable = Number(sales.rows[0].taxable);
  const cogs = Number(cost.rows[0].cogs);
  return { taxable, cogs, gross: taxable - cogs, bills: Number(sales.rows[0].bills) };
}

/** Several stock changes in one transaction, so a failed line does not leave the others posted. */
export async function applyStockLines(
  ownerId: string,
  userId: string,
  moves: Parameters<typeof applyMove>[3][]
) {
  return withTx(async (db) => {
    const out: { unitCost: number }[] = [];
    for (const move of moves) out.push(await applyMove(db, ownerId, userId, move));
    return out;
  });
}

export async function recordMove(
  ownerId: string,
  userId: string,
  move: Parameters<typeof applyMove>[3]
) {
  return withTx((db) => applyMove(db, ownerId, userId, move));
}

export async function inventoryHome(ownerId: string) {
  await withTx(async (db) => {
    await defaultWarehouse(db, ownerId);
    return null;
  });
  const [warehouses, suppliers, bills, moves, orders, returns, lists, batches, rates, openInvoices, profit, accounts] = await Promise.all([
    queryRows(`SELECT id, name, is_default FROM warehouses WHERE owner_id = $1 AND is_active ORDER BY is_default DESC, name`, [ownerId]),
    queryRows(
      `SELECT s.id, s.name, s.phone, s.email, s.gstin, s.state, s.pan, s.address, s.contact_person, s.payment_days, s.balance,
              (SELECT COUNT(*) FROM purchase_bills b WHERE b.supplier_id = s.id AND b.status = 'posted')::int AS bills,
              (SELECT MAX(bill_date)::text FROM purchase_bills b WHERE b.supplier_id = s.id AND b.status = 'posted') AS last_bill
         FROM suppliers s WHERE s.owner_id = $1 AND s.is_active ORDER BY s.name`,
      [ownerId]
    ),
    queryRows(
      `SELECT b.id, b.number, b.status, b.total, b.amount_paid, b.bill_date::text AS bill_date, b.due_date::text AS due_date,
              b.vendor_bill_no, b.source, s.name AS supplier, o.number AS order_number,
              (b.status = 'posted' AND ${SOLD_SINCE_BILL.replace("l.bill_id = $1", "l.bill_id = b.id")} IS NULL) AS can_cancel
         FROM purchase_bills b
         JOIN suppliers s ON s.id = b.supplier_id
         LEFT JOIN purchase_orders o ON o.id = b.order_id
        WHERE b.owner_id = $1 ORDER BY b.created_at DESC LIMIT 50`,
      [ownerId]
    ),
    queryRows(
      `SELECT m.created_at, m.reason, m.qty_delta, m.stock_after, m.note, m.batch_no, m.serial_no, c.name AS item, w.name AS warehouse
         FROM stock_moves m
         JOIN catalog_items c ON c.id = m.item_id
         LEFT JOIN warehouses w ON w.id = m.warehouse_id
        WHERE m.owner_id = $1
        ORDER BY m.created_at DESC LIMIT 40`,
      [ownerId]
    ),
    queryRows(
      `SELECT o.id, o.number, o.status, o.notes, o.total, o.order_date::text AS order_date, o.expected_date::text AS expected_date,
              o.sent_via, o.sent_at, o.supplier_id, s.name AS supplier,
              (SELECT COUNT(*) FROM purchase_order_lines l WHERE l.order_id = o.id)::int AS lines,
              (SELECT b.number FROM purchase_bills b WHERE b.order_id = o.id AND b.status = 'posted' LIMIT 1) AS bill_number
         FROM purchase_orders o
         LEFT JOIN suppliers s ON s.id = o.supplier_id
        WHERE o.owner_id = $1 ORDER BY o.created_at DESC LIMIT 50`,
      [ownerId]
    ),
    queryRows(
      `SELECT id, number, total, notes, created_at FROM sales_returns WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [ownerId]
    ),
    queryRows(`SELECT id, name FROM price_lists WHERE owner_id = $1 ORDER BY name`, [ownerId]),
    queryRows(
      `SELECT c.name AS item, b.batch_no, b.expiry_date::text AS expiry_date, b.qty, w.name AS warehouse
         FROM item_batches b
         JOIN catalog_items c ON c.id = b.item_id
         JOIN warehouses w ON w.id = b.warehouse_id
        WHERE b.owner_id = $1 AND b.qty > 0
        ORDER BY b.expiry_date NULLS LAST LIMIT 30`,
      [ownerId]
    ),
    queryRows(
      `SELECT r.price_list_id, c.name AS item, r.rate
         FROM price_list_rates r
         JOIN catalog_items c ON c.id = r.item_id
        WHERE c.owner_id = $1`,
      [ownerId]
    ),
    queryRows(
      `SELECT id, number, customer_name, total_amount, amount_received, status
         FROM invoices
        WHERE owner_id = $1 AND status NOT IN ('draft', 'cancelled')
        ORDER BY issue_date DESC, created_at DESC
        LIMIT 40`,
      [ownerId]
    ),
    grossProfit(ownerId),
    listMoneyAccounts(ownerId),
  ]);
  const stock = await queryRows(
    `SELECT w.name AS warehouse, c.name AS item, ws.qty, c.unit
       FROM warehouse_stock ws
       JOIN warehouses w ON w.id = ws.warehouse_id
       JOIN catalog_items c ON c.id = ws.item_id
      WHERE ws.owner_id = $1 AND c.is_active AND ws.qty <> 0
      ORDER BY c.name, w.name`,
    [ownerId]
  );
  const suggestions = await reorderSuggestions(ownerId);
  return { warehouses, suppliers, bills, moves, orders, returns, lists, batches, rates, openInvoices, stock, profit, suggestions, accounts };
}
