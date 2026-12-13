/**
 * e-Way Bill payload (NIC schema subset) — generate locally; submit when EWB_* credentials exist.
 * Zoho/Tally already do multi-vehicle; we ship single-vehicle first (covers 95% of MSME consignments).
 */
export type EwayInput = {
  supplierGstin: string;
  supplierName: string;
  supplierAddr: string;
  supplierPincode: number;
  supplierStateCode: string;
  recipientGstin: string;
  recipientName: string;
  recipientAddr: string;
  recipientPincode: number;
  recipientStateCode: string;
  docNo: string;
  docDate: string; // DD/MM/YYYY
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalValue: number;
  transMode: "1" | "2" | "3" | "4"; // road/rail/air/ship
  vehicleNo?: string;
  transDocNo?: string;
  distance?: number;
  items: Array<{ desc: string; hsn: string; qty: number; taxable: number; gstPercent: number }>;
};

export function buildEwayBillPayload(i: EwayInput) {
  return {
    version: "1.0.0621",
    billLists: [
      {
        userGstin: i.supplierGstin,
        supplyType: "O",
        subSupplyType: "1",
        docType: "INV",
        docNo: i.docNo,
        docDate: i.docDate,
        fromGstin: i.supplierGstin,
        fromTrdName: i.supplierName,
        fromAddr1: i.supplierAddr || "Address",
        fromPincode: i.supplierPincode || 0,
        fromStateCode: Number(i.supplierStateCode) || 0,
        toGstin: i.recipientGstin || "URP",
        toTrdName: i.recipientName,
        toAddr1: i.recipientAddr || "Address",
        toPincode: i.recipientPincode || 0,
        toStateCode: Number(i.recipientStateCode) || 0,
        transactionType: 1,
        totalValue: round2(i.taxableValue),
        cgstValue: round2(i.cgst),
        sgstValue: round2(i.sgst),
        igstValue: round2(i.igst),
        cessValue: 0,
        totInvValue: round2(i.totalValue),
        transMode: i.transMode,
        transDistance: String(i.distance || 0),
        transporterName: "",
        transporterId: "",
        transDocNo: i.transDocNo || "",
        transDocDate: "",
        vehicleNo: (i.vehicleNo || "").toUpperCase().replace(/\s+/g, ""),
        vehicleType: "R",
        itemList: i.items.map((it, idx) => ({
          productName: it.desc,
          productDesc: it.desc,
          hsnCode: Number(String(it.hsn).replace(/\D/g, "").slice(0, 8)) || 0,
          quantity: it.qty,
          qtyUnit: "NOS",
          taxableAmount: round2(it.taxable),
          sgstRate: i.igst > 0 ? 0 : it.gstPercent / 2,
          cgstRate: i.igst > 0 ? 0 : it.gstPercent / 2,
          igstRate: i.igst > 0 ? it.gstPercent : 0,
          cessRate: 0,
        })),
      },
    ],
  };
}

function round2(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export type EwayApiLine = {
  desc: string;
  hsn: string;
  qty: number;
  unit?: string;
  taxable: number;
  gstPercent: number;
};

export type EwayApiInput = {
  supplierGstin: string;
  supplierName: string;
  supplierAddr: string;
  supplierPlace: string;
  supplierPincode: number;
  supplierStateCode: string;
  recipientGstin: string;
  recipientName: string;
  recipientAddr: string;
  recipientPlace: string;
  recipientPincode: number;
  recipientStateCode: string;
  docType?: "INV" | "CHL" | "BIL" | "BOE" | "OTH";
  docNo: string;
  docDate: string;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalValue: number;
  transMode: "1" | "2" | "3" | "4";
  vehicleNo?: string;
  transDocNo?: string;
  transporterId?: string;
  transporterName?: string;
  distance?: number;
  items: EwayApiLine[];
};

function nicQtyUnit(raw: string | undefined) {
  const u = String(raw || "").trim().toUpperCase();
  if (["KGS", "KG"].includes(u)) return "KGS";
  if (["MTR", "M", "METER"].includes(u)) return "MTR";
  if (["LTR", "L", "LITRE"].includes(u)) return "LTR";
  if (u === "BOX" || u === "BAG" || u === "SET") return u;
  return "NOS";
}

/**
 * Flat body for the e-Way API action GENEWAYBILL.
 * Used only when the invoice has no IRN. An invoiced IRN must use buildEwayByIrnPayload.
 */
export function buildEwayApiPayload(i: EwayApiInput) {
  const fromState = Number(i.supplierStateCode) || 0;
  const toState = Number(i.recipientStateCode) || 0;
  return {
    supplyType: "O",
    subSupplyType: "1",
    subSupplyDesc: "",
    docType: i.docType || "INV",
    docNo: i.docNo,
    docDate: i.docDate,
    fromGstin: i.supplierGstin,
    fromTrdName: i.supplierName,
    fromAddr1: (i.supplierAddr || i.supplierPlace || "Address").slice(0, 120),
    fromAddr2: "",
    fromPlace: (i.supplierPlace || "City").slice(0, 50),
    fromPincode: i.supplierPincode || 0,
    actFromStateCode: fromState,
    fromStateCode: fromState,
    toGstin: i.recipientGstin || "URP",
    toTrdName: i.recipientName,
    toAddr1: (i.recipientAddr || i.recipientPlace || "Address").slice(0, 120),
    toAddr2: "",
    toPlace: (i.recipientPlace || "City").slice(0, 50),
    toPincode: i.recipientPincode || 0,
    actToStateCode: toState,
    toStateCode: toState,
    transactionType: 1,
    otherValue: 0,
    totalValue: round2(i.taxableValue),
    cgstValue: round2(i.cgst),
    sgstValue: round2(i.sgst),
    igstValue: round2(i.igst),
    cessValue: 0,
    cessNonAdvolValue: 0,
    totInvValue: round2(i.totalValue),
    transporterId: (i.transporterId || "").toUpperCase(),
    transporterName: i.transporterName || "",
    transDocNo: i.transDocNo || "",
    transMode: i.transMode,
    transDistance: String(i.distance ?? 0),
    transDocDate: "",
    vehicleNo: (i.vehicleNo || "").toUpperCase().replace(/\s+/g, ""),
    vehicleType: "R",
    itemList: i.items.map((it) => ({
      productName: it.desc.slice(0, 100),
      productDesc: it.desc.slice(0, 100),
      hsnCode: Number(String(it.hsn).replace(/\D/g, "").slice(0, 8)) || 0,
      quantity: it.qty,
      qtyUnit: nicQtyUnit(it.unit),
      taxableAmount: round2(it.taxable),
      sgstRate: i.igst > 0 ? 0 : it.gstPercent / 2,
      cgstRate: i.igst > 0 ? 0 : it.gstPercent / 2,
      igstRate: i.igst > 0 ? it.gstPercent : 0,
      cessRate: 0,
      cessNonadvol: 0,
    })),
  };
}

/** Body for IRP "generate e-Way by IRN". Distance 0 asks NIC for the pin-to-pin distance. */
export function buildEwayByIrnPayload(opts: {
  irn: string;
  distance?: number;
  transMode?: "1" | "2" | "3" | "4";
  vehicleNo?: string;
  transporterId?: string;
  transporterName?: string;
  transDocNo?: string;
}) {
  const body: Record<string, unknown> = {
    Irn: opts.irn,
    Distance: Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : 0,
    TransMode: opts.transMode || "1",
  };
  const veh = (opts.vehicleNo || "").toUpperCase().replace(/\s+/g, "");
  if (veh) {
    body.VehNo = veh;
    body.VehType = "R";
  }
  const tid = (opts.transporterId || "").toUpperCase();
  if (tid) body.TransId = tid;
  if (opts.transporterName) body.TransName = opts.transporterName;
  if (opts.transDocNo) body.TransDocNo = opts.transDocNo;
  return body;
}

/** Basic HSN length check (Tally 7.1 validates HSN/SAC — we mirror simply). */
export function validateHsn(hsn: string): { ok: boolean; tip: string } {
  const d = String(hsn || "").replace(/\D/g, "");
  if (!d) return { ok: false, tip: "HSN/SAC missing — CA will reject GSTR-1 for this line" };
  if (![4, 6, 8].includes(d.length)) {
    return { ok: false, tip: `HSN ${d} should be 4/6/8 digits (GST rule)` };
  }
  return { ok: true, tip: "HSN looks valid" };
}
