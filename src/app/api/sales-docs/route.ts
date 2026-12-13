import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import {
  assemble,
  challanToInvoice,
  confirmOrder,
  deliverChallan,
  documentDetail,
  documentsHome,
  orderToChallan,
  orderToInvoice,
  quoteToOrder,
  returnChallan,
  runDuePurchases,
  saveChallan,
  saveComponents,
  saveOrder,
  saveQuote,
  saveRecurringPurchase,
  setQuoteStatus,
} from "@/lib/sales-docs";
import { SECURITY_HEADERS, sanitizeText } from "@/lib/security";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: SECURITY_HEADERS });
}

function lines(raw: unknown) {
  return (Array.isArray(raw) ? raw : []).map((l: Record<string, unknown>) => ({
    itemId: String(l.itemId || ""),
    qty: Number(l.qty),
    rate: l.rate == null || l.rate === "" ? undefined : Number(l.rate),
  }));
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "invoices");
    const kind = req.nextUrl.searchParams.get("kind") || "";
    const id = req.nextUrl.searchParams.get("id") || "";
    if (kind && id) return json({ ok: true, ...(await documentDetail(session.ownerId, kind, id)) });
    return json({ ok: true, ...(await documentsHome(session.ownerId)) });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    return json({ ok: false, error: "Could not load documents" }, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "invoices");
    const body = await req.json();
    const action = String(body.action || "");
    const id = String(body.id || "");
    if (action === "quote") {
      const row = await saveQuote(session.ownerId, {
        customerName: sanitizeText(String(body.customerName || ""), 120),
        customerPhone: sanitizeText(String(body.customerPhone || ""), 20),
        notes: sanitizeText(String(body.notes || ""), 300),
        expiryDate: body.expiryDate ? String(body.expiryDate) : undefined,
        lines: lines(body.lines),
      });
      return json({ ok: true, ...row });
    }
    if (action === "quote-status") {
      const status = String(body.status || "");
      if (status !== "sent" && status !== "accepted" && status !== "declined") return json({ ok: false, error: "Unknown status" }, 400);
      return json({ ok: true, ...(await setQuoteStatus(session.ownerId, id, status)) });
    }
    if (action === "quote-to-order") return json({ ok: true, ...(await quoteToOrder(session.ownerId, id)) });
    if (action === "order") {
      const row = await saveOrder(session.ownerId, {
        customerName: sanitizeText(String(body.customerName || ""), 120),
        customerPhone: sanitizeText(String(body.customerPhone || ""), 20),
        notes: sanitizeText(String(body.notes || ""), 300),
        lines: lines(body.lines),
        open: body.open !== false,
      });
      return json({ ok: true, ...row });
    }
    if (action === "confirm-order") return json({ ok: true, ...(await confirmOrder(session.ownerId, id)) });
    if (action === "order-to-challan") {
      const quantities = (Array.isArray(body.quantities) ? body.quantities : []).map((q: { lineId?: string; qty?: number }) => ({
        lineId: String(q.lineId || ""),
        qty: Number(q.qty),
      }));
      return json({
        ok: true,
        ...(await orderToChallan(session.ownerId, session.userId, id, sanitizeText(String(body.purpose || "approval"), 40), {
          deliver: body.deliver !== false,
          quantities,
        })),
      });
    }
    if (action === "challan") {
      const row = await saveChallan(session.ownerId, {
        customerName: sanitizeText(String(body.customerName || ""), 120),
        customerPhone: sanitizeText(String(body.customerPhone || ""), 20),
        notes: sanitizeText(String(body.notes || ""), 300),
        purpose: sanitizeText(String(body.purpose || "approval"), 40),
        lines: lines(body.lines),
      });
      return json({ ok: true, ...row });
    }
    if (action === "deliver-challan") return json({ ok: true, ...(await deliverChallan(session.ownerId, session.userId, id)) });
    if (action === "return-challan") {
      const picks = Array.isArray(body.lines)
        ? body.lines.map((l: { lineId?: string; qty?: number }) => ({ lineId: String(l.lineId || ""), qty: Number(l.qty) }))
        : undefined;
      return json({ ok: true, ...(await returnChallan(session.ownerId, session.userId, id, picks)) });
    }
    if (action === "challan-to-invoice") return json({ ok: true, ...(await challanToInvoice(session.ownerId, session.userId, id)) });
    if (action === "order-to-invoice") return json({ ok: true, ...(await orderToInvoice(session.ownerId, session.userId, id)) });
    if (action === "components") {
      await saveComponents(session.ownerId, String(body.parentId || ""), lines(body.lines).map((l) => ({ itemId: l.itemId, qty: l.qty })));
      return json({ ok: true });
    }
    if (action === "assemble") {
      return json({ ok: true, ...(await assemble(session.ownerId, session.userId, String(body.parentId || ""), Number(body.qty))) });
    }
    if (action === "recurring-purchase") {
      const row = await saveRecurringPurchase(session.ownerId, {
        supplierId: String(body.supplierId || ""),
        title: sanitizeText(String(body.title || ""), 80),
        cadence: String(body.cadence || "monthly"),
        nextRunDate: String(body.nextRunDate || new Date().toISOString().slice(0, 10)),
        lines: lines(body.lines),
      });
      return json({ ok: true, ...row });
    }
    if (action === "run-purchases") {
      const bills = await runDuePurchases(session.ownerId, session.userId);
      return json({ ok: true, bills });
    }
    return json({ ok: false, error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    const msg = e instanceof Error ? e.message : "Could not save";
    return json({ ok: false, error: msg }, 400);
  }
}
