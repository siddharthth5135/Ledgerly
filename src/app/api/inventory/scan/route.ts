import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import { analyzePdfPage } from "@/lib/bill-analyze";
import { analyzeRasterPage } from "@/lib/bill-raster";
import { getBusinessProfile } from "@/lib/business";
import { queryRows } from "@/lib/db";
import { fromVision, parsePurchaseText, visionPurchase, type ScanItem, type ScanVendor } from "@/lib/purchase-scan";
import { clientIp, rateLimit, SECURITY_HEADERS } from "@/lib/security";
import { renderBillPreviewJpeg } from "@/lib/template-assets";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: SECURITY_HEADERS });
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "products");
    if (!rateLimit(`purchase-scan:${clientIp(req)}`, 20, 60_000)) {
      return json({ ok: false, error: "Too many bills at once. Wait a minute and try again." }, 429);
    }
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return json({ ok: false, error: "Choose a photo or PDF of the bill." }, 400);
    if (file.size > MAX_BYTES) return json({ ok: false, error: "The file is over 10 MB. Take the photo again at a lower size." }, 400);
    const mime = (file.type || "").toLowerCase();
    const lower = file.name.toLowerCase();
    const isPdf = mime === "application/pdf" || lower.endsWith(".pdf");
    const isImage = /^image\/(jpeg|jpg|png|webp)$/.test(mime) || /\.(jpe?g|png|webp)$/.test(lower);
    if (!isPdf && !isImage) return json({ ok: false, error: "Use a JPG, PNG or WEBP photo, or a PDF." }, 400);

    const buf = Buffer.from(await file.arrayBuffer());
    const [items, vendors, profile] = await Promise.all([
      queryRows<ScanItem>(
        `SELECT id, name, barcode, hsn, gst_percent, unit FROM catalog_items WHERE owner_id = $1 AND is_active`,
        [session.ownerId]
      ),
      queryRows<ScanVendor>(`SELECT id, name, gstin FROM suppliers WHERE owner_id = $1 AND is_active`, [session.ownerId]),
      getBusinessProfile(session.ownerId),
    ]);
    const ctx = { items, vendors, ownerGstin: profile.gstin };

    if (isPdf) {
      const page = await analyzePdfPage(buf).catch(() => null);
      if (page && page.texts.length >= 8) {
        return json({ ok: true, scan: parsePurchaseText(page, ctx, "pdf-text") });
      }
    }

    const picture = isPdf ? (await renderBillPreviewJpeg(buf, file.name, mime)).jpeg : buf;
    const vision = await visionPurchase(picture, isPdf ? "image/jpeg" : mime || "image/jpeg");
    const ocr = await analyzeRasterPage(picture);
    if (vision) return json({ ok: true, scan: fromVision(vision, ctx, ocr?.text || "") });
    if (!ocr || ocr.texts.length < 4) {
      return json(
        { ok: false, error: "The bill could not be read. Take the photo straight from above, in good light, with the whole bill inside the frame." },
        422
      );
    }
    return json({ ok: true, scan: parsePurchaseText(ocr, ctx, "photo-ocr") });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error("purchase scan:", e);
    return json({ ok: false, error: "The bill could not be read. Enter it by hand, or try a clearer photo." }, 500);
  }
}
