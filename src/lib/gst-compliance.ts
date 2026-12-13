/**
 * GST compliance helpers: GSTIN checksum + optional live lookup, GSTR-1 JSON, e-Invoice payload.
 */
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Official GSTIN checksum (mod-36). */
export function isValidGstinChecksum(gstin: string): boolean {
  const g = (gstin || "").toUpperCase().trim();
  if (!GSTIN_RE.test(g)) return false;
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const cp = chars.indexOf(g[i]);
    const wt = i % 2 === 0 ? 1 : 2;
    const prod = cp * wt;
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  const check = (36 - (sum % 36)) % 36;
  return chars[check] === g[14];
}

export type GstinLookup = {
  gstin: string;
  validFormat: boolean;
  validChecksum: boolean;
  legalName?: string | null;
  tradeName?: string | null;
  status?: string | null;
  state?: string | null;
  source: "checksum" | "live" | "none";
  error?: string;
};

export async function lookupGstin(gstin: string): Promise<GstinLookup> {
  const g = (gstin || "").toUpperCase().trim();
  const validFormat = GSTIN_RE.test(g);
  const validChecksum = validFormat && isValidGstinChecksum(g);
  if (!validFormat) {
    return { gstin: g, validFormat: false, validChecksum: false, source: "none", error: "Invalid GSTIN format" };
  }
  if (!validChecksum) {
    return { gstin: g, validFormat: true, validChecksum: false, source: "checksum", error: "Checksum failed" };
  }

  // Optional live provider (e.g. GST Zen / custom proxy). Never call unpaid scrapers by default.
  const endpoint = process.env.GSTIN_LOOKUP_URL; // e.g. https://api.example.com/gstin/{gstin}
  const key = process.env.GSTIN_LOOKUP_KEY;
  if (endpoint) {
    try {
      const url = endpoint.replace("{gstin}", encodeURIComponent(g));
      const res = await fetch(url, {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const d = (await res.json()) as Record<string, unknown>;
        return {
          gstin: g,
          validFormat: true,
          validChecksum: true,
          legalName: String(d.legalName || d.lgnm || d.name || "") || null,
          tradeName: String(d.tradeName || d.tradeNam || "") || null,
          status: String(d.status || d.sts || "") || null,
          state: String(d.state || d.stj || "") || null,
          source: "live",
        };
      }
    } catch (e) {
      return {
        gstin: g,
        validFormat: true,
        validChecksum: true,
        source: "checksum",
        error: e instanceof Error ? e.message : "Live lookup failed",
      };
    }
  }

  return { gstin: g, validFormat: true, validChecksum: true, source: "checksum" };
}

type InvForGstr = {
  number: string;
  issue_date: string;
  customer_gstin: string | null;
  customer_name: string;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;
  place_of_supply?: string | null;
  doc_type?: string | null;
  irn?: string | null;
  lines?: Array<{ hsn: string; taxable: number; gstPercent: number; cgst: number; sgst: number; igst: number }>;
};

/** GSTR-1 style JSON for the CA. Not a portal-upload file — verify before filing. */
export function buildGstr1Json(opts: {
  gstin: string;
  fp: string; // MMYYYY
  invoices: InvForGstr[];
}) {
  const sellerState = opts.gstin.slice(0, 2);
  const b2bMap = new Map<string, InvForGstr[]>();
  const b2cl: InvForGstr[] = [];
  const b2csBuckets = new Map<string, { pos: string; rt: number; txval: number; camt: number; samt: number; iamt: number }>();
  const cdnrMap = new Map<string, InvForGstr[]>();
  const hsnMap = new Map<
    string,
    { hsn_sc: string; desc: string; uqc: string; qty: number; rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number; typ: "B2B" | "B2C" }
  >();

  for (const inv of opts.invoices) {
    const g = (inv.customer_gstin || "").toUpperCase();
    const doc = String(inv.doc_type || "INV").toUpperCase();
    const pos = (inv.place_of_supply || (g && GSTIN_RE.test(g) ? g.slice(0, 2) : sellerState)).padStart(2, "0");
    const invWithPos = { ...inv, place_of_supply: pos };

    if (doc === "CRN" || doc === "DBN") {
      if (g && GSTIN_RE.test(g)) {
        const arr = cdnrMap.get(g) || [];
        arr.push(invWithPos);
        cdnrMap.set(g, arr);
      }
    } else if (g && GSTIN_RE.test(g)) {
      const arr = b2bMap.get(g) || [];
      arr.push(invWithPos);
      b2bMap.set(g, arr);
    } else if (Number(inv.igst_amount) > 0 && Number(inv.total_amount) > 250000) {
      b2cl.push(invWithPos);
    } else {
      const rt = guessRate(inv);
      const key = `${pos}|${rt}|${Number(inv.igst_amount) > 0 ? "INTER" : "INTRA"}`;
      const cur = b2csBuckets.get(key) || {
        pos,
        rt,
        txval: 0,
        camt: 0,
        samt: 0,
        iamt: 0,
      };
      cur.txval += inv.taxable_amount;
      cur.camt += inv.cgst_amount;
      cur.samt += inv.sgst_amount;
      cur.iamt += inv.igst_amount;
      b2csBuckets.set(key, cur);
    }

    const typ: "B2B" | "B2C" = g && GSTIN_RE.test(g) ? "B2B" : "B2C";
    for (const line of inv.lines || []) {
      const hsn = String(line.hsn || "").replace(/\D/g, "");
      if (!hsn) continue;
      const key = `${typ}|${hsn}|${line.gstPercent}`;
      const cur = hsnMap.get(key) || {
        hsn_sc: hsn,
        desc: "",
        uqc: "NOS",
        qty: 0,
        rt: line.gstPercent,
        txval: 0,
        iamt: 0,
        camt: 0,
        samt: 0,
        csamt: 0,
        typ,
      };
      cur.txval += line.taxable;
      cur.iamt += line.igst;
      cur.camt += line.cgst;
      cur.samt += line.sgst;
      hsnMap.set(key, cur);
    }
  }

  const mapInv = (i: InvForGstr) => ({
    inum: i.number,
    idt: formatIdt(i.issue_date),
    val: round2(i.total_amount),
    pos: (i.place_of_supply || sellerState).padStart(2, "0"),
    rchrg: "N",
    inv_typ: "R",
    ...(i.irn ? { irn: i.irn } : {}),
    itms: [
      {
        num: 1,
        itm_det: {
          txval: round2(i.taxable_amount),
          rt: guessRate(i),
          camt: round2(i.cgst_amount),
          samt: round2(i.sgst_amount),
          iamt: round2(i.igst_amount),
          csamt: 0,
        },
      },
    ],
  });

  const b2b = [...b2bMap.entries()].map(([ctin, invs]) => ({
    ctin,
    inv: invs.map(mapInv),
  }));

  const cdnr = [...cdnrMap.entries()].map(([ctin, invs]) => ({
    ctin,
    nt: invs.map((i) => ({
      ntty: String(i.doc_type || "").toUpperCase() === "DBN" ? "D" : "C",
      nt_num: i.number,
      nt_dt: formatIdt(i.issue_date),
      val: round2(i.total_amount),
      pos: (i.place_of_supply || ctin.slice(0, 2)).padStart(2, "0"),
      rchrg: "N",
      inv_typ: "R",
      ...(i.irn ? { irn: i.irn } : {}),
      itms: [
        {
          num: 1,
          itm_det: {
            txval: round2(i.taxable_amount),
            rt: guessRate(i),
            camt: round2(i.cgst_amount),
            samt: round2(i.sgst_amount),
            iamt: round2(i.igst_amount),
            csamt: 0,
          },
        },
      ],
    })),
  }));

  const b2cs = [...b2csBuckets.values()].map((b) => ({
    sply_ty: b.iamt > 0 ? "INTER" : "INTRA",
    rt: b.rt,
    typ: "OE",
    pos: b.pos,
    txval: round2(b.txval),
    camt: round2(b.camt),
    samt: round2(b.samt),
    iamt: round2(b.iamt),
  }));

  const docStats = {
    inv: opts.invoices.filter((i) => !["CRN", "DBN"].includes(String(i.doc_type || "").toUpperCase())).length,
    crn: opts.invoices.filter((i) => String(i.doc_type || "").toUpperCase() === "CRN").length,
    dbn: opts.invoices.filter((i) => String(i.doc_type || "").toUpperCase() === "DBN").length,
  };

  return {
    gstin: opts.gstin,
    fp: opts.fp,
    version: "Quill-1.1",
    hash: "computed-offline",
    b2b,
    b2cl: b2cl.map((i) => ({
      inum: i.number,
      idt: formatIdt(i.issue_date),
      val: round2(i.total_amount),
      pos: (i.place_of_supply || sellerState).padStart(2, "0"),
      itms: [
        {
          num: 1,
          itm_det: {
            txval: round2(i.taxable_amount),
            rt: guessRate(i),
            iamt: round2(i.igst_amount),
            csamt: 0,
          },
        },
      ],
    })),
    b2cs,
    cdnr,
    hsn: {
      data: [...hsnMap.values()].map((h) => ({
        ...h,
        txval: round2(h.txval),
        iamt: round2(h.iamt),
        camt: round2(h.camt),
        samt: round2(h.samt),
      })),
    },
    doc_issue: [
      { doc_typ: "Invoices for outward supply", num: docStats.inv },
      { doc_typ: "Credit Note", num: docStats.crn },
      { doc_typ: "Debit Note", num: docStats.dbn },
    ],
    meta: {
      generatedAt: new Date().toISOString(),
      invoiceCount: opts.invoices.length,
      note: "CA handoff file. e-Invoiced B2B rows also auto-fill on gst.gov.in about T+2. Verify before portal upload — this is not a GSTN-signed return.",
    },
  };
}

function formatIdt(iso: string) {
  const s = String(iso).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s;
}

function round2(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function guessRate(i: InvForGstr) {
  if (!i.taxable_amount) return 0;
  const tax = i.cgst_amount + i.sgst_amount + i.igst_amount;
  return round2((tax / i.taxable_amount) * 100);
}

export type EinvoiceDocType = "INV" | "CRN" | "DBN";

export type EinvoiceLineInput = {
  desc: string;
  hsn: string;
  qty: number;
  unit?: string;
  rate: number;
  gstPercent: number;
  /** Taxable value after discount. */
  amount: number;
  discount?: number;
};

export type EinvoiceBuildInput = {
  sellerGstin: string;
  sellerName: string;
  sellerAddr: string;
  sellerLoc: string;
  sellerPin: number;
  sellerStateCode: string;
  sellerPhone?: string;
  buyerGstin: string;
  buyerName: string;
  buyerAddr: string;
  buyerLoc: string;
  buyerPin: number;
  buyerStateCode: string;
  invoiceNumber: string;
  invoiceDate: string; // DD/MM/YYYY
  docType?: EinvoiceDocType;
  items: EinvoiceLineInput[];
  /** Printed invoice total. Difference from the tax sum is sent as round-off. */
  total: number;
  /** When the bill already charged IGST, every line is interstate. */
  igst: number;
  cgst: number;
};

export type EinvoiceBuildResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: string };

const NIC_UNITS: Record<string, string> = {
  NOS: "NOS",
  PCS: "NOS",
  PC: "NOS",
  PIECE: "NOS",
  PIECES: "NOS",
  NO: "NOS",
  NUMBERS: "NOS",
  KG: "KGS",
  KGS: "KGS",
  KILO: "KGS",
  M: "MTR",
  MTR: "MTR",
  METER: "MTR",
  METRE: "MTR",
  BOX: "BOX",
  BAG: "BAG",
  SET: "SET",
  LTR: "LTR",
  L: "LTR",
  LITRE: "LTR",
  LITER: "LTR",
  OTH: "OTH",
};

/** Map a bill unit onto a NIC unit code. Services fall back to OTH. */
export function nicUnit(raw: string | undefined, isService: boolean): string {
  const key = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\.$/, "");
  if (NIC_UNITS[key]) return NIC_UNITS[key];
  return isService ? "OTH" : "NOS";
}

function clip(s: string, max: number) {
  return s.replace(/\s+/g, " ").trim().slice(0, max);
}

function validPin(n: number) {
  return Number.isInteger(n) && n >= 100000 && n <= 999999;
}

/**
 * NIC e-Invoice body, schema 1.1.
 * Returns an error instead of a payload the portal would reject (pin 0, fake HSN, city = full address).
 */
export function buildEinvoicePayload(opts: EinvoiceBuildInput): EinvoiceBuildResult {
  const sellerPin = Number(opts.sellerPin) || 0;
  const buyerPin = Number(opts.buyerPin) || 0;
  if (!validPin(sellerPin)) {
    return { ok: false, error: "Add a 6-digit pincode on the business profile before registering this invoice." };
  }
  if (!validPin(buyerPin)) {
    return { ok: false, error: "Add a 6-digit pincode on the buyer before registering this invoice." };
  }
  const sellerLoc = clip(opts.sellerLoc || "", 50);
  const buyerLoc = clip(opts.buyerLoc || "", 50);
  if (sellerLoc.length < 3) {
    return { ok: false, error: "Add the seller city (not the full address) on the business profile." };
  }
  if (buyerLoc.length < 3) {
    return { ok: false, error: "Add the buyer city on the customer. The portal will not take the full address as the city." };
  }
  const docNo = clip(opts.invoiceNumber || "", 16);
  if (!docNo) return { ok: false, error: "Invoice number is missing." };
  if (clip(opts.invoiceNumber || "", 64) !== docNo) {
    return {
      ok: false,
      error: "The portal accepts an invoice number of up to 16 characters. Shorten this number, then register it.",
    };
  }
  const sellerState = String(opts.sellerStateCode || "").replace(/\D/g, "").padStart(2, "0").slice(-2);
  const buyerState = String(opts.buyerStateCode || "").replace(/\D/g, "").padStart(2, "0").slice(-2);
  if (sellerState.length !== 2 || buyerState.length !== 2) {
    return { ok: false, error: "Seller and buyer each need a 2-digit state code. It is the first two digits of the GSTIN." };
  }
  if (!opts.items.length) return { ok: false, error: "Add at least one line before registering this invoice." };

  const interstate = Number(opts.igst) > 0 && Number(opts.cgst) === 0;
  const itemList = [];
  for (let i = 0; i < opts.items.length; i++) {
    const it = opts.items[i];
    const hsn = String(it.hsn || "").replace(/\D/g, "");
    if (![4, 6, 8].includes(hsn.length)) {
      return {
        ok: false,
        error: `Line ${i + 1} needs an HSN or SAC of 4, 6, or 8 digits. A missing code is not sent as 9997.`,
      };
    }
    const qty = Number(it.qty) || 0;
    if (qty <= 0) return { ok: false, error: `Line ${i + 1} needs a quantity above zero.` };
    const ass = round2(it.amount);
    const discount = round2(Math.max(0, it.discount || 0));
    const tot = round2(ass + discount);
    const rate = Number(it.gstPercent) || 0;
    const isService = hsn.startsWith("99");
    const igstAmt = interstate ? round2((ass * rate) / 100) : 0;
    const half = interstate ? 0 : round2((ass * rate) / 200);
    const cgstAmt = half;
    const sgstAmt = interstate ? 0 : round2((ass * rate) / 100 - half);
    const desc = clip(it.desc || "Item", 300);
    itemList.push({
      SlNo: String(i + 1),
      PrdDesc: desc.length >= 3 ? desc : `Item ${desc}`.slice(0, 300),
      IsServc: isService ? "Y" : "N",
      HsnCd: hsn,
      Qty: qty,
      Unit: nicUnit(it.unit, isService),
      UnitPrice: round2(it.rate),
      TotAmt: tot,
      Discount: discount,
      AssAmt: ass,
      GstRt: rate,
      IgstAmt: igstAmt,
      CgstAmt: cgstAmt,
      SgstAmt: sgstAmt,
      TotItemVal: round2(ass + igstAmt + cgstAmt + sgstAmt),
    });
  }

  const assVal = round2(itemList.reduce((s, it) => s + Number(it.AssAmt), 0));
  const cgstVal = round2(itemList.reduce((s, it) => s + Number(it.CgstAmt), 0));
  const sgstVal = round2(itemList.reduce((s, it) => s + Number(it.SgstAmt), 0));
  const igstVal = round2(itemList.reduce((s, it) => s + Number(it.IgstAmt), 0));
  const computed = round2(assVal + cgstVal + sgstVal + igstVal);
  const rnd = round2(Number(opts.total) - computed);

  const phone = String(opts.sellerPhone || "").replace(/\D/g, "").slice(-10);

  return {
    ok: true,
    payload: {
      Version: "1.1",
      TranDtls: { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" },
      DocDtls: { Typ: opts.docType || "INV", No: docNo, Dt: opts.invoiceDate },
      SellerDtls: {
        Gstin: opts.sellerGstin,
        LglNm: clip(opts.sellerName || "Seller", 100),
        Addr1: clip(opts.sellerAddr || sellerLoc, 100),
        Loc: sellerLoc,
        Pin: sellerPin,
        Stcd: sellerState,
        ...(phone.length === 10 ? { Ph: phone } : {}),
      },
      BuyerDtls: {
        Gstin: opts.buyerGstin,
        LglNm: clip(opts.buyerName || "Buyer", 100),
        Pos: buyerState,
        Addr1: clip(opts.buyerAddr || buyerLoc, 100),
        Loc: buyerLoc,
        Pin: buyerPin,
        Stcd: buyerState,
      },
      ItemList: itemList,
      ValDtls: {
        AssVal: assVal,
        CgstVal: cgstVal,
        SgstVal: sgstVal,
        IgstVal: igstVal,
        Discount: 0,
        OthChrg: 0,
        RndOffAmt: rnd,
        TotInvVal: round2(computed + rnd),
      },
    },
  };
}
