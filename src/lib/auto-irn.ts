/**
 * After a B2B invoice is saved, optionally mint the IRN with this business's NIC login.
 * Failures are stored on the invoice — the save itself never invents a number.
 */
import { getOwnerGstApiPublic, getOwnerGstApiSecrets } from "@/lib/owner-gst-api";
import { query, queryOne } from "@/lib/db";
import { loadInvoiceRender } from "@/lib/invoice-render";
import { buildEinvoicePayload, type EinvoiceDocType } from "@/lib/gst-compliance";
import { itemAmount, num } from "@/lib/bill-spec";
import { parseNicDateTime, submitEinvoiceIrn } from "@/lib/nic-gst-client";
import { pinOf, placeName } from "@/lib/gst-address";

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function nicDate(issueDate: string) {
  const s = String(issueDate || "").slice(0, 10);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[1]}/${dmy[2]}/${dmy[3]}`;
  return s.replace(/-/g, "/");
}

export async function maybeAutoRegisterIrn(ownerId: string, invoiceId: string): Promise<void> {
  const prefs = await queryOne<{ auto_irn: boolean }>(
    `SELECT auto_irn FROM owner_gst_api WHERE owner_id = $1`,
    [ownerId]
  ).catch(() => null);
  if (!prefs?.auto_irn) return;

  const gstStatus = await getOwnerGstApiPublic(ownerId);
  if (!gstStatus.einvReady) return;

  const r = await loadInvoiceRender(ownerId, invoiceId);
  if (!r) return;
  if (r.inv.irn && String(r.inv.irn_status || "") !== "cancelled") return;

  const buyerGstin = (r.values.gstin || String(r.inv.customer_gstin || "")).toUpperCase();
  if (!GSTIN_RE.test(buyerGstin)) return;

  const buyerRow = r.inv.customer_id
    ? await queryOne<{ city: string | null; pincode: string | null; address_line1: string | null }>(
        `SELECT city, pincode, address_line1 FROM customers WHERE id = $1 AND owner_id = $2`,
        [String(r.inv.customer_id), ownerId]
      )
    : null;

  const sellerPin = pinOf(r.profile.pincode, r.profile.address);
  const buyerPin = pinOf(buyerRow?.pincode, r.values.pincode, r.values.address, buyerRow?.address_line1);
  const sellerLoc = placeName(r.profile.city, r.profile.address);
  const buyerLoc = placeName(buyerRow?.city, r.values.city, r.values.address, buyerRow?.address_line1);
  const sellerGstin = (r.spec?.seller.gstin || r.profile.gstin || "").toUpperCase();
  const items = r.items.length
    ? r.items.map((it) => ({
        desc: it.description,
        hsn: it.hsn,
        qty: num(it.qty) || 1,
        unit: it.unit,
        rate: num(it.rate),
        gstPercent: Number(it.gst || r.spec?.totals.gstPercent) || 18,
        amount: itemAmount(it, r.spec),
        discount: num(it.disc),
      }))
    : r.lines.map((l) => ({
        desc: String(l.description || "Item"),
        hsn: String(l.hsn || ""),
        qty: Number(l.qty) || 1,
        unit: "",
        rate: Number(l.rate) || 0,
        gstPercent: Number(l.gst_percent) || 18,
        amount: Number(l.line_amount) || 0,
        discount: 0,
      }));

  const docType = (["INV", "CRN", "DBN"].includes(String(r.inv.doc_type))
    ? String(r.inv.doc_type)
    : "INV") as EinvoiceDocType;

  const built = buildEinvoicePayload({
    sellerGstin,
    sellerName: r.spec?.seller.name || r.profile.name || "Seller",
    sellerAddr: r.spec?.seller.address || r.profile.address || sellerLoc,
    sellerLoc,
    sellerPin,
    sellerStateCode: r.spec?.seller.stateCode || r.profile.stateCode || sellerGstin.slice(0, 2),
    sellerPhone: r.profile.phone,
    buyerGstin,
    buyerName: r.values.customer_name || String(r.inv.customer_name || ""),
    buyerAddr: r.values.address || buyerLoc,
    buyerLoc,
    buyerPin,
    buyerStateCode: r.values.buyer_code || buyerGstin.slice(0, 2),
    invoiceNumber: r.number,
    invoiceDate: nicDate(r.issueDate),
    docType,
    items,
    igst: Number(r.inv.igst_amount || 0),
    cgst: Number(r.inv.cgst_amount || 0),
    total: Number(r.inv.total_amount || 0),
  });
  if (!built.ok) {
    await query(
      `UPDATE invoices SET gst_submit_error = $3, updated_at = NOW() WHERE id = $1 AND owner_id = $2`,
      [invoiceId, ownerId, built.error.slice(0, 500)]
    );
    return;
  }

  const secrets = await getOwnerGstApiSecrets(ownerId);
  if (!secrets) return;
  const submitted = await submitEinvoiceIrn(secrets, built.payload, ownerId);
  if (!submitted.ok) {
    await query(
      `UPDATE invoices SET gst_submit_error = $3, updated_at = NOW() WHERE id = $1 AND owner_id = $2`,
      [invoiceId, ownerId, (submitted.error || "").slice(0, 500)]
    );
    return;
  }
  const ack = parseNicDateTime(submitted.ackDate);
  await query(
    `UPDATE invoices SET
       irn = $3, irn_ack_no = $4, irn_ack_date = COALESCE($5, NOW()), irn_qr = $6,
       irn_status = $7, gst_submit_error = NULL, updated_at = NOW()
     WHERE id = $1 AND owner_id = $2`,
    [
      invoiceId,
      ownerId,
      submitted.irn,
      submitted.ackNo || null,
      ack ? ack.toISOString() : null,
      submitted.signedQr || null,
      secrets.apiEnv === "demo" ? "demo" : "active",
    ]
  );
}
