import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import {
  addWarehouse,
  adjustStock,
  cancelPurchaseBill,
  checkVendorGstin,
  createOrdersFromSuggestions,
  deleteDraftBill,
  inventoryHome,
  paySupplier,
  saveMoneyAccount,
  postSalesReturn,
  purchaseBillDetail,
  purchaseOrderDetail,
  savePrice,
  savePurchaseBill,
  savePurchaseOrder,
  saveSupplier,
  setOrderStatus,
  transferStock,
} from "@/lib/inventory";
import { queryRows } from "@/lib/db";
import { SECURITY_HEADERS, sanitizeText } from "@/lib/security";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: SECURITY_HEADERS });
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "products");
    const bill = req.nextUrl.searchParams.get("bill");
    if (bill) return json({ ok: true, bill: await purchaseBillDetail(session.ownerId, bill) });
    if (req.nextUrl.searchParams.get("vendors")) {
      const vendors = await queryRows(
        `SELECT id, name, gstin, phone FROM suppliers WHERE owner_id = $1 AND is_active ORDER BY name`,
        [session.ownerId]
      );
      return json({ ok: true, vendors });
    }
    const order = req.nextUrl.searchParams.get("order");
    if (order) return json({ ok: true, order: await purchaseOrderDetail(session.ownerId, order) });
    const data = await inventoryHome(session.ownerId);
    return json({ ok: true, ...data });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    if (e instanceof Error && /not found/i.test(e.message)) return json({ ok: false, error: e.message }, 404);
    console.error(e);
    return json({ ok: false, error: "Could not load inventory" }, 500);
  }
}

function orderLines(raw: unknown) {
  return (Array.isArray(raw) ? raw : []).map((l: Record<string, unknown>) => ({
    itemId: String(l.itemId || ""),
    qty: Number(l.qty),
    rate: l.rate === "" || l.rate == null ? undefined : Number(l.rate),
    gst: l.gst === "" || l.gst == null ? undefined : Number(l.gst),
  }));
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "products");
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "supplier") {
      const id = await saveSupplier(session.ownerId, {
        id: body.id ? String(body.id) : undefined,
        name: sanitizeText(String(body.name || ""), 120),
        contactPerson: sanitizeText(String(body.contactPerson || ""), 80),
        phone: sanitizeText(String(body.phone || ""), 20),
        email: sanitizeText(String(body.email || ""), 120),
        gstin: sanitizeText(String(body.gstin || ""), 15),
        state: sanitizeText(String(body.state || ""), 60),
        address: sanitizeText(String(body.address || ""), 300),
        paymentDays: Number(body.paymentDays || 0),
      });
      return json({ ok: true, id });
    }
    if (action === "check-gstin") {
      return json({ ok: true, check: await checkVendorGstin(session.ownerId, sanitizeText(String(body.gstin || ""), 15)) });
    }
    if (action === "delete-bill") {
      await deleteDraftBill(session.ownerId, String(body.id || ""));
      return json({ ok: true });
    }
    if (action === "order") {
      const result = await savePurchaseOrder(session.ownerId, {
        id: body.id ? String(body.id) : undefined,
        supplierId: String(body.supplierId || ""),
        orderDate: body.orderDate ? String(body.orderDate) : undefined,
        expectedDate: body.expectedDate ? String(body.expectedDate) : undefined,
        warehouseId: body.warehouseId ? String(body.warehouseId) : undefined,
        notes: sanitizeText(String(body.notes || ""), 300),
        lines: orderLines(body.lines),
      });
      return json({ ok: true, ...result });
    }
    if (action === "order-status") {
      const step = String(body.step || "");
      if (!["sent", "cancel", "delete", "reopen"].includes(step)) return json({ ok: false, error: "Unknown step" }, 400);
      const result = await setOrderStatus(session.ownerId, String(body.id || ""), step as "sent", String(body.via || ""));
      return json({ ok: true, ...result });
    }
    if (action === "orders-from-reorder") {
      const picks = (Array.isArray(body.picks) ? body.picks : []).map((p: Record<string, unknown>) => ({
        itemId: String(p.itemId || ""),
        qty: Number(p.qty),
        supplierId: String(p.supplierId || ""),
        rate: p.rate === "" || p.rate == null ? undefined : Number(p.rate),
      }));
      const orders = await createOrdersFromSuggestions(session.ownerId, picks);
      return json({ ok: true, orders });
    }
    if (action === "pay") {
      const balance = await paySupplier(
        session.ownerId,
        session.userId,
        String(body.supplierId || ""),
        Number(body.amount),
        body.moneyAccountId ? String(body.moneyAccountId) : undefined
      );
      return json({ ok: true, balance });
    }
    if (action === "money-account") {
      const id = await saveMoneyAccount(session.ownerId, {
        name: sanitizeText(String(body.name || ""), 80),
        kind: body.kind === "bank" ? "bank" : "cash",
        bankName: sanitizeText(String(body.bankName || ""), 80),
        accountNo: sanitizeText(String(body.accountNo || ""), 30),
        ifsc: sanitizeText(String(body.ifsc || ""), 11),
      });
      return json({ ok: true, id });
    }
    if (action === "warehouse") {
      const id = await addWarehouse(session.ownerId, sanitizeText(String(body.name || ""), 80));
      return json({ ok: true, id });
    }
    if (action === "purchase") {
      const lines = Array.isArray(body.lines) ? body.lines : [];
      const bill = await savePurchaseBill(session.ownerId, session.userId, {
        id: body.id ? String(body.id) : undefined,
        supplierId: String(body.supplierId || ""),
        warehouseId: body.warehouseId ? String(body.warehouseId) : undefined,
        billDate: body.billDate ? String(body.billDate) : undefined,
        dueDate: body.dueDate ? String(body.dueDate) : undefined,
        vendorBillNo: sanitizeText(String(body.vendorBillNo || ""), 40),
        orderId: body.orderId ? String(body.orderId) : undefined,
        source: body.source === "scan" ? "scan" : undefined,
        notes: sanitizeText(String(body.notes || ""), 300),
        amountPaid: Number(body.amountPaid || 0),
        post: body.post !== false,
        lines: lines.map((l: Record<string, unknown>) => ({
          itemId: String(l.itemId || ""),
          qty: Number(l.qty),
          asPack: Boolean(l.asPack),
          rate: l.rate != null ? Number(l.rate) : undefined,
          gst: l.gst != null ? Number(l.gst) : undefined,
          batchNo: sanitizeText(String(l.batchNo || ""), 40),
          expiry: l.expiry ? String(l.expiry) : undefined,
          serials: sanitizeText(String(l.serials || ""), 500),
        })),
      });
      return json({ ok: true, bill });
    }
    if (action === "cancel-purchase") {
      await cancelPurchaseBill(session.ownerId, session.userId, String(body.id || ""));
      return json({ ok: true });
    }
    if (action === "adjust") {
      const result = await adjustStock(session.ownerId, session.userId, {
        itemId: String(body.itemId || ""),
        warehouseId: body.warehouseId ? String(body.warehouseId) : undefined,
        counted: Number(body.counted),
        reason: String(body.reason || "count"),
        note: sanitizeText(String(body.note || ""), 200),
      });
      return json({ ...result, ok: true });
    }
    if (action === "transfer") {
      await transferStock(session.ownerId, session.userId, {
        itemId: String(body.itemId || ""),
        fromId: String(body.fromId || ""),
        toId: String(body.toId || ""),
        qty: Number(body.qty),
      });
      return json({ ok: true });
    }
    if (action === "return") {
      const lines = Array.isArray(body.lines) ? body.lines : [];
      const result = await postSalesReturn(session.ownerId, session.userId, {
        invoiceId: body.invoiceId ? String(body.invoiceId) : undefined,
        notes: sanitizeText(String(body.notes || ""), 200),
        warehouseId: body.warehouseId ? String(body.warehouseId) : undefined,
        lines: lines.map((l: Record<string, unknown>) => ({
          description: sanitizeText(String(l.description || ""), 120),
          qty: Number(l.qty),
          rate: l.rate != null ? Number(l.rate) : undefined,
          batchNo: l.batchNo ? String(l.batchNo) : undefined,
          serial: l.serial ? String(l.serial) : undefined,
        })),
      });
      return json({ ok: true, ...result });
    }
    if (action === "price") {
      const id = await savePrice(
        session.ownerId,
        sanitizeText(String(body.listName || ""), 60),
        String(body.itemId || ""),
        Number(body.rate)
      );
      return json({ ok: true, id });
    }
    return json({ ok: false, error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    let msg = e instanceof Error ? e.message : "Could not save";
    if (/uq_suppliers_owner_name/i.test(msg)) {
      msg = "A vendor with this exact name is already in the list. Shree Traders and Shree Hari are different names. Open the existing vendor, or save this one only once.";
    }
    return json({ ok: false, error: msg }, 400);
  }
}
