/**
 * Turns a pasted sheet or an Excel file into shop items.
 * Excel copies with tabs. Indian prices use commas (1,400). Vyapar and Zoho
 * put the item name in different columns, so headers are matched by meaning.
 */
import { strFromU8, unzipSync } from "fflate";

export type ParsedItem = {
  name: string;
  hsn?: string;
  sale?: number;
  purchase?: number;
  stock?: number;
  unit?: string;
  gst?: number;
  supplier?: string;
  reorder?: number;
  track?: boolean;
};

const NAME_HEADERS = ["name", "item", "item name", "product", "product name", "stock item", "stock item name", "particular", "particulars", "description", "item description"];
const HSN_HEADERS = ["hsn", "hsn code", "hsn/sac", "hsn sac", "sac", "sac code"];
const SALE_HEADERS = ["sale", "sale price", "selling price", "selling rate", "sales price", "sales rate", "rate", "mrp", "default rate"];
const BUY_HEADERS = ["purchase", "purchase price", "purchase rate", "cost", "cost price", "buying price", "buy price"];
const STOCK_HEADERS = ["stock", "stock qty", "stock quantity", "current stock", "opening stock", "opening qty", "stock on hand", "qty", "quantity", "balance"];
const UNIT_HEADERS = ["unit", "uom", "unit of measure", "units"];
const GST_HEADERS = ["gst", "gst %", "gst%", "gst percent", "gst rate", "tax", "tax %", "tax%", "tax rate", "tax percentage", "igst"];
const SUPPLIER_HEADERS = ["supplier", "vendor", "party", "supplier name"];
const REORDER_HEADERS = ["reorder", "reorder level", "reorder qty", "min stock", "minimum stock", "low stock"];

export type SheetParse = {
  items: ParsedItem[];
  skipped: string[];
};

export function parseMoney(raw: string): number {
  let s = String(raw || "")
    .replace(/₹/g, "")
    .replace(/\brs\.?\b/gi, "")
    .replace(/\binr\b/gi, "")
    .replace(/%/g, "")
    .trim();
  if (!s || s === "-" || s === "—") return 0;
  s = s.replace(/\s/g, "");
  if (/^\d{1,3}(,\d{2,3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export function parseGst(raw: string): number {
  const n = parseMoney(raw);
  if (n > 0 && n < 1) return Math.round(n * 10000) / 100;
  return n;
}

function cleanHeader(h: string) {
  return h
    .toLowerCase()
    .replace(/^\uFEFF/, "")
    .replace(/[.*_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function detectDelim(line: string): "\t" | ";" | "," {
  if (line.includes("\t")) return "\t";
  const semis = (line.match(/;/g) || []).length;
  const commas = (line.match(/,/g) || []).length;
  if (semis > commas) return ";";
  return ",";
}

/** Quote-aware split. A comma inside "Rice, premium" stays in the name. */
export function splitRow(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
      continue;
    }
    if (!quoted && ch === delim) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function headerIndex(headers: string[], aliases: string[]) {
  return headers.findIndex((h) => aliases.includes(cleanHeader(h)));
}

function isHeaderRow(cells: string[]) {
  const known = cells.filter((c) => {
    const h = cleanHeader(c);
    return (
      NAME_HEADERS.includes(h) ||
      HSN_HEADERS.includes(h) ||
      SALE_HEADERS.includes(h) ||
      BUY_HEADERS.includes(h) ||
      STOCK_HEADERS.includes(h)
    );
  });
  return known.length >= 2 || NAME_HEADERS.includes(cleanHeader(cells[0] || ""));
}

function cell(cols: string[], index: number) {
  if (index < 0) return "";
  return cols[index] || "";
}

function rowToItem(cols: string[], map: Record<string, number>, positional: boolean): ParsedItem | null {
  const name = (positional ? cols[0] : cell(cols, map.name)).replace(/\s+/g, " ").trim();
  if (!name) return null;
  if (NAME_HEADERS.includes(cleanHeader(name)) && cols.length > 1) return null;
  const take = (index: number, raw: string) => (index >= 0 || positional) && raw.trim() !== "";
  const hsnRaw = positional ? cols[1] || "" : cell(cols, map.hsn);
  const saleRaw = positional ? cols[2] || "" : cell(cols, map.sale);
  const buyRaw = positional ? cols[3] || "" : cell(cols, map.purchase);
  const stockRaw = positional ? cols[4] || "" : cell(cols, map.stock);
  const unitRaw = positional ? cols[5] || "" : cell(cols, map.unit);
  const gstRaw = positional ? cols[6] || "" : cell(cols, map.gst);
  const supplierRaw = positional ? cols[7] || "" : cell(cols, map.supplier);
  const reorderRaw = positional ? cols[8] || "" : cell(cols, map.reorder);
  const item: ParsedItem = { name: name.slice(0, 120), track: true };
  if (take(positional ? 1 : map.hsn, hsnRaw)) item.hsn = hsnRaw.replace(/\D/g, "").slice(0, 8);
  if (take(positional ? 2 : map.sale, saleRaw)) item.sale = parseMoney(saleRaw);
  if (take(positional ? 3 : map.purchase, buyRaw)) item.purchase = parseMoney(buyRaw);
  if (take(positional ? 4 : map.stock, stockRaw)) item.stock = parseMoney(stockRaw);
  if (take(positional ? 5 : map.unit, unitRaw)) item.unit = unitRaw.slice(0, 16);
  if (take(positional ? 6 : map.gst, gstRaw)) item.gst = parseGst(gstRaw);
  if (take(positional ? 7 : map.supplier, supplierRaw)) item.supplier = supplierRaw.slice(0, 120);
  if (take(positional ? 8 : map.reorder, reorderRaw)) item.reorder = Math.max(0, parseMoney(reorderRaw));
  return item;
}

export function parseShopSheet(text: string): SheetParse {
  const lines = String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const skipped: string[] = [];
  if (!lines.length) return { items: [], skipped: ["The sheet is empty."] };

  const delim = detectDelim(lines[0]);
  const table = lines.map((l) => splitRow(l, delim));
  const header = isHeaderRow(table[0]);
  const headers = header ? table[0] : [];
  const map = {
    name: headerIndex(headers, NAME_HEADERS),
    hsn: headerIndex(headers, HSN_HEADERS),
    sale: headerIndex(headers, SALE_HEADERS),
    purchase: headerIndex(headers, BUY_HEADERS),
    stock: headerIndex(headers, STOCK_HEADERS),
    unit: headerIndex(headers, UNIT_HEADERS),
    gst: headerIndex(headers, GST_HEADERS),
    supplier: headerIndex(headers, SUPPLIER_HEADERS),
    reorder: headerIndex(headers, REORDER_HEADERS),
  };
  const positional = !header || map.name < 0;
  const body = header ? table.slice(1) : table;
  const items: ParsedItem[] = [];
  body.forEach((cols, i) => {
    if (cols.every((c) => !c)) return;
    const item = rowToItem(cols, map, positional);
    if (!item) {
      skipped.push(`Row ${i + (header ? 2 : 1)} has no item name.`);
      return;
    }
    items.push(item);
  });
  return { items, skipped };
}

function xmlText(block: string) {
  return [...block.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
    .map((m) =>
      m[1]
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
    )
    .join("");
}

function colIndex(ref: string) {
  const letters = ref.replace(/[0-9]/g, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** First worksheet of an .xlsx file, then the same header rules as a pasted sheet. */
export function parseXlsx(bytes: Uint8Array): SheetParse {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    return { items: [], skipped: ["That Excel file could not be opened. Save it as .xlsx or CSV."] };
  }
  const sharedKey = Object.keys(files).find((k) => k.replace(/\\/g, "/").endsWith("xl/sharedStrings.xml"));
  const shared: string[] = [];
  if (sharedKey) {
    const xml = strFromU8(files[sharedKey]);
    for (const si of xml.match(/<si[\s\S]*?<\/si>/g) || []) shared.push(xmlText(si));
  }
  const sheetKey = Object.keys(files).find((k) => /xl\/worksheets\/sheet\d+\.xml$/i.test(k.replace(/\\/g, "/")));
  if (!sheetKey) return { items: [], skipped: ["No sheet was found in that Excel file."] };
  const xml = strFromU8(files[sheetKey]);
  const grid = new Map<number, string[]>();
  for (const rowXml of xml.match(/<row[\s\S]*?<\/row>/g) || []) {
    const rowNum = Number(rowXml.match(/\br="(\d+)"/)?.[1] || 0);
    if (!rowNum) continue;
    const cols: string[] = [];
    for (const cell of rowXml.match(/<c\b[\s\S]*?(?:\/>|<\/c>)/g) || []) {
      const ref = cell.match(/\br="([A-Z]+\d+)"/i)?.[1] || "";
      const idx = colIndex(ref);
      if (idx < 0) continue;
      const kind = cell.match(/\bt="([^"]+)"/)?.[1] || "";
      const v = cell.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? "";
      let text = v;
      if (kind === "s") text = shared[Number(v)] || "";
      else if (kind === "inlineStr") text = xmlText(cell);
      while (cols.length <= idx) cols.push("");
      cols[idx] = text;
    }
    grid.set(rowNum, cols);
  }
  const rows = [...grid.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, cols]) => cols.join("\t"));
  return parseShopSheet(rows.join("\n"));
}
