/**
 * Zoho Books India document chain:
 * quote (no stock) → sales order (reserves quantity) → delivery challan (goods leave)
 * → invoice (the sale). A kit is assembled from its components before it can be sold.
 */
import type { PoolClient } from "pg";
import { getPool, query, queryRows } from "./db";
import { applyMove, savePurchaseBill } from "./inventory";
import { spCreateInvoice } from "./sp";

type Db = PoolClient;

async function withTx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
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

async function nextNumber(db: Db, ownerId: string, table: string, prefix: string) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${ownerId}:${table}`]);
  const r = await db.query(
    `SELECT COALESCE(MAX(CASE WHEN number ~ $2 THEN substring(number FROM $3::int)::INT END), 1000) AS n
       FROM ${table} WHERE owner_id = $1`,
    [ownerId, `^${prefix}-[0-9]+$`, prefix.length + 2]
  );
  return `${prefix}-${Number(r.rows[0].n) + 1}`;
}

type LineIn = { itemId: string; qty: number; rate?: number };

async function priceLines(db: Db, ownerId: string, lines: LineIn[]) {
  const out: { itemId: string; description: string; qty: number; rate: number; gst: number; amount: number; track: boolean }[] = [];
  for (const line of lines) {
    if (!(line.qty > 0)) throw new Error("Enter a quantity above zero.");
    const item = (
      await db.query(
        `SELECT id, name, default_rate, gst_percent, track_stock FROM catalog_items
          WHERE id = $1 AND owner_id = $2 AND is_active`,
        [line.itemId, ownerId]
      )
    ).rows[0] as { id: string; name: string; default_rate: string; gst_percent: string; track_stock: boolean } | undefined;
    if (!item) throw new Error("Choose an item from the shop.");
    const rate = line.rate != null && line.rate >= 0 ? line.rate : Number(item.default_rate);
    const gst = Number(item.gst_percent);
    out.push({
      itemId: item.id,
      description: item.name,
      qty: line.qty,
      rate,
      gst,
      amount: Math.round(line.qty * rate * 100) / 100,
      track: item.track_stock,
    });
  }
  if (!out.length) throw new Error("Add at least one item.");
  return out;
}

function taxTotal(lines: { amount: number; gst: number }[]) {
  return Math.round(lines.reduce((s, l) => s + l.amount * (1 + l.gst / 100), 0) * 100) / 100;
}

export async function reservedQty(ownerId: string, itemId: string) {
  const row = await query<{ q: string }>(
    `SELECT COALESCE(SUM(l.qty - l.invoiced_qty - l.delivered_qty), 0) AS q
       FROM sales_order_lines l
       JOIN sales_orders o ON o.id = l.order_id
      WHERE o.owner_id = $1 AND o.status = 'open' AND l.item_id = $2`,
    [ownerId, itemId]
  );
  return Math.max(0, Number(row.rows[0]?.q || 0));
}

export async function saveQuote(
  ownerId: string,
  input: { customerName: string; customerPhone?: string; notes?: string; expiryDate?: string; lines: LineIn[] }
) {
  const name = input.customerName.trim();
  if (!name) throw new Error("Enter the customer's name.");
  return withTx(async (db) => {
    const lines = await priceLines(db, ownerId, input.lines);
    const number = await nextNumber(db, ownerId, "sales_quotes", "QT");
    const row = (
      await db.query(
        `INSERT INTO sales_quotes (owner_id, number, customer_name, customer_phone, notes, expiry_date, total)
         VALUES ($1,$2,$3,$4,$5,$6::date,$7) RETURNING id, number`,
        [ownerId, number, name, input.customerPhone || null, input.notes || null, input.expiryDate || null, taxTotal(lines)]
      )
    ).rows[0] as { id: string; number: string };
    for (const l of lines) {
      await db.query(
        `INSERT INTO sales_quote_lines (quote_id, item_id, description, qty, rate, gst_percent, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [row.id, l.itemId, l.description, l.qty, l.rate, l.gst, l.amount]
      );
    }
    return row;
  });
}

export async function setQuoteStatus(ownerId: string, id: string, status: "sent" | "accepted" | "declined") {
  const row = (
    await query(
      `UPDATE sales_quotes SET status = $3
        WHERE id = $1 AND owner_id = $2 AND status IN ('draft', 'sent')
        RETURNING number, status`,
      [id, ownerId, status]
    )
  ).rows[0] as { number: string; status: string } | undefined;
  if (!row) throw new Error("That quote can no longer be changed. It was already accepted or turned into an order.");
  if (status === "accepted" && row.status !== "accepted") {
    /* status already set */
  }
  return row;
}

async function quoteLines(db: Db, ownerId: string, quoteId: string) {
  const head = (
    await db.query(`SELECT * FROM sales_quotes WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [quoteId, ownerId])
  ).rows[0] as { id: string; status: string; customer_name: string; customer_phone: string | null; number: string } | undefined;
  if (!head) throw new Error("Quote not found");
  if (head.status !== "accepted") throw new Error(`${head.number} has to be accepted before it becomes an order or a bill.`);
  const lines = (
    await db.query(`SELECT item_id, description, qty, rate, gst_percent FROM sales_quote_lines WHERE quote_id = $1`, [quoteId])
  ).rows as { item_id: string; description: string; qty: string; rate: string; gst_percent: string }[];
  return { head, lines };
}

export async function quoteToOrder(ownerId: string, quoteId: string) {
  return withTx(async (db) => {
    const { head, lines } = await quoteLines(db, ownerId, quoteId);
    const number = await nextNumber(db, ownerId, "sales_orders", "SO");
    const total = taxTotal(lines.map((l) => ({ amount: Number(l.qty) * Number(l.rate), gst: Number(l.gst_percent) })));
    const order = (
      await db.query(
        `INSERT INTO sales_orders (owner_id, quote_id, number, status, customer_name, customer_phone, total)
         VALUES ($1,$2,$3,'open',$4,$5,$6) RETURNING id, number`,
        [ownerId, head.id, number, head.customer_name, head.customer_phone, total]
      )
    ).rows[0] as { id: string; number: string };
    for (const l of lines) {
      await db.query(
        `INSERT INTO sales_order_lines (order_id, item_id, description, qty, rate, gst_percent, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [order.id, l.item_id, l.description, l.qty, l.rate, l.gst_percent, Math.round(Number(l.qty) * Number(l.rate) * 100) / 100]
      );
    }
    await db.query(`UPDATE sales_quotes SET status = 'ordered' WHERE id = $1`, [head.id]);
    return order;
  });
}

export async function saveOrder(
  ownerId: string,
  input: { customerName: string; customerPhone?: string; notes?: string; lines: LineIn[]; open?: boolean }
) {
  const name = input.customerName.trim();
  if (!name) throw new Error("Enter the customer's name.");
  return withTx(async (db) => {
    const lines = await priceLines(db, ownerId, input.lines);
    for (const l of lines) {
      if (!l.track) continue;
      const stock = Number((await db.query(`SELECT stock_qty FROM catalog_items WHERE id = $1`, [l.itemId])).rows[0].stock_qty);
      const held = Number(
        (
          await db.query(
            `SELECT COALESCE(SUM(ol.qty - ol.invoiced_qty - ol.delivered_qty), 0) AS q
               FROM sales_order_lines ol JOIN sales_orders o ON o.id = ol.order_id
              WHERE o.owner_id = $1 AND o.status = 'open' AND ol.item_id = $2`,
            [ownerId, l.itemId]
          )
        ).rows[0].q
      );
      if (input.open !== false && l.qty > stock - held + 1e-9) {
        throw new Error(`Only ${Math.max(0, stock - held)} of ${l.description} is free to promise. The rest is already on a sales order or not in stock.`);
      }
    }
    const number = await nextNumber(db, ownerId, "sales_orders", "SO");
    const status = input.open === false ? "draft" : "open";
    const row = (
      await db.query(
        `INSERT INTO sales_orders (owner_id, number, status, customer_name, customer_phone, notes, total)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, number`,
        [ownerId, number, status, name, input.customerPhone || null, input.notes || null, taxTotal(lines)]
      )
    ).rows[0] as { id: string; number: string };
    for (const l of lines) {
      await db.query(
        `INSERT INTO sales_order_lines (order_id, item_id, description, qty, rate, gst_percent, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [row.id, l.itemId, l.description, l.qty, l.rate, l.gst, l.amount]
      );
    }
    return row;
  });
}

export async function confirmOrder(ownerId: string, orderId: string) {
  const row = (
    await query(
      `UPDATE sales_orders SET status = 'open' WHERE id = $1 AND owner_id = $2 AND status = 'draft' RETURNING number`,
      [orderId, ownerId]
    )
  ).rows[0] as { number: string } | undefined;
  if (!row) throw new Error("Only a draft sales order can be confirmed.");
  return row;
}

async function orderBundle(db: Db, ownerId: string, orderId: string) {
  const head = (
    await db.query(`SELECT * FROM sales_orders WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [orderId, ownerId])
  ).rows[0] as { id: string; number: string; status: string; customer_name: string; customer_phone: string | null } | undefined;
  if (!head) throw new Error("Sales order not found");
  if (head.status !== "open") throw new Error(`${head.number} is not an open sales order.`);
  const lines = (
    await db.query(
      `SELECT id, item_id, description, qty, rate, gst_percent, invoiced_qty, delivered_qty
         FROM sales_order_lines WHERE order_id = $1`,
      [orderId]
    )
  ).rows as {
    id: string;
    item_id: string;
    description: string;
    qty: string;
    rate: string;
    gst_percent: string;
    invoiced_qty: string;
    delivered_qty: string;
  }[];
  return { head, lines };
}

const CHALLAN_PURPOSES = ["job work", "approval", "exhibition", "line sales", "other"];

function challanPurpose(purpose: string) {
  return CHALLAN_PURPOSES.includes(purpose) ? purpose : "approval";
}

export async function orderToChallan(
  ownerId: string,
  userId: string,
  orderId: string,
  purpose: string,
  opts?: { deliver?: boolean; quantities?: { lineId: string; qty: number }[] }
) {
  const why = challanPurpose(purpose);
  const built = await withTx(async (db) => {
    const { head, lines } = await orderBundle(db, ownerId, orderId);
    const open = lines
      .map((l) => ({ ...l, left: Number(l.qty) - Number(l.delivered_qty) - Number(l.invoiced_qty) }))
      .filter((l) => l.left > 1e-9);
    if (!open.length) throw new Error("Nothing on this order is left to deliver.");
    const specified = opts?.quantities;
    const asked = (specified || []).filter((q) => q.qty > 0);
    if (specified?.length && !asked.length) throw new Error("Enter a quantity to send.");
    const chosen = specified?.length
      ? asked.map((q) => {
          const line = open.find((l) => l.id === q.lineId);
          if (!line) throw new Error("That line is not on this sales order.");
          if (q.qty > line.left + 1e-9) throw new Error(`Only ${line.left} of ${line.description} is still on this order.`);
          return { ...line, left: q.qty };
        })
      : open;
    const number = await nextNumber(db, ownerId, "delivery_challans", "DC");
    const challan = (
      await db.query(
        `INSERT INTO delivery_challans (owner_id, order_id, number, status, purpose, customer_name, customer_phone)
         VALUES ($1,$2,$3,'draft',$4,$5,$6) RETURNING id, number`,
        [ownerId, head.id, number, why, head.customer_name, head.customer_phone]
      )
    ).rows[0] as { id: string; number: string };
    for (const l of chosen) {
      await db.query(
        `INSERT INTO delivery_challan_lines (challan_id, item_id, description, qty, rate, gst_percent)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [challan.id, l.item_id, l.description, l.left, l.rate, l.gst_percent]
      );
    }
    return challan;
  });
  if (opts?.deliver === false) return { id: built.id, number: built.number, status: "draft" };
  return deliverChallan(ownerId, userId, built.id);
}

export async function saveChallan(
  ownerId: string,
  input: { customerName: string; customerPhone?: string; notes?: string; purpose?: string; lines: LineIn[] }
) {
  const name = input.customerName.trim();
  if (!name) throw new Error("Enter the customer's name.");
  return withTx(async (db) => {
    const lines = await priceLines(db, ownerId, input.lines);
    const number = await nextNumber(db, ownerId, "delivery_challans", "DC");
    const row = (
      await db.query(
        `INSERT INTO delivery_challans (owner_id, number, status, purpose, customer_name, customer_phone, notes)
         VALUES ($1,$2,'draft',$3,$4,$5,$6) RETURNING id, number`,
        [ownerId, number, challanPurpose(input.purpose || "approval"), name, input.customerPhone || null, input.notes || null]
      )
    ).rows[0] as { id: string; number: string };
    for (const l of lines) {
      await db.query(
        `INSERT INTO delivery_challan_lines (challan_id, item_id, description, qty, rate, gst_percent)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [row.id, l.itemId, l.description, l.qty, l.rate, l.gst]
      );
    }
    return { ...row, status: "draft" };
  });
}

export async function deliverChallan(ownerId: string, userId: string, challanId: string) {
  return withTx(async (db) => {
    const head = (
      await db.query(`SELECT * FROM delivery_challans WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [challanId, ownerId])
    ).rows[0] as { id: string; number: string; status: string; order_id: string | null } | undefined;
    if (!head) throw new Error("Delivery challan not found");
    if (head.status !== "draft") throw new Error(`${head.number} is already ${head.status}.`);
    const lines = (
      await db.query(`SELECT id, item_id, description, qty FROM delivery_challan_lines WHERE challan_id = $1`, [challanId])
    ).rows as { id: string; item_id: string; description: string; qty: string }[];
    for (const l of lines) {
      const moved = await applyMove(db, ownerId, userId, {
        itemId: l.item_id,
        qtyDelta: -Number(l.qty),
        reason: "challan",
        note: head.number,
        refType: "delivery_challan",
        refId: head.id,
      });
      await db.query(`UPDATE delivery_challan_lines SET unit_cost = $2 WHERE id = $1`, [l.id, moved.unitCost]);
      if (head.order_id) {
        await db.query(
          `UPDATE sales_order_lines SET delivered_qty = delivered_qty + $3 WHERE order_id = $1 AND item_id = $2`,
          [head.order_id, l.item_id, l.qty]
        );
      }
    }
    await db.query(`UPDATE delivery_challans SET status = 'delivered' WHERE id = $1`, [head.id]);
    return { id: head.id, number: head.number };
  });
}

export async function returnChallan(
  ownerId: string,
  userId: string,
  challanId: string,
  picks?: { lineId: string; qty: number }[]
) {
  return withTx(async (db) => {
    const head = (
      await db.query(`SELECT * FROM delivery_challans WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [challanId, ownerId])
    ).rows[0] as { id: string; number: string; status: string; order_id: string | null; invoice_id: string | null } | undefined;
    if (!head) throw new Error("Delivery challan not found");
    if (head.invoice_id || head.status === "invoiced") throw new Error(`${head.number} is already billed. Use a sales return for those goods.`);
    if (head.status !== "delivered") throw new Error("Only goods that have left can come back.");
    const lines = (
      await db.query(
        `SELECT id, item_id, description, qty, unit_cost, returned_qty FROM delivery_challan_lines WHERE challan_id = $1`,
        [challanId]
      )
    ).rows as { id: string; item_id: string; description: string; qty: string; unit_cost: string; returned_qty: string }[];
    const asked = (picks || []).filter((p) => p.qty > 0);
    if (picks && !asked.length) throw new Error("Enter how much came back.");
    const plan = asked.length
      ? asked.map((p) => {
          const line = lines.find((l) => l.id === p.lineId);
          if (!line) throw new Error("That line is not on this challan.");
          const left = Number(line.qty) - Number(line.returned_qty);
          if (p.qty > left + 1e-9) throw new Error(`Only ${left} of ${line.description} is still out.`);
          return { line, qty: p.qty };
        })
      : lines
          .map((line) => ({ line, qty: Number(line.qty) - Number(line.returned_qty) }))
          .filter((p) => p.qty > 1e-9);
    if (!plan.length) throw new Error("Nothing on this challan is still out.");
    for (const { line, qty } of plan) {
      await applyMove(db, ownerId, userId, {
        itemId: line.item_id,
        qtyDelta: qty,
        reason: "challan_return",
        note: `Back from ${head.number}`,
        unitCost: Number(line.unit_cost),
        refType: "delivery_challan",
        refId: head.id,
      });
      await db.query(`UPDATE delivery_challan_lines SET returned_qty = returned_qty + $2 WHERE id = $1`, [line.id, qty]);
      if (head.order_id) {
        await db.query(
          `UPDATE sales_order_lines SET delivered_qty = GREATEST(0, delivered_qty - $3) WHERE order_id = $1 AND item_id = $2`,
          [head.order_id, line.item_id, qty]
        );
      }
    }
    const stillOut = lines.some((l) => {
      const back = plan.find((p) => p.line.id === l.id)?.qty || 0;
      return Number(l.qty) - Number(l.returned_qty) - back > 1e-9;
    });
    const status = stillOut ? "delivered" : "returned";
    await db.query(`UPDATE delivery_challans SET status = $2 WHERE id = $1`, [head.id, status]);
    return { id: head.id, number: head.number, status };
  });
}

export async function challanToInvoice(ownerId: string, userId: string, challanId: string) {
  const head = (
    await query(`SELECT * FROM delivery_challans WHERE id = $1 AND owner_id = $2`, [challanId, ownerId])
  ).rows[0] as { id: string; number: string; status: string; customer_name: string; customer_phone: string | null; order_id: string | null; invoice_id: string | null } | undefined;
  if (!head) throw new Error("Delivery challan not found");
  if (head.invoice_id) throw new Error(`${head.number} is already on a bill.`);
  if (head.status !== "delivered") throw new Error("Mark the challan delivered, and bill only what the customer kept.");
  const lines = await queryRows<{ item_id: string; description: string; qty: string; rate: string; gst_percent: string; returned_qty: string; hsn: string | null }>(
    `SELECT l.item_id, l.description, l.qty, l.rate, l.gst_percent, l.returned_qty, c.hsn
       FROM delivery_challan_lines l
       LEFT JOIN catalog_items c ON c.id = l.item_id
      WHERE l.challan_id = $1`,
    [challanId]
  );
  const kept = lines
    .map((l) => ({ ...l, qty: Number(l.qty) - Number(l.returned_qty) }))
    .filter((l) => l.qty > 1e-9);
  if (!kept.length) throw new Error("Everything on this challan came back. There is nothing to bill.");
  const invoice = await spCreateInvoice({
    ownerId,
    createdBy: userId,
    customerName: head.customer_name,
    customerPhone: head.customer_phone || undefined,
    status: "sent",
    source: "quick_bill",
    notes: `From delivery challan ${head.number}. Stock already left with the goods.`,
    lines: kept.map((l) => ({
      description: l.description,
      hsn: l.hsn || "",
      qty: l.qty,
      rate: Number(l.rate),
      gst_percent: Number(l.gst_percent),
    })),
  });
  const invoiceId = (invoice as { id?: string } | null)?.id;
  if (!invoiceId) throw new Error("The bill could not be created.");
  await query(`UPDATE delivery_challans SET status = 'invoiced', invoice_id = $2 WHERE id = $1`, [challanId, invoiceId]);
  if (head.order_id) {
    for (const l of kept) {
      await query(
        `UPDATE sales_order_lines SET invoiced_qty = invoiced_qty + $3 WHERE order_id = $1 AND item_id = $2`,
        [head.order_id, l.item_id, l.qty]
      );
    }
    await query(
      `UPDATE sales_orders SET status = 'invoiced'
        WHERE id = $1 AND NOT EXISTS (
          SELECT 1 FROM sales_order_lines WHERE order_id = $1 AND invoiced_qty + 1e-9 < qty
        )`,
      [head.order_id]
    );
  }
  return { invoiceId, number: (invoice as { number?: string }).number || "" };
}

export async function orderToInvoice(ownerId: string, userId: string, orderId: string) {
  const head = (
    await query(`SELECT * FROM sales_orders WHERE id = $1 AND owner_id = $2`, [orderId, ownerId])
  ).rows[0] as { id: string; number: string; status: string; customer_name: string; customer_phone: string | null } | undefined;
  if (!head || head.status !== "open") throw new Error("Only an open sales order can become a bill.");
  const lines = await queryRows<{ item_id: string; description: string; qty: string; rate: string; gst_percent: string; invoiced_qty: string; delivered_qty: string; hsn: string | null }>(
    `SELECT l.item_id, l.description, l.qty, l.rate, l.gst_percent, l.invoiced_qty, l.delivered_qty, c.hsn
       FROM sales_order_lines l LEFT JOIN catalog_items c ON c.id = l.item_id
      WHERE l.order_id = $1`,
    [orderId]
  );
  const left = lines
    .map((l) => ({ ...l, qty: Number(l.qty) - Number(l.invoiced_qty) - Number(l.delivered_qty) }))
    .filter((l) => l.qty > 1e-9);
  if (!left.length) throw new Error("This order is already delivered or billed.");
  const { deductSoldLines } = await import("./shop");
  const invoice = await spCreateInvoice({
    ownerId,
    createdBy: userId,
    customerName: head.customer_name,
    customerPhone: head.customer_phone || undefined,
    status: "sent",
    source: "quick_bill",
    notes: `From sales order ${head.number}`,
    lines: left.map((l) => ({
      description: l.description,
      hsn: l.hsn || "",
      qty: l.qty,
      rate: Number(l.rate),
      gst_percent: Number(l.gst_percent),
    })),
  });
  const invoiceId = String((invoice as { id?: string }).id || "");
  try {
    await deductSoldLines(
      ownerId,
      userId,
      left.map((l) => ({ description: l.description, qty: l.qty })),
      invoiceId
    );
  } catch (e) {
    await query(`DELETE FROM invoices WHERE id = $1 AND owner_id = $2`, [invoiceId, ownerId]);
    throw e;
  }
  for (const l of left) {
    await query(`UPDATE sales_order_lines SET invoiced_qty = invoiced_qty + $3 WHERE order_id = $1 AND item_id = $2`, [
      orderId,
      l.item_id,
      l.qty,
    ]);
  }
  await query(`UPDATE sales_orders SET status = 'invoiced' WHERE id = $1`, [orderId]);
  return { invoiceId, number: (invoice as { number?: string }).number || "" };
}

export async function saveComponents(ownerId: string, parentId: string, parts: { itemId: string; qty: number }[]) {
  if (!parts.length) throw new Error("Add the items that go into this kit.");
  if (parts.some((p) => p.itemId === parentId)) throw new Error("An item cannot be made from itself.");
  return withTx(async (db) => {
    const parent = await db.query(`SELECT id FROM catalog_items WHERE id = $1 AND owner_id = $2 AND is_active`, [parentId, ownerId]);
    if (!parent.rows[0]) throw new Error("The finished item is not in the shop.");
    await db.query(`DELETE FROM item_components WHERE parent_id = $1`, [parentId]);
    for (const p of parts) {
      if (!(p.qty > 0)) throw new Error("Each part needs a quantity.");
      const part = await db.query(`SELECT id FROM catalog_items WHERE id = $1 AND owner_id = $2 AND is_active`, [p.itemId, ownerId]);
      if (!part.rows[0]) throw new Error("A part is not in the shop.");
      await db.query(`INSERT INTO item_components (parent_id, component_id, qty_per) VALUES ($1,$2,$3)`, [parentId, p.itemId, p.qty]);
    }
    return { ok: true };
  });
}

export async function assemble(ownerId: string, userId: string, parentId: string, qty: number) {
  if (!(qty > 0)) throw new Error("Enter how many to make.");
  const parts = await queryRows<{ component_id: string; qty_per: string; name: string }>(
    `SELECT k.component_id, k.qty_per, c.name
       FROM item_components k JOIN catalog_items c ON c.id = k.component_id
      WHERE k.parent_id = $1`,
    [parentId]
  );
  if (!parts.length) throw new Error("Set the parts of this item before making it.");
  const parent = (
    await query(`SELECT name FROM catalog_items WHERE id = $1 AND owner_id = $2 AND is_active`, [parentId, ownerId])
  ).rows[0] as { name: string } | undefined;
  if (!parent) throw new Error("The finished item is not in the shop.");
  return withTx(async (db) => {
    const moves: { unitCost: number }[] = [];
    for (const p of parts) {
      moves.push(
        await applyMove(db, ownerId, userId, {
          itemId: p.component_id,
          qtyDelta: -qty * Number(p.qty_per),
          reason: "assemble_out",
          note: `Used to make ${parent.name}`,
          refType: "assembly",
          refId: parentId,
        })
      );
    }
    const value = parts.reduce((s, p, i) => s + qty * Number(p.qty_per) * (moves[i]?.unitCost || 0), 0);
    const unit = Math.round((value / qty) * 10000) / 10000;
    await applyMove(db, ownerId, userId, {
      itemId: parentId,
      qtyDelta: qty,
      reason: "assemble_in",
      note: `Made from ${parts.map((p) => p.name).join(", ")}`,
      unitCost: unit,
      refType: "assembly",
      refId: parentId,
    });
    return { qty, unitCost: unit };
  });
}

function addCadence(d: string, cadence: string) {
  const n = new Date(`${d}T00:00:00Z`);
  if (cadence === "weekly") n.setUTCDate(n.getUTCDate() + 7);
  else if (cadence === "quarterly") n.setUTCMonth(n.getUTCMonth() + 3);
  else n.setUTCMonth(n.getUTCMonth() + 1);
  return n.toISOString().slice(0, 10);
}

export async function saveRecurringPurchase(
  ownerId: string,
  input: { supplierId: string; title: string; cadence?: string; nextRunDate: string; lines: LineIn[] }
) {
  const cadence = ["weekly", "monthly", "quarterly"].includes(input.cadence || "") ? input.cadence : "monthly";
  if (!input.lines.length) throw new Error("Add the lines that repeat.");
  const row = await query<{ id: string }>(
    `INSERT INTO recurring_purchases (owner_id, supplier_id, title, cadence, next_run_date, lines_json)
     VALUES ($1,$2,$3,$4,$5::date,$6::jsonb) RETURNING id`,
    [ownerId, input.supplierId, input.title.trim() || "Repeat purchase", cadence, input.nextRunDate, JSON.stringify(input.lines)]
  );
  return row.rows[0];
}

export async function runDuePurchases(ownerId: string, userId: string) {
  const due = await queryRows<{ id: string; supplier_id: string; title: string; cadence: string; next_run_date: string; lines_json: LineIn[] }>(
    `SELECT id, supplier_id, title, cadence, next_run_date::text, lines_json
       FROM recurring_purchases
      WHERE owner_id = $1 AND is_active AND next_run_date <= CURRENT_DATE
      ORDER BY next_run_date LIMIT 20`,
    [ownerId]
  );
  const made: { id: string; number: string }[] = [];
  for (const row of due) {
    const lines = (Array.isArray(row.lines_json) ? row.lines_json : []).map((l) => ({
      itemId: String(l.itemId || ""),
      qty: Number(l.qty),
      rate: l.rate,
    }));
    const bill = await savePurchaseBill(ownerId, userId, {
      supplierId: row.supplier_id,
      notes: row.title,
      post: false,
      lines,
    });
    await query(`UPDATE recurring_purchases SET next_run_date = $2::date, last_bill_id = $3 WHERE id = $1`, [
      row.id,
      addCadence(row.next_run_date, row.cadence),
      (bill as { id?: string }).id || null,
    ]);
    made.push({ id: String((bill as { id?: string }).id || ""), number: String((bill as { number?: string }).number || "") });
  }
  return made;
}

export async function documentDetail(ownerId: string, kind: string, id: string) {
  if (kind === "quote") {
    const head = (
      await query(
        `SELECT id, number, status, customer_name, customer_phone, notes, total, expiry_date::text AS expiry_date, created_at::date::text AS created_at
           FROM sales_quotes WHERE id = $1 AND owner_id = $2`,
        [id, ownerId]
      )
    ).rows[0];
    if (!head) throw new Error("Quote not found");
    const lines = await queryRows(
      `SELECT l.id, l.item_id, l.description, l.qty, l.rate, l.gst_percent, l.amount, c.unit
         FROM sales_quote_lines l LEFT JOIN catalog_items c ON c.id = l.item_id WHERE l.quote_id = $1 ORDER BY l.description`,
      [id]
    );
    return { kind, head, lines };
  }
  if (kind === "order") {
    const head = (
      await query(
        `SELECT id, number, status, customer_name, customer_phone, notes, total, quote_id, created_at::date::text AS created_at
           FROM sales_orders WHERE id = $1 AND owner_id = $2`,
        [id, ownerId]
      )
    ).rows[0];
    if (!head) throw new Error("Sales order not found");
    const lines = await queryRows(
      `SELECT l.id, l.item_id, l.description, l.qty, l.rate, l.gst_percent, l.amount, l.invoiced_qty, l.delivered_qty, c.unit
         FROM sales_order_lines l LEFT JOIN catalog_items c ON c.id = l.item_id WHERE l.order_id = $1 ORDER BY l.description`,
      [id]
    );
    return { kind, head, lines };
  }
  if (kind === "challan") {
    const head = (
      await query(
        `SELECT c.id, c.number, c.status, c.purpose, c.customer_name, c.customer_phone, c.notes, c.order_id, c.invoice_id,
                c.created_at::date::text AS created_at, i.number AS invoice_number, o.number AS order_number
           FROM delivery_challans c
           LEFT JOIN invoices i ON i.id = c.invoice_id
           LEFT JOIN sales_orders o ON o.id = c.order_id
          WHERE c.id = $1 AND c.owner_id = $2`,
        [id, ownerId]
      )
    ).rows[0];
    if (!head) throw new Error("Delivery challan not found");
    const lines = await queryRows(
      `SELECT l.id, l.item_id, l.description, l.qty, l.rate, l.gst_percent, l.unit_cost, l.returned_qty, c.unit
         FROM delivery_challan_lines l LEFT JOIN catalog_items c ON c.id = l.item_id WHERE l.challan_id = $1 ORDER BY l.description`,
      [id]
    );
    return { kind, head, lines };
  }
  throw new Error("Unknown document");
}

export async function documentsHome(ownerId: string) {
  const [quotes, orders, challans, kits, repeats] = await Promise.all([
    queryRows(`SELECT id, number, status, customer_name, customer_phone, total, expiry_date::text AS expiry_date, created_at::date::text AS created_at FROM sales_quotes WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 50`, [ownerId]),
    queryRows(`SELECT id, number, status, customer_name, total, created_at::date::text AS created_at FROM sales_orders WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 50`, [ownerId]),
    queryRows(`SELECT id, number, status, purpose, customer_name, invoice_id, created_at::date::text AS created_at FROM delivery_challans WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 50`, [ownerId]),
    queryRows(
      `SELECT p.id, p.name, COUNT(k.component_id)::int AS parts
         FROM catalog_items p JOIN item_components k ON k.parent_id = p.id
        WHERE p.owner_id = $1 GROUP BY p.id, p.name ORDER BY p.name`,
      [ownerId]
    ),
    queryRows(
      `SELECT r.id, r.title, r.cadence, r.next_run_date::text, s.name AS supplier
         FROM recurring_purchases r JOIN suppliers s ON s.id = r.supplier_id
        WHERE r.owner_id = $1 AND r.is_active ORDER BY r.next_run_date`,
      [ownerId]
    ),
  ]);
  return { quotes, orders, challans, kits, repeats };
}
