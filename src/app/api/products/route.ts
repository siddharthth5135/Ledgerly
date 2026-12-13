import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import { SECURITY_HEADERS, sanitizeText } from "@/lib/security";
import {
  addProduct,
  importProducts,
  isShopType,
  listProducts,
  receiveStock,
  setupShop,
  updateProduct,
  type ShopItem,
} from "@/lib/shop";
import { parseGst, parseMoney, parseShopSheet, parseXlsx, type ParsedItem } from "@/lib/shop-sheet";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: SECURITY_HEADERS });
}

function itemFrom(body: Record<string, unknown>): ShopItem {
  return {
    name: sanitizeText(String(body.name || ""), 120),
    hsn: sanitizeText(String(body.hsn || ""), 8),
    sale: Math.max(0, parseMoney(String(body.sale ?? body.default_rate ?? 0))),
    purchase: Math.max(0, parseMoney(String(body.purchase ?? body.purchase_rate ?? 0))),
    stock: parseMoney(String(body.stock ?? body.stock_qty ?? 0)),
    reorder: Math.max(0, parseMoney(String(body.reorder ?? body.reorder_level ?? 0))),
    unit: sanitizeText(String(body.unit || "pcs"), 16) || "pcs",
    gst: parseGst(String(body.gst ?? body.gst_percent ?? 18)),
    supplier: sanitizeText(String(body.supplier || body.supplier_name || ""), 120),
    track: body.track === false || body.track_stock === false ? false : true,
    ...(body.category != null ? { category: sanitizeText(String(body.category), 40) } : {}),
    ...(body.barcode != null ? { barcode: sanitizeText(String(body.barcode), 40) } : {}),
    ...(body.imageUrl != null ? { imageUrl: sanitizeText(String(body.imageUrl), 200000) } : {}),
    ...(body.trackBatch != null ? { trackBatch: Boolean(body.trackBatch) } : {}),
    ...(body.trackSerial != null ? { trackSerial: Boolean(body.trackSerial) } : {}),
    ...(body.packUnit != null ? { packUnit: sanitizeText(String(body.packUnit), 16) } : {}),
    ...(body.packSize != null ? { packSize: Math.max(1, Number(body.packSize) || 1) } : {}),
  };
}

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "invoices");
    const data = await listProducts(session.ownerId);
    return json({ ok: true, ...data });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "Could not load the shop" }, 500);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "products");
    const body = await req.json();
    const action = String(body.action || "create");

    if (action === "setup") {
      const shopType = String(body.shopType || "");
      if (!isShopType(shopType)) return json({ ok: false, error: "Pick a shop type" }, 400);
      const data = await setupShop(session.ownerId, session.userId, shopType);
      return json({ ok: true, ...data });
    }

    if (action === "receive") {
      const after = await receiveStock(
        session.ownerId,
        session.userId,
        String(body.id || ""),
        Number(body.qty),
        body.purchase != null ? Number(body.purchase) : undefined,
        body.supplier ? String(body.supplier) : undefined
      );
      return json({ ok: true, stock: after });
    }

    if (action === "import") {
      let parsed: { items: ParsedItem[]; skipped: string[] };
      if (body.xlsxBase64) {
        const bytes = Buffer.from(String(body.xlsxBase64), "base64");
        parsed = parseXlsx(new Uint8Array(bytes));
      } else if (typeof body.text === "string") {
        parsed = parseShopSheet(body.text);
      } else if (Array.isArray(body.rows)) {
        parsed = { items: body.rows.map((r: Record<string, unknown>) => itemFrom(r)), skipped: [] };
      } else {
        parsed = { items: [], skipped: [] };
      }
      if (!parsed.items.length) {
        return json(
          { ok: false, error: parsed.skipped[0] || "No items found. Put the item name first, or use a column called Name." },
          400
        );
      }
      const result = await importProducts(session.ownerId, session.userId, parsed.items);
      const data = await listProducts(session.ownerId);
      return json({ ok: true, ...result, skipped: [...parsed.skipped, ...result.failed], ...data });
    }

    const item = itemFrom(body);
    await addProduct(session.ownerId, session.userId, item);
    const data = await listProducts(session.ownerId);
    return json({ ok: true, ...data }, 201);
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    const msg = e instanceof Error ? e.message : "Could not save the item";
    return json({ ok: false, error: msg }, 400);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "products");
    const body = await req.json();
    const id = String(body.id || "");
    if (!id) return json({ ok: false, error: "Item id required" }, 400);
    await updateProduct(session.ownerId, session.userId, id, {
      ...itemFrom(body),
      active: body.active !== false,
    });
    return json({ ok: true });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    const msg = e instanceof Error ? e.message : "Could not update the item";
    return json({ ok: false, error: msg }, 400);
  }
}
