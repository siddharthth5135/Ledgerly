import { getBusinessProfile } from "./business";
import { queryRows } from "./db";

export type JournalLine = { account: string; debit: number; credit: number };

export type BookDoc = {
  id: string;
  kind: string;
  number: string;
  party: string;
  date: string;
  amount: number;
  journal: JournalLine[];
};

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function line(account: string, debit: number, credit: number): JournalLine | null {
  const d = round2(debit);
  const c = round2(credit);
  if (d === 0 && c === 0) return null;
  return { account, debit: d, credit: c };
}

function lines(rows: Array<JournalLine | null>): JournalLine[] {
  return rows.filter((r): r is JournalLine => !!r);
}

function gstSplit(tax: number, supplierGstin: string | null, sellerState: string) {
  const other = (supplierGstin || "").replace(/\s/g, "").slice(0, 2);
  const home = (sellerState || "").replace(/\s/g, "").slice(0, 2);
  const interstate = other.length === 2 && home.length === 2 && other !== home;
  if (interstate) return { cgst: 0, sgst: 0, igst: round2(tax) };
  const paise = Math.round(round2(tax) * 100);
  const cgstPaise = Math.floor(paise / 2);
  return { cgst: cgstPaise / 100, sgst: (paise - cgstPaise) / 100, igst: 0 };
}

function outputTax(taxable: number, tax: number, igst: boolean): JournalLine[] {
  if (igst) return lines([line("Output IGST", tax, 0)]);
  const split = gstSplit(tax, null, "");
  return lines([line("Output CGST", split.cgst, 0), line("Output SGST", split.sgst, 0)]);
}

function periodStart(period: string) {
  if (period === "weekly") return "date_trunc('week', CURRENT_DATE)";
  if (period === "quarterly") return "date_trunc('quarter', CURRENT_DATE)";
  if (period === "yearly") return "date_trunc('year', CURRENT_DATE)";
  return "date_trunc('month', CURRENT_DATE)";
}

export async function accountBooks(ownerId: string, period: string) {
  const profile = await getBusinessProfile(ownerId);
  const sellerState = profile.stateCode || (profile.gstin || "").slice(0, 2);
  const start = periodStart(period);

  const invoices = await queryRows<{
    id: string;
    number: string;
    customer_name: string;
    issue_date: string;
    taxable_amount: string;
    cgst_amount: string;
    sgst_amount: string;
    igst_amount: string;
    total_amount: string;
    amount_received: string;
    cogs: string;
    applied_credit: string;
  }>(
    `SELECT i.id, i.number, i.customer_name, i.issue_date::text,
            i.taxable_amount, i.cgst_amount, i.sgst_amount, i.igst_amount, i.total_amount, i.amount_received,
            COALESCE((SELECT SUM(-m.qty_delta * COALESCE(m.unit_cost, 0))
                        FROM stock_moves m WHERE m.ref_id = i.id AND m.reason = 'sale'), 0) AS cogs,
            COALESCE((SELECT SUM(applied) FROM sales_returns r WHERE r.invoice_id = i.id), 0) AS applied_credit
       FROM invoices i
      WHERE i.owner_id = $1 AND i.status NOT IN ('draft', 'cancelled')
        AND i.issue_date >= ${start}
      ORDER BY i.issue_date, i.number`,
    [ownerId]
  );

  const returns = await queryRows<{
    id: string;
    number: string;
    total: string;
    credited: string;
    created_at: string;
    igst_amount: string | null;
    customer_name: string | null;
    cost: string;
  }>(
    `SELECT r.id, r.number, r.total, r.credited, r.created_at::date::text AS created_at,
            i.igst_amount, i.customer_name,
            COALESCE((SELECT SUM(m.qty_delta * COALESCE(m.unit_cost, 0))
                        FROM stock_moves m
                       WHERE m.ref_id = r.id AND m.reason = 'return'), 0) AS cost
       FROM sales_returns r
       LEFT JOIN invoices i ON i.id = r.invoice_id
      WHERE r.owner_id = $1 AND r.created_at >= ${start}
      ORDER BY r.created_at, r.number`,
    [ownerId]
  );

  const purchases = await queryRows<{
    id: string;
    number: string;
    bill_date: string;
    taxable: string;
    tax: string;
    total: string;
    amount_paid: string;
    supplier: string;
    gstin: string | null;
  }>(
    `SELECT b.id, b.number, b.bill_date::text, b.taxable, b.tax, b.total, b.amount_paid,
            s.name AS supplier, s.gstin
       FROM purchase_bills b
       JOIN suppliers s ON s.id = b.supplier_id
      WHERE b.owner_id = $1 AND b.status = 'posted' AND b.bill_date >= ${start}
      ORDER BY b.bill_date, b.number`,
    [ownerId]
  );

  const payments = await queryRows<{ id: string; amount: string; created_at: string; supplier: string; account: string }>(
    `SELECT p.id, p.amount, p.created_at::date::text AS created_at, s.name AS supplier,
            COALESCE(a.name, 'Cash') AS account
       FROM supplier_payments p
       JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN money_accounts a ON a.id = p.money_account_id
      WHERE p.owner_id = $1 AND p.created_at >= ${start}
      ORDER BY p.created_at`,
    [ownerId]
  );

  const adjustments = await queryRows<{
    id: string;
    reason: string;
    qty_delta: string;
    unit_cost: string;
    created_at: string;
    item: string;
    note: string | null;
  }>(
    `SELECT m.id, m.reason, m.qty_delta, COALESCE(m.unit_cost, 0) AS unit_cost,
            m.created_at::date::text AS created_at, c.name AS item, m.note
       FROM stock_moves m
       JOIN catalog_items c ON c.id = m.item_id
      WHERE m.owner_id = $1
        AND m.reason IN ('opening', 'damage', 'theft', 'count')
        AND m.created_at >= ${start}
      ORDER BY m.created_at`,
    [ownerId]
  );

  const challanCosts = await queryRows<{ invoice_id: string; cost: string }>(
    `SELECT c.invoice_id, SUM((l.qty - l.returned_qty) * l.unit_cost) AS cost
       FROM delivery_challans c
       JOIN delivery_challan_lines l ON l.challan_id = c.id
      WHERE c.owner_id = $1 AND c.invoice_id IS NOT NULL
      GROUP BY c.invoice_id`,
    [ownerId]
  );
  const costFromChallan = new Map(challanCosts.map((r) => [r.invoice_id, round2(Number(r.cost))]));

  const laterPays = await queryRows<{ invoice_id: string; paid: string }>(
    `SELECT invoice_id, SUM(amount) AS paid FROM customer_payments
      WHERE owner_id = $1 AND invoice_id IS NOT NULL GROUP BY invoice_id`,
    [ownerId]
  );
  const paidLater = new Map(laterPays.map((r) => [r.invoice_id, round2(Number(r.paid))]));

  const documents: BookDoc[] = [];

  for (const inv of invoices) {
    const taxable = Number(inv.taxable_amount);
    const cgst = Number(inv.cgst_amount);
    const sgst = Number(inv.sgst_amount);
    const igst = Number(inv.igst_amount);
    const total = Number(inv.total_amount);
    const shelf = round2(Number(inv.cogs));
    const sent = costFromChallan.get(inv.id) || 0;
    const cash = round2(Math.max(0, Number(inv.amount_received) - Number(inv.applied_credit) - (paidLater.get(inv.id) || 0)));
    const journal = lines([
      line("Accounts Receivable", total, 0),
      line("Sales", 0, taxable),
      igst > 0 ? line("Output IGST", 0, igst) : line("Output CGST", 0, cgst),
      igst > 0 ? null : line("Output SGST", 0, sgst),
      shelf > 0 ? line("Cost of Goods Sold", shelf, 0) : null,
      shelf > 0 ? line("Inventory", 0, shelf) : null,
      sent > 0 ? line("Cost of Goods Sold", sent, 0) : null,
      sent > 0 ? line("Goods with customer", 0, sent) : null,
      cash > 0 ? line("Cash", cash, 0) : null,
      cash > 0 ? line("Accounts Receivable", 0, cash) : null,
    ]);
    documents.push({
      id: inv.id,
      kind: "Sales bill",
      number: inv.number,
      party: inv.customer_name,
      date: inv.issue_date,
      amount: total,
      journal,
    });
  }

  for (const ret of returns) {
    const taxable = round2(Number(ret.total));
    const credit = round2(Number(ret.credited) || taxable);
    const tax = round2(Math.max(0, credit - taxable));
    const igst = Number(ret.igst_amount || 0) > 0;
    const cost = round2(Number(ret.cost));
    const journal = lines([
      line("Sales", taxable, 0),
      ...outputTax(taxable, tax, igst).map((t) => t),
      line("Accounts Receivable", 0, credit),
      cost > 0 ? line("Inventory", cost, 0) : null,
      cost > 0 ? line("Cost of Goods Sold", 0, cost) : null,
    ]);
    documents.push({
      id: ret.id,
      kind: "Credit note",
      number: ret.number,
      party: ret.customer_name || "Customer",
      date: ret.created_at,
      amount: credit,
      journal,
    });
  }

  for (const bill of purchases) {
    const taxable = round2(Number(bill.taxable));
    const tax = round2(Number(bill.tax));
    const total = round2(Number(bill.total));
    const paid = round2(Number(bill.amount_paid));
    const split = gstSplit(tax, bill.gstin, sellerState);
    documents.push({
      id: bill.id,
      kind: "Purchase bill",
      number: bill.number,
      party: bill.supplier,
      date: bill.bill_date,
      amount: total,
      journal: lines([
        line("Inventory", taxable, 0),
        line("Input CGST", split.cgst, 0),
        line("Input SGST", split.sgst, 0),
        line("Input IGST", split.igst, 0),
        line("Accounts Payable", 0, total),
        paid > 0 ? line("Accounts Payable", paid, 0) : null,
        paid > 0 ? line("Cash", 0, paid) : null,
      ]),
    });
  }

  for (const pay of payments) {
    const amount = round2(Number(pay.amount));
    documents.push({
      id: pay.id,
      kind: "Supplier payment",
      number: "Payment",
      party: pay.supplier,
      date: pay.created_at,
      amount,
      journal: lines([line("Accounts Payable", amount, 0), line(pay.account || "Cash", 0, amount)]),
    });
  }

  for (const move of adjustments) {
    const qty = Number(move.qty_delta);
    const cost = round2(Math.abs(qty) * Number(move.unit_cost));
    if (!(cost > 0)) continue;
    const up = qty > 0;
    const name = move.reason === "opening" ? "Opening stock" : move.reason === "damage" ? "Damage" : move.reason === "theft" ? "Theft" : "Stock count";
    const journal =
      move.reason === "opening"
        ? lines([line("Inventory", cost, 0), line("Opening Balance", 0, cost)])
        : up
          ? lines([line("Inventory", cost, 0), line("Inventory Adjustment", 0, cost)])
          : lines([line("Inventory Adjustment", cost, 0), line("Inventory", 0, cost)]);
    documents.push({
      id: move.id,
      kind: name,
      number: move.item,
      party: move.note || "",
      date: move.created_at,
      amount: cost,
      journal,
    });
  }

  const challans = await queryRows<{
    id: string;
    number: string;
    customer_name: string;
    created_at: string;
    cost: string;
  }>(
    `SELECT c.id, c.number, c.customer_name, c.created_at::date::text AS created_at,
            COALESCE(SUM((l.qty - l.returned_qty) * l.unit_cost), 0) AS cost
       FROM delivery_challans c
       JOIN delivery_challan_lines l ON l.challan_id = c.id
      WHERE c.owner_id = $1 AND c.status IN ('delivered', 'invoiced')
        AND c.created_at >= ${start}
      GROUP BY c.id, c.number, c.customer_name, c.created_at
      HAVING COALESCE(SUM((l.qty - l.returned_qty) * l.unit_cost), 0) > 0`,
    [ownerId]
  );
  for (const challan of challans) {
    const cost = round2(Number(challan.cost));
    documents.push({
      id: challan.id,
      kind: "Delivery challan",
      number: challan.number,
      party: challan.customer_name,
      date: challan.created_at,
      amount: cost,
      journal: lines([line("Goods with customer", cost, 0), line("Inventory", 0, cost)]),
    });
  }

  const receipts = await queryRows<{
    id: string;
    number: string;
    customer_name: string;
    paid_on: string;
    amount: string;
    account: string;
  }>(
    `SELECT p.id, p.number, p.customer_name, p.paid_on::text, p.amount, COALESCE(a.name, 'Cash') AS account
       FROM customer_payments p
       LEFT JOIN money_accounts a ON a.id = p.money_account_id
      WHERE p.owner_id = $1 AND p.paid_on >= ${start}
      ORDER BY p.paid_on, p.number`,
    [ownerId]
  );
  for (const pay of receipts) {
    const amount = round2(Number(pay.amount));
    documents.push({
      id: pay.id,
      kind: "Customer payment",
      number: pay.number,
      party: pay.customer_name,
      date: pay.paid_on,
      amount,
      journal: lines([line(pay.account, amount, 0), line("Accounts Receivable", 0, amount)]),
    });
  }

  const totals = new Map<string, { debit: number; credit: number }>();
  for (const doc of documents) {
    for (const row of doc.journal) {
      const cur = totals.get(row.account) || { debit: 0, credit: 0 };
      cur.debit = round2(cur.debit + row.debit);
      cur.credit = round2(cur.credit + row.credit);
      totals.set(row.account, cur);
    }
  }
  const accounts = [...totals.entries()]
    .map(([account, v]) => ({ account, debit: v.debit, credit: v.credit }))
    .sort((a, b) => a.account.localeCompare(b.account));

  const debit = round2(accounts.reduce((s, a) => s + a.debit, 0));
  const credit = round2(accounts.reduce((s, a) => s + a.credit, 0));

  return { documents, accounts, debit, credit, balanced: Math.abs(debit - credit) < 0.05 };
}
