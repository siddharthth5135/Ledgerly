/**
 * Compliance health — the score that makes Quill hard to leave.
 * Every gap is a concrete next click, not a vague warning.
 */
import { queryOne, queryRows } from "@/lib/db";
import { getBusinessProfile } from "@/lib/business";
import { getOwnerGstApiPublic } from "@/lib/owner-gst-api";
import { isValidGstinChecksum } from "@/lib/gst-compliance";

export type ComplianceAction = {
  id: string;
  title: string;
  detail: string;
  href: string;
  weight: number;
};

export type PendingBill = {
  id: string;
  number: string;
  customer_name: string;
  total_amount: number;
  issue_date: string;
  reason: "irn" | "eway" | "hsn" | "buyer_pin";
};

export type ComplianceHealth = {
  score: number;
  grade: "A" | "B" | "C" | "D";
  headline: string;
  actions: ComplianceAction[];
  pending: PendingBill[];
  month: {
    invoices: number;
    withIrn: number;
    withEwb: number;
    b2b: number;
    taxable: number;
    tax: number;
  };
  setup: {
    profileComplete: boolean;
    einvReady: boolean;
    ewbReady: boolean;
    autoIrn: boolean;
    apiEnv: string;
  };
};

function gradeOf(score: number): ComplianceHealth["grade"] {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 50) return "C";
  return "D";
}

export async function buildComplianceHealth(ownerId: string): Promise<ComplianceHealth> {
  const [profile, gstApi, month, pendingRows, prefs] = await Promise.all([
    getBusinessProfile(ownerId),
    getOwnerGstApiPublic(ownerId),
    queryOne<{
      invoices: string | number;
      with_irn: string | number;
      with_ewb: string | number;
      b2b: string | number;
      taxable: string | number;
      tax: string | number;
    }>(
      `SELECT
         COUNT(*)::int AS invoices,
         COUNT(*) FILTER (WHERE irn IS NOT NULL AND COALESCE(irn_status, 'active') <> 'cancelled')::int AS with_irn,
         COUNT(*) FILTER (WHERE ewb_number IS NOT NULL)::int AS with_ewb,
         COUNT(*) FILTER (WHERE customer_gstin IS NOT NULL AND length(customer_gstin) = 15)::int AS b2b,
         COALESCE(SUM(taxable_amount), 0) AS taxable,
         COALESCE(SUM(cgst_amount + sgst_amount + igst_amount), 0) AS tax
       FROM invoices
       WHERE owner_id = $1
         AND status <> 'cancelled'
         AND issue_date >= date_trunc('month', CURRENT_DATE)::date
         AND issue_date < (date_trunc('month', CURRENT_DATE) + interval '1 month')::date`,
      [ownerId]
    ),
    queryRows<{
      id: string;
      number: string;
      customer_name: string;
      total_amount: string | number;
      issue_date: string;
      customer_gstin: string | null;
      irn: string | null;
      irn_status: string | null;
      ewb_number: string | null;
      has_hsn: boolean;
    }>(
      `SELECT i.id, i.number, i.customer_name, i.total_amount, i.issue_date::text,
              i.customer_gstin, i.irn, i.irn_status, i.ewb_number,
              EXISTS (
                SELECT 1 FROM invoice_lines l
                 WHERE l.invoice_id = i.id
                   AND NULLIF(regexp_replace(COALESCE(l.hsn, ''), '\\D', '', 'g'), '') IS NOT NULL
              ) AS has_hsn
         FROM invoices i
        WHERE i.owner_id = $1
          AND i.status <> 'cancelled'
          AND i.issue_date >= (CURRENT_DATE - INTERVAL '45 days')
        ORDER BY i.issue_date DESC
        LIMIT 40`,
      [ownerId]
    ),
    queryOne<{ auto_irn: boolean | null }>(
      `SELECT auto_irn FROM owner_gst_api WHERE owner_id = $1`,
      [ownerId]
    ).catch(() => null),
  ]);

  const actions: ComplianceAction[] = [];
  const pinOk = /^\d{6}$/.test(String(profile.pincode || "").replace(/\D/g, ""));
  const cityOk = String(profile.city || "").trim().length >= 3;
  const gstinOk = isValidGstinChecksum(profile.gstin || "");
  const profileComplete = !!(profile.name && gstinOk && pinOk && cityOk);

  if (!gstinOk) {
    actions.push({
      id: "gstin",
      title: "Add your GSTIN",
      detail: "Without it, every government call fails.",
      href: "/settings",
      weight: 25,
    });
  }
  if (!pinOk || !cityOk) {
    actions.push({
      id: "pin",
      title: "Add business city and PIN",
      detail: "The e-Invoice portal rejects pin 0 and a full address as the city.",
      href: "/settings",
      weight: 18,
    });
  }
  if (!gstApi.einvReady) {
    actions.push({
      id: "einv",
      title: "Connect e-Invoice",
      detail: "Paste this business’s portal username and password. Test connection once.",
      href: "/settings#gst-api",
      weight: 22,
    });
  }
  if (!gstApi.ewbReady) {
    actions.push({
      id: "ewb",
      title: "Connect e-Way",
      detail: "Needed when goods move without an IRN, or for vehicle updates.",
      href: "/settings#gst-api",
      weight: 10,
    });
  }
  if (gstApi.einvReady && !(prefs?.auto_irn)) {
    actions.push({
      id: "auto",
      title: "Turn on auto-register",
      detail: "Every B2B bill gets an IRN the moment it is saved. Switching apps later means retyping history.",
      href: "/compliance",
      weight: 8,
    });
  }

  const pending: PendingBill[] = [];
  for (const row of pendingRows) {
    const gstin = (row.customer_gstin || "").toUpperCase();
    const isB2b = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin);
    const activeIrn = !!row.irn && row.irn_status !== "cancelled";
    if (isB2b && !activeIrn) {
      if (!row.has_hsn) {
        pending.push({
          id: row.id,
          number: row.number,
          customer_name: row.customer_name,
          total_amount: Number(row.total_amount || 0),
          issue_date: row.issue_date,
          reason: "hsn",
        });
      } else {
        pending.push({
          id: row.id,
          number: row.number,
          customer_name: row.customer_name,
          total_amount: Number(row.total_amount || 0),
          issue_date: row.issue_date,
          reason: "irn",
        });
      }
    } else if (activeIrn && !row.ewb_number && Number(row.total_amount || 0) > 50000) {
      pending.push({
        id: row.id,
        number: row.number,
        customer_name: row.customer_name,
        total_amount: Number(row.total_amount || 0),
        issue_date: row.issue_date,
        reason: "eway",
      });
    }
  }

  if (pending.filter((p) => p.reason === "irn").length) {
    actions.push({
      id: "pending-irn",
      title: `${pending.filter((p) => p.reason === "irn").length} bills need an IRN`,
      detail: "Register them before the 30-day window (₹10 crore+), or before month-end for everyone.",
      href: "/compliance",
      weight: 15,
    });
  }
  if (pending.filter((p) => p.reason === "eway").length) {
    actions.push({
      id: "pending-ewb",
      title: `${pending.filter((p) => p.reason === "eway").length} consignments need an e-Way`,
      detail: "Above ₹50,000 — generate before the truck leaves.",
      href: "/compliance",
      weight: 12,
    });
  }

  const weightSum = actions.reduce((s, a) => s + a.weight, 0);
  const score = Math.max(0, Math.min(100, Math.round(100 - weightSum)));
  const m = {
    invoices: Number(month?.invoices || 0),
    withIrn: Number(month?.with_irn || 0),
    withEwb: Number(month?.with_ewb || 0),
    b2b: Number(month?.b2b || 0),
    taxable: Number(month?.taxable || 0),
    tax: Number(month?.tax || 0),
  };

  let headline = "Compliance is ready.";
  if (score < 50) headline = "Finish setup — government calls will fail until these gaps close.";
  else if (pending.length) headline = "Setup is fine. Clear the open bills so the month closes clean.";
  else if (score < 85) headline = "Almost there. One more preference locks the habit in.";

  return {
    score,
    grade: gradeOf(score),
    headline,
    actions: actions.sort((a, b) => b.weight - a.weight),
    pending: pending.slice(0, 20),
    month: m,
    setup: {
      profileComplete,
      einvReady: gstApi.einvReady,
      ewbReady: gstApi.ewbReady,
      autoIrn: !!prefs?.auto_irn,
      apiEnv: gstApi.apiEnv,
    },
  };
}
