/**
 * Time tracking, customer payments into a bank, statement lines that confirm the money arrived,
 * an activity list, and the shop reports. A live bank login is not used: the shop types or pastes
 * what the statement shows, then matches it to the payment already recorded.
 */
import type { PoolClient } from "pg";
import { getPool, query, queryRows } from "./db";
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

export async function logEvent(ownerId: string, actor: string, kind: string, summary: string, refType?: string, refId?: string) {
  await query(
    `INSERT INTO activity_events (owner_id, actor, kind, summary, ref_type, ref_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [ownerId, actor || null, kind, summary, refType || null, refId || null]
  );
}

export async function saveProject(
  ownerId: string,
  actor: string,
  input: { customerName: string; name: string; billing?: string; hourlyRate?: number; fixedAmount?: number; gstPercent?: number; tasks?: string[] }
) {
  const customer = input.customerName.trim();
  const name = input.name.trim();
  if (!customer || !name) throw new Error("Enter the customer and a project name.");
  const billing = input.billing === "fixed" ? "fixed" : "hourly";
  const row = await query<{ id: string }>(
    `INSERT INTO work_projects (owner_id, customer_name, name, billing, hourly_rate, fixed_amount, gst_percent)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ownerId, customer, name, billing, Math.max(0, input.hourlyRate || 0), Math.max(0, input.fixedAmount || 0), input.gstPercent ?? 18]
  );
  const id = row.rows[0].id;
  for (const task of input.tasks || []) {
    const label = task.trim();
    if (label) await query(`INSERT INTO work_tasks (project_id, name) VALUES ($1,$2)`, [id, label]);
  }
  await logEvent(ownerId, actor, "time", `Opened project ${name} for ${customer}`, "project", id);
  return { id };
}

export async function addTask(ownerId: string, projectId: string, name: string, hourlyRate?: number) {
  const label = name.trim();
  if (!label) throw new Error("Enter the task.");
  const project = await query(`SELECT id FROM work_projects WHERE id = $1 AND owner_id = $2`, [projectId, ownerId]);
  if (!project.rows[0]) throw new Error("Project not found");
  const row = await query<{ id: string }>(
    `INSERT INTO work_tasks (project_id, name, hourly_rate) VALUES ($1,$2,$3) RETURNING id`,
    [projectId, label, hourlyRate && hourlyRate > 0 ? hourlyRate : null]
  );
  return row.rows[0];
}

export async function logTime(
  ownerId: string,
  actor: string,
  input: { projectId: string; taskId?: string; workDate?: string; hours: number; note?: string; billable?: boolean }
) {
  if (!(input.hours > 0)) throw new Error("Enter the hours.");
  if (input.hours > 24) throw new Error("One entry cannot be more than 24 hours. Split the days.");
  const project = (
    await query(`SELECT id, name, status FROM work_projects WHERE id = $1 AND owner_id = $2`, [input.projectId, ownerId])
  ).rows[0] as { id: string; name: string; status: string } | undefined;
  if (!project) throw new Error("Project not found");
  if (project.status !== "open") throw new Error(`${project.name} is closed.`);
  const row = await query<{ id: string }>(
    `INSERT INTO time_entries (owner_id, project_id, task_id, work_date, hours, note, billable)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7) RETURNING id`,
    [
      ownerId,
      project.id,
      input.taskId || null,
      input.workDate || new Date().toISOString().slice(0, 10),
      Math.round(input.hours * 100) / 100,
      input.note || null,
      input.billable !== false,
    ]
  );
  await logEvent(ownerId, actor, "time", `Logged ${input.hours} h on ${project.name}`, "time", row.rows[0].id);
  return row.rows[0];
}

export async function invoiceProject(ownerId: string, userId: string, actor: string, projectId: string) {
  const project = (
    await query(
      `SELECT * FROM work_projects WHERE id = $1 AND owner_id = $2`,
      [projectId, ownerId]
    )
  ).rows[0] as {
    id: string;
    customer_name: string;
    name: string;
    billing: string;
    hourly_rate: string;
    fixed_amount: string;
    gst_percent: string;
    invoice_id: string | null;
    status: string;
  } | undefined;
  if (!project) throw new Error("Project not found");
  const gst = Number(project.gst_percent);
  let lines: { description: string; qty: number; rate: number; gst_percent: number }[] = [];
  let entryIds: string[] = [];
  if (project.billing === "fixed") {
    if (project.invoice_id) throw new Error(`${project.name} already has a bill for the fixed price.`);
    if (!(Number(project.fixed_amount) > 0)) throw new Error("Enter the fixed price on the project first.");
    lines = [{ description: project.name, qty: 1, rate: Number(project.fixed_amount), gst_percent: gst }];
  } else {
    const entries = await queryRows<{ id: string; hours: string; task: string | null; rate: string | null }>(
      `SELECT e.id, e.hours, t.name AS task, t.hourly_rate AS rate
         FROM time_entries e
         LEFT JOIN work_tasks t ON t.id = e.task_id
        WHERE e.project_id = $1 AND e.billable AND e.invoice_id IS NULL`,
      [projectId]
    );
    if (!entries.length) throw new Error("There is no unbilled time on this project.");
    const grouped = new Map<string, { hours: number; rate: number }>();
    for (const e of entries) {
      const rate = Number(e.rate || project.hourly_rate);
      if (!(rate > 0)) throw new Error("Set an hourly rate before billing.");
      const key = e.task || project.name;
      const cur = grouped.get(key) || { hours: 0, rate };
      cur.hours += Number(e.hours);
      grouped.set(key, cur);
      entryIds.push(e.id);
    }
    lines = [...grouped.entries()].map(([name, g]) => ({
      description: `${project.name} — ${name}`,
      qty: Math.round(g.hours * 100) / 100,
      rate: g.rate,
      gst_percent: gst,
    }));
  }
  const invoice = await spCreateInvoice({
    ownerId,
    createdBy: userId,
    customerName: project.customer_name,
    status: "sent",
    source: "quick_bill",
    notes: `Time on ${project.name}. This bill is for work, not shelf stock.`,
    lines,
  });
  const invoiceId = String((invoice as { id?: string }).id || "");
  const number = String((invoice as { number?: string }).number || "");
  if (!invoiceId) throw new Error("The bill could not be created.");
  if (project.billing === "fixed") {
    await query(`UPDATE work_projects SET invoice_id = $2 WHERE id = $1`, [project.id, invoiceId]);
  } else {
    await query(`UPDATE time_entries SET invoice_id = $2 WHERE id = ANY($1::uuid[])`, [entryIds, invoiceId]);
  }
  await logEvent(ownerId, actor, "time", `Billed ${project.name} as ${number}`, "invoice", invoiceId);
  return { invoiceId, number };
}

export async function recordPayment(
  ownerId: string,
  actor: string,
  input: { invoiceId: string; amount: number; moneyAccountId: string; mode?: string; reference?: string; notes?: string; paidOn?: string }
) {
  if (!(input.amount > 0)) throw new Error("Enter the amount that arrived.");
  const modes = ["cash", "upi", "bank", "cheque"];
  const mode = modes.includes(input.mode || "") ? input.mode! : "upi";
  return withTx(async (db) => {
    const inv = (
      await db.query(
        `SELECT id, number, customer_name, total_amount, amount_received, status FROM invoices WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [input.invoiceId, ownerId]
      )
    ).rows[0] as { id: string; number: string; customer_name: string; total_amount: string; amount_received: string; status: string } | undefined;
    if (!inv) throw new Error("Bill not found");
    if (inv.status === "draft" || inv.status === "cancelled") throw new Error(`${inv.number} cannot take a payment.`);
    const due = Math.round((Number(inv.total_amount) - Number(inv.amount_received)) * 100) / 100;
    if (input.amount > due + 0.009) throw new Error(`Only ${due} is still due on ${inv.number}.`);
    const account = (
      await db.query(`SELECT id, name FROM money_accounts WHERE id = $1 AND owner_id = $2 AND is_active`, [input.moneyAccountId, ownerId])
    ).rows[0] as { id: string; name: string } | undefined;
    if (!account) throw new Error("Choose the cash box or bank this money went into.");
    const number = await nextNumber(db, ownerId, "customer_payments", "PAY");
    const pay = (
      await db.query(
        `INSERT INTO customer_payments (owner_id, number, customer_name, invoice_id, money_account_id, amount, mode, reference, notes, paid_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date) RETURNING id, number`,
        [ownerId, number, inv.customer_name, inv.id, account.id, input.amount, mode, input.reference || null, input.notes || null, input.paidOn || new Date().toISOString().slice(0, 10)]
      )
    ).rows[0] as { id: string; number: string };
    await db.query(
      `UPDATE invoices
          SET amount_received = amount_received + $2,
              money_received = (amount_received + $2) >= total_amount - 0.009
        WHERE id = $1`,
      [inv.id, input.amount]
    );
    await db.query(
      `INSERT INTO activity_events (owner_id, actor, kind, summary, ref_type, ref_id) VALUES ($1,$2,'payment',$3,'payment',$4)`,
      [ownerId, actor, `${pay.number} · ${inv.customer_name} paid ${input.amount} into ${account.name} for ${inv.number}`, pay.id]
    );
    return { id: pay.id, number: pay.number, account: account.name };
  });
}

export async function addBankLine(
  ownerId: string,
  actor: string,
  input: { moneyAccountId: string; amount: number; txnDate?: string; narration?: string; reference?: string }
) {
  if (!(input.amount > 0)) throw new Error("Enter the amount on the statement.");
  const account = (
    await query(`SELECT id, name, kind FROM money_accounts WHERE id = $1 AND owner_id = $2 AND is_active`, [input.moneyAccountId, ownerId])
  ).rows[0] as { id: string; name: string; kind: string } | undefined;
  if (!account) throw new Error("Choose the bank account.");
  if (account.kind !== "bank") throw new Error(`${account.name} is cash. A statement line belongs to a bank account.`);
  const row = await query<{ id: string }>(
    `INSERT INTO bank_lines (owner_id, money_account_id, txn_date, amount, narration, reference)
     VALUES ($1,$2,$3::date,$4,$5,$6) RETURNING id`,
    [ownerId, account.id, input.txnDate || new Date().toISOString().slice(0, 10), input.amount, input.narration || null, input.reference || null]
  );
  await logEvent(ownerId, actor, "bank", `Statement line ${input.amount} on ${account.name}`, "bank", row.rows[0].id);
  return row.rows[0];
}

export async function matchBankLine(ownerId: string, actor: string, lineId: string, paymentId: string) {
  return withTx(async (db) => {
    const line = (
      await db.query(`SELECT * FROM bank_lines WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [lineId, ownerId])
    ).rows[0] as { id: string; amount: string; money_account_id: string } | undefined;
    if (!line) throw new Error("Statement line not found");
    const already = await db.query(`SELECT id FROM bank_matches WHERE bank_line_id = $1 LIMIT 1`, [line.id]);
    if (already.rows[0]) throw new Error("That statement line is already matched.");
    const pay = (
      await db.query(`SELECT id, number, amount, money_account_id FROM customer_payments WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [paymentId, ownerId])
    ).rows[0] as { id: string; number: string; amount: string; money_account_id: string } | undefined;
    if (!pay) throw new Error("Payment not found");
    const used = await db.query(`SELECT id FROM bank_matches WHERE payment_id = $1 LIMIT 1`, [pay.id]);
    if (used.rows[0]) throw new Error(`${pay.number} is already matched to a statement line.`);
    if (pay.money_account_id !== line.money_account_id) throw new Error("The payment and the statement line are in different accounts.");
    if (Math.abs(Number(pay.amount) - Number(line.amount)) > 0.5) throw new Error("The amounts do not match.");
    await db.query(
      `INSERT INTO bank_matches (owner_id, bank_line_id, payment_id, amount) VALUES ($1,$2,$3,$4)`,
      [ownerId, line.id, pay.id, Number(pay.amount)]
    );
    await db.query(
      `INSERT INTO activity_events (owner_id, actor, kind, summary, ref_type, ref_id) VALUES ($1,$2,'bank',$3,'payment',$4)`,
      [ownerId, actor, `${pay.number} is now confirmed on the bank statement`, pay.id]
    );
    return { matched: true };
  });
}

function periodSql(period: string) {
  const unit = period === "weekly" ? "week" : period === "quarterly" ? "quarter" : period === "yearly" ? "year" : "month";
  return `date_trunc('${unit}', CURRENT_DATE)`;
}

export async function timeHome(ownerId: string) {
  const [projects, tasks, entries] = await Promise.all([
    queryRows(
      `SELECT id, customer_name, name, billing, hourly_rate, fixed_amount, gst_percent, status, invoice_id
         FROM work_projects WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 40`,
      [ownerId]
    ),
    queryRows(
      `SELECT t.id, t.project_id, t.name, t.hourly_rate FROM work_tasks t
         JOIN work_projects p ON p.id = t.project_id WHERE p.owner_id = $1 ORDER BY t.name`,
      [ownerId]
    ),
    queryRows(
      `SELECT e.id, e.project_id, e.task_id, e.work_date::text, e.hours, e.note, e.billable, e.invoice_id,
              p.name AS project, t.name AS task
         FROM time_entries e
         JOIN work_projects p ON p.id = e.project_id
         LEFT JOIN work_tasks t ON t.id = e.task_id
        WHERE e.owner_id = $1 ORDER BY e.work_date DESC, e.created_at DESC LIMIT 40`,
      [ownerId]
    ),
  ]);
  return { projects, tasks, entries };
}

export async function paymentsHome(ownerId: string) {
  const [accounts, invoices, payments, lines] = await Promise.all([
    queryRows(`SELECT id, name, kind FROM money_accounts WHERE owner_id = $1 AND is_active ORDER BY kind, name`, [ownerId]),
    queryRows(
      `SELECT id, number, customer_name, total_amount, amount_received,
              (total_amount - amount_received) AS due
         FROM invoices
        WHERE owner_id = $1 AND status NOT IN ('draft','cancelled') AND total_amount - amount_received > 0.5
        ORDER BY issue_date DESC LIMIT 80`,
      [ownerId]
    ),
    queryRows(
      `SELECT p.id, p.number, p.customer_name, p.amount, p.mode, p.reference, p.paid_on::text, p.invoice_id,
              a.name AS account, i.number AS invoice_number,
              EXISTS (SELECT 1 FROM bank_matches m WHERE m.payment_id = p.id) AS in_bank
         FROM customer_payments p
         LEFT JOIN money_accounts a ON a.id = p.money_account_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
        WHERE p.owner_id = $1 ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 40`,
      [ownerId]
    ),
    queryRows(
      `SELECT b.id, b.amount, b.narration, b.reference, b.txn_date::text, b.money_account_id, a.name AS account,
              (SELECT m.payment_id FROM bank_matches m WHERE m.bank_line_id = b.id LIMIT 1) AS payment_id
         FROM bank_lines b JOIN money_accounts a ON a.id = b.money_account_id
        WHERE b.owner_id = $1 ORDER BY b.txn_date DESC LIMIT 40`,
      [ownerId]
    ),
  ]);
  return { accounts, invoices, payments, lines };
}

export async function eventsHome(ownerId: string) {
  const rows = await queryRows(
    `SELECT * FROM (
       SELECT at, actor, kind, summary FROM activity_events WHERE owner_id = $1
       UNION ALL
       SELECT created_at, NULL, 'invoice', 'Bill ' || number || ' for ' || customer_name FROM invoices WHERE owner_id = $1 AND status <> 'draft'
       UNION ALL
       SELECT created_at, NULL, 'purchase', 'Purchase ' || number FROM purchase_bills WHERE owner_id = $1 AND status <> 'draft'
       UNION ALL
       SELECT created_at, NULL, 'quote', 'Quote ' || number || ' for ' || customer_name FROM sales_quotes WHERE owner_id = $1
       UNION ALL
       SELECT created_at, NULL, 'challan', 'Delivery challan ' || number || ' · ' || status FROM delivery_challans WHERE owner_id = $1
     ) e
     ORDER BY at DESC LIMIT 80`,
    [ownerId]
  );
  return { events: rows };
}

export async function reportsHome(ownerId: string, period: string) {
  const start = periodSql(period);
  const [sales, dues, suppliers, gstOut, gstIn, banks, unbilled] = await Promise.all([
    queryRows<{ bills: string; taxable: string; tax: string; total: string }>(
      `SELECT COUNT(*)::int AS bills, COALESCE(SUM(taxable_amount),0) AS taxable,
              COALESCE(SUM(cgst_amount+sgst_amount+igst_amount),0) AS tax, COALESCE(SUM(total_amount),0) AS total
         FROM invoices WHERE owner_id = $1 AND status NOT IN ('draft','cancelled') AND issue_date >= ${start}`,
      [ownerId]
    ),
    queryRows(
      `SELECT number, customer_name, (total_amount - amount_received) AS due, due_date::text
         FROM invoices WHERE owner_id = $1 AND status NOT IN ('draft','cancelled') AND total_amount - amount_received > 0.5
         ORDER BY due DESC LIMIT 20`,
      [ownerId]
    ),
    queryRows(
      `SELECT name, balance FROM suppliers WHERE owner_id = $1 AND balance > 0.5 ORDER BY balance DESC LIMIT 20`,
      [ownerId]
    ),
    queryRows<{ tax: string }>(
      `SELECT COALESCE(SUM(cgst_amount+sgst_amount+igst_amount),0) AS tax FROM invoices
        WHERE owner_id = $1 AND status NOT IN ('draft','cancelled') AND issue_date >= ${start}`,
      [ownerId]
    ),
    queryRows<{ tax: string }>(
      `SELECT COALESCE(SUM(tax),0) AS tax FROM purchase_bills
        WHERE owner_id = $1 AND status NOT IN ('draft','cancelled') AND bill_date >= ${start}`,
      [ownerId]
    ),
    queryRows(
      `SELECT COALESCE(a.name,'Cash') AS account, COALESCE(SUM(p.amount),0) AS received,
              COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM bank_matches m WHERE m.payment_id = p.id))::int AS confirmed
         FROM customer_payments p LEFT JOIN money_accounts a ON a.id = p.money_account_id
        WHERE p.owner_id = $1 AND p.paid_on >= ${start}
        GROUP BY a.name ORDER BY received DESC`,
      [ownerId]
    ),
    queryRows<{ hours: string; amount: string }>(
      `SELECT COALESCE(SUM(e.hours),0) AS hours,
              COALESCE(SUM(e.hours * COALESCE(t.hourly_rate, p.hourly_rate, 0)),0) AS amount
         FROM time_entries e
         JOIN work_projects p ON p.id = e.project_id
         LEFT JOIN work_tasks t ON t.id = e.task_id
        WHERE e.owner_id = $1 AND e.billable AND e.invoice_id IS NULL AND p.billing = 'hourly'`,
      [ownerId]
    ),
  ]);
  return {
    sales: sales[0],
    dues,
    suppliers,
    outputGst: Number(gstOut[0]?.tax || 0),
    inputGst: Number(gstIn[0]?.tax || 0),
    banks,
    unbilled: unbilled[0],
  };
}
