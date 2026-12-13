import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import {
  addBankLine,
  addTask,
  eventsHome,
  invoiceProject,
  logTime,
  matchBankLine,
  paymentsHome,
  recordPayment,
  reportsHome,
  saveProject,
  timeHome,
} from "@/lib/operations";
import { SECURITY_HEADERS, sanitizeText } from "@/lib/security";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: SECURITY_HEADERS });
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    const view = req.nextUrl.searchParams.get("view") || "time";
    if (view === "payments") {
      requirePermission(session, "collections");
      return json({ ok: true, ...(await paymentsHome(session.ownerId)) });
    }
    if (view === "events") {
      requirePermission(session, "invoices");
      return json({ ok: true, ...(await eventsHome(session.ownerId)) });
    }
    if (view === "reports") {
      requirePermission(session, "invoices");
      return json({ ok: true, ...(await reportsHome(session.ownerId, req.nextUrl.searchParams.get("period") || "monthly")) });
    }
    requirePermission(session, "invoices");
    return json({ ok: true, ...(await timeHome(session.ownerId)) });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    return json({ ok: false, error: "Could not load" }, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    const body = await req.json();
    const action = String(body.action || "");
    const money = action === "payment" || action === "bank-line" || action === "match-bank";
    requirePermission(session, money ? "collections" : "invoices");
    if (action === "project") {
      const tasks = Array.isArray(body.tasks) ? body.tasks.map((t: unknown) => String(t)) : [];
      return json({ ok: true, ...(await saveProject(session.ownerId, session.name, {
        customerName: sanitizeText(String(body.customerName || ""), 120),
        name: sanitizeText(String(body.name || ""), 120),
        billing: String(body.billing || "hourly"),
        hourlyRate: Number(body.hourlyRate || 0),
        fixedAmount: Number(body.fixedAmount || 0),
        gstPercent: body.gstPercent == null ? 18 : Number(body.gstPercent),
        tasks,
      })) });
    }
    if (action === "task") {
      return json({ ok: true, ...(await addTask(session.ownerId, String(body.projectId || ""), sanitizeText(String(body.name || ""), 80), Number(body.hourlyRate || 0))) });
    }
    if (action === "time") {
      return json({ ok: true, ...(await logTime(session.ownerId, session.name, {
        projectId: String(body.projectId || ""),
        taskId: body.taskId ? String(body.taskId) : undefined,
        workDate: body.workDate ? String(body.workDate) : undefined,
        hours: Number(body.hours),
        note: sanitizeText(String(body.note || ""), 200),
        billable: body.billable !== false,
      })) });
    }
    if (action === "invoice-project") {
      return json({ ok: true, ...(await invoiceProject(session.ownerId, session.userId, session.name, String(body.projectId || ""))) });
    }
    if (action === "payment") {
      return json({ ok: true, ...(await recordPayment(session.ownerId, session.name, {
        invoiceId: String(body.invoiceId || ""),
        amount: Number(body.amount),
        moneyAccountId: String(body.moneyAccountId || ""),
        mode: String(body.mode || "upi"),
        reference: sanitizeText(String(body.reference || ""), 80),
        notes: sanitizeText(String(body.notes || ""), 200),
        paidOn: body.paidOn ? String(body.paidOn) : undefined,
      })) });
    }
    if (action === "bank-line") {
      return json({ ok: true, ...(await addBankLine(session.ownerId, session.name, {
        moneyAccountId: String(body.moneyAccountId || ""),
        amount: Number(body.amount),
        txnDate: body.txnDate ? String(body.txnDate) : undefined,
        narration: sanitizeText(String(body.narration || ""), 200),
        reference: sanitizeText(String(body.reference || ""), 80),
      })) });
    }
    if (action === "match-bank") {
      return json({ ok: true, ...(await matchBankLine(session.ownerId, session.name, String(body.lineId || ""), String(body.paymentId || ""))) });
    }
    return json({ ok: false, error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    const msg = e instanceof Error ? e.message : "Could not save";
    return json({ ok: false, error: msg }, 400);
  }
}
