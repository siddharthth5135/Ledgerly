/**
 * Read a supplier's bill (photo or PDF) into fields for a purchase bill.
 * Nothing is saved here: the result fills the bill form and the owner checks it.
 */
import type { PageAnalysis, TItem } from "./bill-analyze";
import { isValidGstinChecksum } from "./gst-compliance";
import { stateFromGstin } from "./gst-states";

export type ScanItem = { id: string; name: string; barcode?: string | null; hsn?: string | null; gst_percent?: string | number | null; unit?: string | null };
export type ScanVendor = { id: string; name: string; gstin?: string | null };

export type ScannedLine = {
  description: string;
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
  gstPercent: number | null;
  amount: number;
  itemId: string | null;
  itemName: string | null;
  match: number;
};

export type ScanResult = {
  method: "pdf-text" | "photo-ocr" | "vision";
  vendor: { name: string; gstin: string; state: string; phone: string; matchedId: string | null; matchedName: string | null };
  billNo: string;
  billDate: string;
  dueDate: string;
  lines: ScannedLine[];
  taxable: number | null;
  tax: number | null;
  total: number | null;
  checks: { label: string; ok: boolean }[];
  rawText: string;
};

const TAX_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
const UNIT_RE = /\b(pcs|pc|nos|no|kg|kgs|g|gm|gms|ltr|lt|l|ml|box|boxes|ctn|carton|cartons|bag|bags|pkt|pack|packs|dozen|doz|mtr|m|set|sets|roll|rolls|bottle|btl|tin|jar|unit|units)\b\.?/i;
const NOT_ITEM = /\b(sub\s*total|total|grand|cgst|sgst|igst|cess|round(ed)?\s*off|discount|taxable|amount in words|balance|received|bank|ifsc|freight|packing|e\.?\s*&\s*o\.?\s*e|terms)\b/i;

function num(raw: string): number | null {
  const s = raw.replace(/[₹,\s]|rs\.?|inr/gi, "").replace(/\/-$/, "");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** Text items on one printed line, left to right. */
function rowsOf(texts: TItem[]): { y: number; cells: TItem[]; text: string }[] {
  const sorted = texts.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: { y: number; cells: TItem[] }[] = [];
  for (const t of sorted) {
    const tol = Math.max(0.55, Math.min(1.2, t.h * 0.45));
    const row = rows.find((r) => Math.abs(r.y - t.y) <= tol);
    if (row) row.cells.push(t);
    else rows.push({ y: t.y, cells: [t] });
  }
  return rows
    .map((r) => {
      const cells = r.cells.sort((a, b) => a.x - b.x);
      return { y: r.y, cells, text: cells.map((c) => c.s).join("  ") };
    })
    .sort((a, b) => a.y - b.y);
}

function words(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 || /\d/.test(w));
}

export function similarity(a: string, b: string) {
  const aw = words(a);
  const bw = words(b);
  const A = new Set(aw);
  const B = new Set(bw);
  if (!A.size || !B.size) return 0;
  const flatA = a.toLowerCase().replace(/[^a-z0-9]/g, "");
  const flatB = b.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (flatA && flatA === flatB) return 1;
  let common = 0;
  for (const w of A) {
    if (B.has(w)) common++;
    else if (!/\d/.test(w) && [...B].some((x) => !/\d/.test(x) && ((x.length > 3 && w.startsWith(x)) || (w.length > 3 && x.startsWith(w))))) common++;
  }
  const dice = (2 * common) / (A.size + B.size);
  const aNums = aw.filter((w) => /^\d+$/.test(w));
  const bNums = bw.filter((w) => /^\d+$/.test(w));
  // "Reorder Oil 75246" must not attach to "Reorder Oil 44285".
  if (aNums.length && bNums.length && aNums.some((n) => !bNums.includes(n))) return Math.min(dice, 0.49);
  const contains = flatA && flatB && (flatA.length > 4 && flatB.length > 4) && (flatA.includes(flatB) || flatB.includes(flatA)) ? 0.9 : 0;
  return Math.max(dice, contains);
}

function matchItem(desc: string, items: ScanItem[]) {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const exact = items.find((item) => norm(item.name) === norm(desc));
  if (exact) return { item: exact, score: 1 };
  const tokens = new Set(words(desc));
  let best: { item: ScanItem; score: number } | null = null;
  let tied = false;
  for (const item of items) {
    let score = similarity(desc, item.name);
    const code = (item.barcode || "").replace(/\s/g, "");
    if (code.length >= 6 && tokens.has(code.toLowerCase())) score = 1;
    if (!best || score > best.score + 1e-9) {
      best = { item, score };
      tied = false;
    } else if (best && Math.abs(score - best.score) <= 1e-9 && score >= 0.72) tied = true;
  }
  if (!best || best.score < 0.72 || tied) return null;
  return best;
}

/** Find qty × rate = amount among the numbers of one row. */
function lineFromRow(cells: { s: string }[]): Omit<ScannedLine, "itemId" | "itemName" | "match"> | null {
  const text = cells.map((c) => c.s).join("  ");
  if (NOT_ITEM.test(text)) return null;
  const tokens: string[] = [];
  const cellOf: number[] = [];
  cells.forEach((c, ci) =>
    c.s.split(/\s+/).filter(Boolean).forEach((t) => {
      tokens.push(t);
      cellOf.push(ci);
    })
  );
  const nums: { v: number; i: number; raw: string }[] = [];
  tokens.forEach((t, i) => {
    const clean = t.replace(/[|:]/g, "");
    if (/%$/.test(clean)) return;
    const v = num(clean);
    if (v != null) nums.push({ v, i, raw: clean });
  });
  if (nums.length < 2) return null;
  let found: { q: (typeof nums)[0]; r: (typeof nums)[0]; a: (typeof nums)[0] } | null = null;
  for (let ai = nums.length - 1; ai >= 2 && !found; ai--) {
    const a = nums[ai];
    if (!(a.v > 0)) continue;
    for (let ri = ai - 1; ri >= 1 && !found; ri--) {
      for (let qi = ri - 1; qi >= 0; qi--) {
        const q = nums[qi];
        const r = nums[ri];
        if (!(q.v > 0 && r.v > 0) || q.v > 100000) continue;
        const prod = q.v * r.v;
        if (Math.abs(prod - a.v) <= Math.max(1, a.v * 0.012)) {
          found = { q, r, a };
          break;
        }
      }
    }
  }
  // Amount column may be printed after tax; also accept q × r with tax added.
  if (!found) return null;
  // The name ends with the last printed cell that has letters; numbers inside that cell ("Parle G 250") stay in the name.
  let lastAlpha = -1;
  for (let i = 0; i < found.q.i; i++) if (/[a-z]{2,}/i.test(tokens[i])) lastAlpha = i;
  if (lastAlpha < 0) return null;
  let end = lastAlpha + 1;
  while (end < found.q.i && cellOf[end] === cellOf[lastAlpha]) end++;
  const descTokens = tokens.slice(0, end).filter((t, i) => i > 0 || !/^\d{1,3}[.)]?$/.test(t));
  const description = descTokens
    .join(" ")
    .replace(/^\d+[.)]?\s+/, "")
    .replace(new RegExp(`\\s+${UNIT_RE.source}$`, "i"), "")
    .replace(/\s{2,}/g, " ")
    .replace(/[|:]+$/g, "")
    .trim();
  if (!/[a-z]{2,}/i.test(description)) return null;
  const hsnTok = nums.find((n) => n.i >= end && /^\d{4,8}$/.test(n.raw) && n !== found!.q && n !== found!.r && n !== found!.a);
  const pct = text.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
  const gst = pct && TAX_RATES.includes(Number(pct[1])) ? Number(pct[1]) : null;
  const unit = (text.slice(text.indexOf(found.q.raw)).match(UNIT_RE)?.[1] || text.match(UNIT_RE)?.[1] || "").toLowerCase();
  return {
    description,
    hsn: hsnTok?.raw || "",
    qty: found.q.v,
    unit,
    rate: found.r.v,
    gstPercent: gst,
    amount: round2(found.a.v),
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDate(d: number, m: number, y: number) {
  const year = y < 100 ? 2000 + y : y;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && year >= 2000 && year <= 2100)) return "";
  return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function findDate(text: string) {
  const near = text.match(/date[^0-9a-z]{0,6}([0-9]{1,2}[\/\-. ][0-9a-z]{1,9}[\/\-. ,]+[0-9]{2,4})/i)?.[1] || text;
  const n = near.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if (n) return isoDate(Number(n[1]), Number(n[2]), Number(n[3]));
  const w = near.match(/\b(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-,]+(\d{2,4})\b/);
  if (w) {
    const m = MONTHS.indexOf(w[2].slice(0, 3).toLowerCase());
    if (m >= 0) return isoDate(Number(w[1]), m + 1, Number(w[3]));
  }
  return "";
}

function amountAfter(rows: { text: string }[], label: RegExp) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i].text;
    if (!label.test(t)) continue;
    const vals = t
      .split(/\s+/)
      .map((x) => (/%$/.test(x) ? null : num(x)))
      .filter((x): x is number => x != null && x > 0);
    if (vals.length) return vals[vals.length - 1];
  }
  return null;
}

function gstinsIn(text: string) {
  const up = text.toUpperCase().replace(/[^A-Z0-9]/g, " ");
  const found = new Set<string>();
  const re = /\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
  for (const m of up.matchAll(re)) found.add(m[0]);
  const squashed = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const m of squashed.matchAll(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/g)) found.add(m[0]);
  return [...found].sort((a, b) => Number(isValidGstinChecksum(b)) - Number(isValidGstinChecksum(a)));
}

function vendorName(rows: { y: number; cells: TItem[]; text: string }[], gstin: string) {
  const skip = /tax invoice|invoice|original|duplicate|triplicate|gstin|gst no|phone|mobile|email|bill to|ship to|buyer|consignee|state|date|page|cash memo|estimate|recipient/i;
  const lineWithGstin = rows.findIndex((r) => gstin && r.text.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(gstin));
  const ms = rows.find((r) => /\bM\/?S\.?\s+/i.test(r.text));
  if (ms) return ms.text.replace(/.*\bM\/?S\.?\s+/i, "").split(/\s{2,}|,/)[0].trim();
  const top = rows.filter((r, i) => (lineWithGstin < 0 ? r.y < 30 : i < lineWithGstin) && /[a-z]{3,}/i.test(r.text) && !skip.test(r.text));
  const pick = top.sort((a, b) => Math.max(...b.cells.map((c) => c.fs)) - Math.max(...a.cells.map((c) => c.fs)))[0];
  return pick ? pick.text.split(/\s{2,}/)[0].trim() : "";
}

export function parsePurchaseText(
  page: Pick<PageAnalysis, "texts" | "text">,
  ctx: { items: ScanItem[]; vendors: ScanVendor[]; ownerGstin?: string | null },
  method: ScanResult["method"]
): ScanResult {
  const rows = rowsOf(page.texts);
  const text = rows.map((r) => r.text).join("\n") || page.text;
  const owner = (ctx.ownerGstin || "").toUpperCase();
  const gstins = gstinsIn(text).filter((g) => g !== owner);
  const gstin = gstins[0] || "";

  const lines: ScannedLine[] = [];
  for (const row of rows) {
    const line = lineFromRow(row.cells);
    if (!line) continue;
    const hit = matchItem(line.description, ctx.items);
    lines.push({
      ...line,
      gstPercent: line.gstPercent ?? (hit?.item.gst_percent != null ? Number(hit.item.gst_percent) : null),
      itemId: hit?.item.id || null,
      itemName: hit?.item.name || null,
      match: hit ? round2(hit.score) : 0,
    });
  }

  const billNo =
    text.match(/(?:invoice|inv|bill)\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-]{0,24})/i)?.[1]?.replace(/[\/\-]+$/, "") || "";
  const billDate = findDate(text);
  const due = text.match(/due\s*date[^0-9]{0,6}([0-9]{1,2}[\/\-.][0-9]{1,2}[\/\-.][0-9]{2,4})/i)?.[1];
  const total = amountAfter(rows, /grand\s*total|net\s*(amount|payable)|invoice\s*(total|value)|total\s*amount|amount\s*payable|\btotal\b/i);
  const taxableRow = amountAfter(rows, /taxable\s*(value|amount)|sub\s*total/i);
  const cgst = amountAfter(rows, /\bcgst\b/i);
  const sgst = amountAfter(rows, /\b(sgst|utgst)\b/i);
  const igst = amountAfter(rows, /\bigst\b/i);
  const tax = igst ?? (cgst != null || sgst != null ? round2((cgst || 0) + (sgst || 0)) : null);

  const byGstin = gstin ? ctx.vendors.find((v) => (v.gstin || "").toUpperCase() === gstin) : undefined;
  const name = vendorName(rows, gstin);
  const byName = !byGstin && name ? ctx.vendors.map((v) => ({ v, s: similarity(name, v.name) })).sort((a, b) => b.s - a.s)[0] : undefined;
  const matched = byGstin || (byName && byName.s >= 0.6 ? byName.v : undefined);

  const linesTaxable = round2(lines.reduce((s, l) => s + l.amount, 0));
  const taxable = taxableRow ?? (lines.length ? linesTaxable : null);
  const checks: ScanResult["checks"] = [];
  if (gstin) checks.push({ label: `Supplier GSTIN ${gstin} ${isValidGstinChecksum(gstin) ? "passes the GST check digit" : "fails the check digit — read it again"}`, ok: isValidGstinChecksum(gstin) });
  if (lines.length && taxable != null) {
    const ok = Math.abs(linesTaxable - taxable) <= Math.max(1, taxable * 0.01);
    checks.push({ label: ok ? "Item lines add up to the bill's taxable value" : `Item lines add up to ${linesTaxable}, the bill says ${taxable}. A line may be missing.`, ok });
  }
  if (taxable != null && tax != null && total != null) {
    const ok = Math.abs(taxable + tax - total) <= 1.5;
    checks.push({ label: ok ? "Taxable value + GST = bill total" : "Taxable value + GST does not equal the total printed", ok });
  }
  const unmatched = lines.filter((l) => !l.itemId).length;
  if (unmatched) checks.push({ label: `${unmatched} line${unmatched === 1 ? "" : "s"} not matched to a shop item — pick the item`, ok: false });

  return {
    method,
    vendor: {
      name: matched?.name || name,
      gstin,
      state: stateFromGstin(gstin),
      phone: text.match(/(?:\+91[\s-]?)?\b[6-9]\d{9}\b/)?.[0] || "",
      matchedId: matched?.id || null,
      matchedName: matched?.name || null,
    },
    billNo,
    billDate,
    dueDate: due ? findDate(`date ${due}`) : "",
    lines,
    taxable,
    tax,
    total,
    checks,
    rawText: text.slice(0, 6000),
  };
}

type VisionBill = {
  vendor?: { name?: string; gstin?: string; phone?: string };
  billNo?: string;
  billDate?: string;
  dueDate?: string;
  lines?: { description?: string; hsn?: string; qty?: number; unit?: string; rate?: number; gstPercent?: number; amount?: number }[];
  taxable?: number;
  tax?: number;
  total?: number;
};

/** With OPENAI_API_KEY set, a vision model reads the photo; the same checks run on its answer. */
export async function visionPurchase(jpeg: Buffer, mime: string): Promise<VisionBill | null> {
  const key = process.env.OPENAI_API_KEY || process.env.LEDGERLY_VISION_KEY || "";
  if (!key || jpeg.length > 6_000_000) return null;
  const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.LEDGERLY_VISION_MODEL || process.env.OPENAI_VISION_MODEL || "gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        max_tokens: 3000,
        messages: [
          { role: "system", content: "You copy values from an Indian GST purchase bill. Copy exactly what is printed. Never guess a value that is not visible; use an empty string or null." },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: 'Return JSON: {"vendor":{"name":"seller name","gstin":"","phone":""},"billNo":"","billDate":"YYYY-MM-DD","dueDate":"YYYY-MM-DD or empty","lines":[{"description":"","hsn":"","qty":0,"unit":"","rate":0,"gstPercent":0,"amount":0}],"taxable":0,"tax":0,"total":0}. The vendor is the SELLER who issued the bill, not the buyer. amount is the line value before tax.',
              },
              { type: "image_url", image_url: { url: `data:${mime};base64,${jpeg.toString("base64")}`, detail: "high" } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(55_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return JSON.parse(data.choices?.[0]?.message?.content || "null") as VisionBill | null;
  } catch {
    return null;
  }
}

export function fromVision(v: VisionBill, ctx: { items: ScanItem[]; vendors: ScanVendor[] }, rawText: string): ScanResult {
  const gstin = String(v.vendor?.gstin || "").toUpperCase().replace(/\s/g, "");
  const lines: ScannedLine[] = (v.lines || [])
    .filter((l) => l.description && Number(l.qty) > 0)
    .map((l) => {
      const hit = matchItem(String(l.description), ctx.items);
      const qty = Number(l.qty);
      const rate = Number(l.rate) || (Number(l.amount) && qty ? round2(Number(l.amount) / qty) : 0);
      return {
        description: String(l.description),
        hsn: String(l.hsn || ""),
        qty,
        unit: String(l.unit || ""),
        rate,
        gstPercent: l.gstPercent != null && TAX_RATES.includes(Number(l.gstPercent)) ? Number(l.gstPercent) : null,
        amount: round2(Number(l.amount) || qty * rate),
        itemId: hit?.item.id || null,
        itemName: hit?.item.name || null,
        match: hit ? round2(hit.score) : 0,
      };
    });
  const page = { texts: [] as TItem[], text: rawText };
  const base = parsePurchaseText(page, { ...ctx, ownerGstin: null }, "vision");
  const matched = (gstin && ctx.vendors.find((v2) => (v2.gstin || "").toUpperCase() === gstin)) || undefined;
  const result: ScanResult = {
    ...base,
    method: "vision",
    vendor: {
      name: matched?.name || String(v.vendor?.name || ""),
      gstin,
      state: stateFromGstin(gstin),
      phone: String(v.vendor?.phone || ""),
      matchedId: matched?.id || null,
      matchedName: matched?.name || null,
    },
    billNo: String(v.billNo || ""),
    billDate: /^\d{4}-\d{2}-\d{2}$/.test(String(v.billDate)) ? String(v.billDate) : "",
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(v.dueDate)) ? String(v.dueDate) : "",
    lines,
    taxable: v.taxable ?? null,
    tax: v.tax ?? null,
    total: v.total ?? null,
    checks: [],
  };
  const sum = round2(lines.reduce((s, l) => s + l.amount, 0));
  if (result.taxable != null) result.checks.push({ label: Math.abs(sum - result.taxable) <= 1 ? "Item lines add up to the bill's taxable value" : `Item lines add up to ${sum}, the bill says ${result.taxable}`, ok: Math.abs(sum - result.taxable) <= 1 });
  if (gstin) result.checks.push({ label: `Supplier GSTIN ${gstin} ${isValidGstinChecksum(gstin) ? "passes the GST check digit" : "fails the check digit — read it again"}`, ok: isValidGstinChecksum(gstin) });
  const unmatched = lines.filter((l) => !l.itemId).length;
  if (unmatched) result.checks.push({ label: `${unmatched} line${unmatched === 1 ? "" : "s"} not matched to a shop item — pick the item`, ok: false });
  return result;
}
