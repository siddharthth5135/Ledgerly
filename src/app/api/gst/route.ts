import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import { SECURITY_HEADERS } from "@/lib/security";
import { lookupGstin, buildGstr1Json, buildEinvoicePayload, type EinvoiceDocType } from "@/lib/gst-compliance";
import { getBusinessProfile } from "@/lib/business";
import { query, queryOne, queryRows } from "@/lib/db";
import { loadInvoiceRender } from "@/lib/invoice-render";
import { buildEwayApiPayload, buildEwayByIrnPayload, validateHsn } from "@/lib/eway-bill";
import { itemAmount, num } from "@/lib/bill-spec";
import { getOwnerGstApiPublic, getOwnerGstApiSecrets } from "@/lib/owner-gst-api";
import {
  cancelEinvoiceIrn,
  cancelEwayBill,
  parseNicDateTime,
  submitEinvoiceIrn,
  submitEwayBill,
  submitEwayByIrn,
} from "@/lib/nic-gst-client";
import { pinOf, placeName } from "@/lib/gst-address";

export const runtime = "nodejs";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });
}

/** GET ?gstin=… → validate / lookup · ?gstr1=1&month=MM&year=YYYY → export */
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

    const gstin = req.nextUrl.searchParams.get("gstin");
    if (gstin) {
      const result = await lookupGstin(gstin);
      return json({ ok: true, ...result });
    }

    if (req.nextUrl.searchParams.get("gstr1") === "1") {
      requirePermission(session, "dashboard");
      const month = Number(req.nextUrl.searchParams.get("month") || new Date().getMonth() + 1);
      const year = Number(req.nextUrl.searchParams.get("year") || new Date().getFullYear());
      const fp = `${String(month).padStart(2, "0")}${year}`;
      const profile = await getBusinessProfile(session.ownerId);
      if (!profile.gstin) return json({ ok: false, error: "Set your GSTIN in Business details first" }, 400);

      const start = `${year}-${String(month).padStart(2, "0")}-01`;
      const endDate = new Date(year, month, 0);
      const end = endDate.toISOString().slice(0, 10);

      const rows = await queryRows<{
        number: string;
        issue_date: string;
        customer_gstin: string | null;
        customer_name: string;
        taxable_amount: string | number;
        cgst_amount: string | number;
        sgst_amount: string | number;
        igst_amount: string | number;
        total_amount: string | number;
        doc_type: string | null;
        irn: string | null;
        id: string;
      }>(
        `SELECT id, number, issue_date::text, customer_gstin, customer_name,
                taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount,
                COALESCE(doc_type, 'INV') AS doc_type, irn
           FROM invoices
          WHERE owner_id = $1 AND status <> 'cancelled'
            AND issue_date BETWEEN $2::date AND $3::date
          ORDER BY issue_date, number`,
        [session.ownerId, start, end]
      );

      const lineRows = rows.length
        ? await queryRows<{
            invoice_id: string;
            hsn: string | null;
            line_amount: string | number;
            gst_percent: string | number;
          }>(
            `SELECT invoice_id::text, hsn, line_amount, gst_percent
               FROM invoice_lines
              WHERE invoice_id = ANY($1::uuid[])`,
            [rows.map((r) => r.id)]
          )
        : [];
      const linesByInv = new Map<string, typeof lineRows>();
      for (const l of lineRows) {
        const arr = linesByInv.get(l.invoice_id) || [];
        arr.push(l);
        linesByInv.set(l.invoice_id, arr);
      }

      const gstr1 = buildGstr1Json({
        gstin: profile.gstin,
        fp,
        invoices: rows.map((r) => {
          const lines = linesByInv.get(r.id) || [];
          const igst = Number(r.igst_amount || 0);
          const cgst = Number(r.cgst_amount || 0);
          const sgst = Number(r.sgst_amount || 0);
          const taxable = Number(r.taxable_amount || 0);
          return {
            number: r.number,
            issue_date: r.issue_date,
            customer_gstin: r.customer_gstin,
            customer_name: r.customer_name,
            taxable_amount: taxable,
            cgst_amount: cgst,
            sgst_amount: sgst,
            igst_amount: igst,
            total_amount: Number(r.total_amount || 0),
            place_of_supply:
              igst > 0 && r.customer_gstin
                ? r.customer_gstin.slice(0, 2)
                : profile.gstin.slice(0, 2),
            doc_type: r.doc_type,
            irn: r.irn,
            lines: lines.map((l) => {
              const lineTaxable = Number(l.line_amount || 0);
              const rate = Number(l.gst_percent || 0);
              const share = taxable > 0 ? lineTaxable / taxable : 0;
              return {
                hsn: String(l.hsn || ""),
                taxable: lineTaxable,
                gstPercent: rate,
                cgst: roundShare(cgst * share),
                sgst: roundShare(sgst * share),
                igst: roundShare(igst * share),
              };
            }),
          };
        }),
      });
      return json({ ok: true, gstr1, fileName: `GSTR1_${profile.gstin}_${fp}.json` });
    }

    return json({ ok: false, error: "Pass ?gstin= or ?gstr1=1" }, 400);
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "GST request failed" }, 500);
  }
}

function roundShare(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * POST { invoiceId, kind?: "einvoice"|"eway", action?: "submit"|"cancel-irn"|"cancel-eway", vehicleNo?, distance?, transporterId?, live? }
 * live=false downloads the JSON. live=true calls NIC with this business's own login.
 * An invoice that already has an IRN gets its e-Way bill from that IRN.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    const body = await req.json();
    const invoiceId = String(body.invoiceId || "");
    if (!invoiceId) return json({ ok: false, error: "invoiceId required" }, 400);
    const kind = body.kind === "eway" ? "eway" : "einvoice";
    const action = String(body.action || "submit");
    const live = body.live === true || body.live === "1" || action.startsWith("cancel");

    const r = await loadInvoiceRender(session.ownerId, invoiceId);
    if (!r) return json({ ok: false, error: "Invoice not found" }, 404);

    const hsnTips = (r.items.length ? r.items : r.lines.map((l) => ({ hsn: String(l.hsn || "") }))).map(
      (it) => validateHsn(String((it as { hsn?: string }).hsn || ""))
    );
    const hsnIssues = hsnTips.filter((h) => !h.ok);

    const buyerGstin = (r.values.gstin || String(r.inv.customer_gstin || "")).toUpperCase();
    const docDate = nicDate(r.issueDate);
    const buyerRow = r.inv.customer_id
      ? await queryOne<{ city: string | null; pincode: string | null; address_line1: string | null; state: string | null }>(
          `SELECT city, pincode, address_line1, state FROM customers WHERE id = $1 AND owner_id = $2`,
          [String(r.inv.customer_id), session.ownerId]
        )
      : null;
    const sellerPin = pinOf(r.profile.pincode, r.profile.address);
    const buyerPin = pinOf(buyerRow?.pincode, r.values.pincode, r.values.address, buyerRow?.address_line1);
    const sellerLoc = placeName(r.profile.city, r.profile.address);
    const buyerLoc = placeName(buyerRow?.city, r.values.city, r.values.address, buyerRow?.address_line1);
    const sellerGstin = (r.spec?.seller.gstin || r.profile.gstin || "").toUpperCase();
    const sellerName = r.spec?.seller.name || r.profile.name || "Seller";
    const sellerAddr = r.spec?.seller.address || r.profile.address || sellerLoc;
    const sellerState = r.spec?.seller.stateCode || r.profile.stateCode || sellerGstin.slice(0, 2);
    const buyerState =
      r.values.buyer_code ||
      (isLikelyGstin(buyerGstin) ? buyerGstin.slice(0, 2) : "") ||
      sellerState;
    const docType = (["INV", "CRN", "DBN"].includes(String(r.inv.doc_type))
      ? String(r.inv.doc_type)
      : "INV") as EinvoiceDocType;
    const existingIrn = r.inv.irn ? String(r.inv.irn) : "";
    const irnStatus = String(r.inv.irn_status || (existingIrn ? "active" : ""));

    const gstStatus = await getOwnerGstApiPublic(session.ownerId);

    if (action === "cancel-irn") {
      if (!existingIrn || irnStatus === "cancelled") {
        return json({ ok: false, error: "This invoice has no active IRN to cancel." }, 400);
      }
      const ack = r.inv.irn_ack_date ? new Date(String(r.inv.irn_ack_date)) : null;
      if (ack && Date.now() - ack.getTime() > 24 * 60 * 60 * 1000) {
        return json(
          {
            ok: false,
            error: "The 24-hour cancel window has closed. Issue a credit note. That note gets its own IRN.",
          },
          400
        );
      }
      const secrets = await getOwnerGstApiSecrets(session.ownerId);
      if (!secrets || !gstStatus.einvReady) {
        return json({ ok: false, error: "Connect e-Invoice under Settings → GST API first.", setupHref: "/settings#gst-api" }, 400);
      }
      const cancelled = await cancelEinvoiceIrn(
        secrets,
        existingIrn,
        String(body.reason || "2"),
        String(body.remark || "Data entry mistake"),
        session.ownerId
      );
      if (!cancelled.ok) {
        await rememberGstError(session.ownerId, invoiceId, cancelled.error);
        return json({ ok: false, error: cancelled.error, hsnIssues }, 400);
      }
      await query(
        `UPDATE invoices
            SET irn_status = 'cancelled', irn_cancelled_at = NOW(), gst_submit_error = NULL, updated_at = NOW()
          WHERE id = $1 AND owner_id = $2`,
        [invoiceId, session.ownerId]
      );
      return json({
        ok: true,
        cancelled: true,
        note: "IRN cancelled. This invoice number cannot be registered again. Issue a new bill if you still need to charge the customer.",
      });
    }

    if (action === "cancel-eway") {
      const ewbNo = r.inv.ewb_number ? String(r.inv.ewb_number) : "";
      if (!ewbNo) return json({ ok: false, error: "This invoice has no e-Way number to cancel." }, 400);
      const secrets = await getOwnerGstApiSecrets(session.ownerId);
      if (!secrets || !gstStatus.ewbReady) {
        return json({ ok: false, error: "Connect e-Way under Settings → GST API first.", setupHref: "/settings#gst-api" }, 400);
      }
      const cancelled = await cancelEwayBill(secrets, ewbNo, String(body.remark || "Data entry mistake"), session.ownerId);
      if (!cancelled.ok) {
        await rememberGstError(session.ownerId, invoiceId, cancelled.error);
        return json({ ok: false, error: cancelled.error }, 400);
      }
      await query(
        `UPDATE invoices SET ewb_number = NULL, ewb_valid_upto = NULL, ewb_vehicle_no = NULL, gst_submit_error = NULL, updated_at = NOW()
          WHERE id = $1 AND owner_id = $2`,
        [invoiceId, session.ownerId]
      );
      return json({ ok: true, cancelled: true, note: "e-Way bill cancelled." });
    }

    if (kind === "eway") {
      const items = r.items.length
        ? r.items.map((it) => ({
            desc: it.description,
            hsn: it.hsn,
            qty: num(it.qty) || 1,
            unit: it.unit,
            taxable: itemAmount(it, r.spec),
            gstPercent: Number(it.gst || r.spec?.totals.gstPercent) || 18,
          }))
        : r.lines.map((l) => ({
            desc: String(l.description || "Item"),
            hsn: String(l.hsn || ""),
            qty: Number(l.qty) || 1,
            unit: "",
            taxable: Number(l.line_amount) || 0,
            gstPercent: Number(l.gst_percent) || 18,
          }));
      const distance = body.distance === undefined || body.distance === "" ? undefined : Number(body.distance);
      const vehicleNo = body.vehicleNo ? String(body.vehicleNo) : undefined;
      const transporterId = body.transporterId ? String(body.transporterId) : undefined;
      const fromIrn = existingIrn && irnStatus !== "cancelled";
      const payload = fromIrn
        ? buildEwayByIrnPayload({ irn: existingIrn, distance, vehicleNo, transporterId, transMode: "1" })
        : buildEwayApiPayload({
            supplierGstin: sellerGstin,
            supplierName: sellerName,
            supplierAddr: sellerAddr,
            supplierPlace: sellerLoc,
            supplierPincode: sellerPin,
            supplierStateCode: sellerState,
            recipientGstin: isLikelyGstin(buyerGstin) ? buyerGstin : "URP",
            recipientName: r.values.customer_name || String(r.inv.customer_name || ""),
            recipientAddr: r.values.address || buyerLoc,
            recipientPlace: buyerLoc,
            recipientPincode: buyerPin,
            recipientStateCode: buyerState,
            docNo: r.number,
            docDate,
            taxableValue: Number(r.inv.taxable_amount || 0),
            cgst: Number(r.inv.cgst_amount || 0),
            sgst: Number(r.inv.sgst_amount || 0),
            igst: Number(r.inv.igst_amount || 0),
            totalValue: Number(r.inv.total_amount || 0),
            transMode: "1",
            vehicleNo,
            transporterId,
            distance,
            items,
          });

      if (live) {
        if (r.inv.ewb_number) {
          return json({
            ok: true,
            kind: "eway",
            live: true,
            ewbNumber: String(r.inv.ewb_number),
            validUpto: r.inv.ewb_valid_upto ? String(r.inv.ewb_valid_upto) : null,
            note: "This invoice already has an e-Way number. A second bill is not created.",
          });
        }
        if (!fromIrn && (!sellerPin || !buyerPin || !sellerLoc || !buyerLoc)) {
          return json(
            {
              ok: false,
              error: "Add a 6-digit pincode and a city for both the business and the buyer before generating an e-Way bill.",
            },
            400
          );
        }
        const secrets = await getOwnerGstApiSecrets(session.ownerId);
        const ready = fromIrn ? gstStatus.einvReady : gstStatus.ewbReady;
        if (!secrets || !ready) {
          return json(
            {
              ok: false,
              error: fromIrn
                ? "Connect e-Invoice under Settings → GST API. An e-Way bill for a registered invoice uses that login."
                : "Connect e-Way under Settings → GST API first (your business credentials).",
              setupHref: "/settings#gst-api",
            },
            400
          );
        }
        const submitted = fromIrn
          ? await submitEwayByIrn(secrets, payload, session.ownerId)
          : await submitEwayBill(secrets, payload, session.ownerId);
        if (!submitted.ok) {
          await rememberGstError(session.ownerId, invoiceId, submitted.error);
          return json({ ok: false, error: submitted.error, hsnIssues }, 400);
        }
        const valid = parseNicDateTime(submitted.validUpto);
        await query(
          `UPDATE invoices SET
             ewb_number = $3,
             ewb_valid_upto = $4,
             ewb_vehicle_no = $5,
             gst_submit_error = NULL,
             updated_at = NOW()
           WHERE id = $1 AND owner_id = $2`,
          [
            invoiceId,
            session.ownerId,
            submitted.ewbNumber,
            valid ? valid.toISOString() : null,
            vehicleNo ? vehicleNo.toUpperCase() : null,
          ]
        );
        await auditGst(session.ownerId, session.userId, invoiceId, "gst.eway", {
          ewbNumber: submitted.ewbNumber,
          fromIrn,
        });
        return json({
          ok: true,
          kind: "eway",
          live: true,
          ewbNumber: submitted.ewbNumber,
          validUpto: submitted.validUpto,
          fromIrn,
          hsnIssues,
          note: fromIrn
            ? "e-Way number issued from this invoice's IRN."
            : "e-Way number issued. This invoice had no IRN, so it used the standalone e-Way API.",
        });
      }

      return json({
        ok: true,
        kind: "eway",
        payload,
        hsnIssues,
        ewbReady: gstStatus.ewbReady,
        note: gstStatus.ewbReady
          ? "Payload ready. Use Get e-Way (live) to submit with your Settings credentials."
          : "Payload ready. Connect e-Way under Settings → GST API to submit live.",
      });
    }

    if (!isLikelyGstin(buyerGstin)) {
      return json({ ok: false, error: "Buyer GSTIN required for e-Invoice (B2B)", hsnIssues }, 400);
    }

    const built = buildEinvoicePayload({
      sellerGstin,
      sellerName,
      sellerAddr,
      sellerLoc,
      sellerPin,
      sellerStateCode: sellerState,
      sellerPhone: r.profile.phone,
      buyerGstin,
      buyerName: r.values.customer_name || String(r.inv.customer_name || ""),
      buyerAddr: r.values.address || buyerLoc,
      buyerLoc,
      buyerPin,
      buyerStateCode: buyerState,
      invoiceNumber: r.number,
      invoiceDate: docDate,
      docType,
      items: (r.items.length ? r.items : []).map((it) => ({
        desc: it.description,
        hsn: it.hsn,
        qty: num(it.qty) || 1,
        unit: it.unit,
        rate: num(it.rate),
        gstPercent: Number(it.gst || r.spec?.totals.gstPercent) || 18,
        amount: itemAmount(it, r.spec),
        discount: num(it.disc),
      })),
      igst: Number(r.inv.igst_amount || 0),
      cgst: Number(r.inv.cgst_amount || 0),
      total: Number(r.inv.total_amount || 0),
    });
    if (!built.ok) {
      return json({ ok: false, error: built.error, hsnIssues }, 400);
    }

    if (live) {
      if (existingIrn && irnStatus !== "cancelled") {
        return json({
          ok: true,
          kind: "einvoice",
          live: true,
          irn: existingIrn,
          note: "This invoice is already registered. The same number is not sent again.",
        });
      }
      const secrets = await getOwnerGstApiSecrets(session.ownerId);
      if (!secrets || !gstStatus.einvReady) {
        return json(
          {
            ok: false,
            error: "Connect e-Invoice under Settings → GST API first (your business credentials).",
            setupHref: "/settings#gst-api",
          },
          400
        );
      }
      const submitted = await submitEinvoiceIrn(secrets, built.payload, session.ownerId);
      if (!submitted.ok) {
        await rememberGstError(session.ownerId, invoiceId, submitted.error);
        return json({ ok: false, error: submitted.error, hsnIssues }, 400);
      }
      const ack = parseNicDateTime(submitted.ackDate);
      const status = secrets.apiEnv === "demo" ? "demo" : "active";
      await query(
        `UPDATE invoices SET
           irn = $3,
           irn_ack_no = $4,
           irn_ack_date = COALESCE($5, NOW()),
           irn_qr = $6,
           irn_status = $7,
           gst_submit_error = NULL,
           updated_at = NOW()
         WHERE id = $1 AND owner_id = $2`,
        [
          invoiceId,
          session.ownerId,
          submitted.irn,
          submitted.ackNo || null,
          ack ? ack.toISOString() : null,
          submitted.signedQr || null,
          status,
        ]
      );
      await auditGst(session.ownerId, session.userId, invoiceId, "gst.irn", {
        irn: submitted.irn,
        ackNo: submitted.ackNo || null,
        env: secrets.apiEnv,
      });
      return json({
        ok: true,
        kind: "einvoice",
        live: true,
        irn: submitted.irn,
        ackNo: submitted.ackNo,
        ackDate: submitted.ackDate,
        hsnIssues,
        note:
          secrets.apiEnv === "demo"
            ? "DEMO IRN only — not sent to the government. Switch to Sandbox when you have portal credentials."
            : "IRN issued. It is on this invoice now. Print the bill to include the signed QR.",
      });
    }

    return json({
      ok: true,
      kind: "einvoice",
      payload: built.payload,
      hsnIssues,
      nicReady: gstStatus.einvReady,
      note: gstStatus.einvReady
        ? "Payload ready. Use Get IRN (live) to submit with your Settings credentials."
        : "Payload ready. Connect e-Invoice under Settings → GST API to submit live.",
    });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "GST payload build failed" }, 500);
  }
}

function isLikelyGstin(g: string) {
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g);
}

/** NIC wants DD/MM/YYYY. The renderer stores DD-MM-YYYY. */
function nicDate(issueDate: string) {
  const s = String(issueDate || "").slice(0, 10);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[1]}/${dmy[2]}/${dmy[3]}`;
  return s.replace(/-/g, "/");
}

async function rememberGstError(ownerId: string, invoiceId: string, error?: string) {
  await query(
    `UPDATE invoices SET gst_submit_error = $3, updated_at = NOW() WHERE id = $1 AND owner_id = $2`,
    [invoiceId, ownerId, (error || "").slice(0, 500)]
  );
}

async function auditGst(
  ownerId: string,
  userId: string,
  invoiceId: string,
  action: string,
  meta: Record<string, unknown>
) {
  await query(
    `INSERT INTO audit_logs (owner_id, user_id, action, entity_type, entity_id, meta)
     VALUES ($1, $2, $3, 'invoices', $4, $5::jsonb)`,
    [ownerId, userId, action, invoiceId, JSON.stringify(meta)]
  ).catch(() => undefined);
}
