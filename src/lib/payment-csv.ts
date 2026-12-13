/**
 * Parse bank/UPI CSV exports (PhonePe / GPay / common bank statement) and suggest invoice matches.
 * Keep simple: amount + optional name/reference fuzzy match. No ML.
 */
export type CsvTxn = {
  date: string;
  amount: number;
  reference: string;
  counterparty: string;
  raw: string;
};

export type UnpaidBill = {
  id: string;
  number: string;
  customer_name: string;
  balance: number;
  due_date?: string;
};

export type MatchSuggestion = {
  txn: CsvTxn;
  invoiceId: string | null;
  invoiceNumber: string | null;
  confidence: number;
  reason: string;
};

function parseAmount(s: string) {
  const n = Number(String(s).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

/** Split CSV line respecting quotes */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      q = !q;
      continue;
    }
    if (c === "," && !q) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

export function parsePaymentCsv(text: string): CsvTxn[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const iDate = idx(["date", "txn date", "transaction date", "value date"]);
  const iAmt = idx(["credit", "deposit", "amount", "cr"]);
  const iDebit = idx(["debit", "withdrawal", "dr"]);
  const iRef = idx(["ref", "utr", "narration", "description", "particular", "remarks"]);
  const iParty = idx(["name", "party", "from", "payer", "beneficiary"]);

  const txns: CsvTxn[] = [];
  for (const line of lines.slice(1)) {
    const cols = splitCsvLine(line);
    if (cols.length < 2) continue;
    let amount = iAmt >= 0 ? parseAmount(cols[iAmt]) : 0;
    if (!amount && iDebit >= 0) {
      // skip pure debits for collections matching
      continue;
    }
    if (!amount) {
      // try last numeric-looking column
      for (let i = cols.length - 1; i >= 0; i--) {
        const a = parseAmount(cols[i]);
        if (a > 0) {
          amount = a;
          break;
        }
      }
    }
    if (amount < 1) continue;
    const reference = iRef >= 0 ? cols[iRef] : cols.join(" ");
    const counterparty = iParty >= 0 ? cols[iParty] : "";
    const date = iDate >= 0 ? cols[iDate] : "";
    txns.push({ date, amount, reference, counterparty, raw: line });
  }
  return txns;
}

export type StatementRow = {
  date: string;
  amount: number;
  direction: "in" | "out";
  narration: string;
  reference: string;
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** dd/mm/yyyy, dd-mm-yy, yyyy-mm-dd, 21 Oct 2026, 21-Oct-26 → yyyy-mm-dd. Indian statements put the day first. */
export function statementDate(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, " ");
  let y = 0;
  let m = 0;
  let d = 0;
  let hit = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (hit) {
    y = Number(hit[1]);
    m = Number(hit[2]);
    d = Number(hit[3]);
  } else if ((hit = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})/))) {
    d = Number(hit[1]);
    m = Number(hit[2]);
    y = Number(hit[3]);
  } else if ((hit = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ,]+(\d{2,4})/))) {
    d = Number(hit[1]);
    m = MONTHS.indexOf(hit[2].toLowerCase()) + 1;
    y = Number(hit[3]);
  } else {
    return null;
  }
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function money(s: string | undefined) {
  if (!s) return 0;
  const n = Number(String(s).replace(/[₹,\s]/g, "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/**
 * A bank statement export, money in and money out. Finds the header row under any preamble,
 * and reads either separate withdrawal/deposit columns or one amount with a Cr/Dr column or sign.
 */
export function parseStatementCsv(text: string): StatementRow[] {
  const rows = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map(splitCsvLine);
  const words = (cells: string[]) => cells.map((c) => c.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim());
  const headerAt = rows.findIndex((cells) => {
    const w = words(cells);
    return w.some((c) => c.includes("date")) && w.some((c) => /(amount|credit|deposit|debit|withdrawal)/.test(c));
  });
  if (headerAt < 0) return [];
  const head = words(rows[headerAt]);
  const find = (test: (h: string) => boolean) => head.findIndex(test);
  const iDate = find((h) => h.includes("date") && !h.includes("value")) >= 0
    ? find((h) => h.includes("date") && !h.includes("value"))
    : find((h) => h.includes("date"));
  const iIn = find((h) => /^(credit|deposit|cr)( amount)?( amt)?$/.test(h) || h.startsWith("deposit") || h === "credit amount");
  const iOut = find((h) => /^(debit|withdrawal|dr)( amount)?( amt)?$/.test(h) || h.startsWith("withdrawal") || h === "debit amount");
  const iAmount = find((h) => h === "amount" || h === "txn amount" || h === "transaction amount" || h === "amount inr");
  const iType = find((h) => h === "type" || h === "cr dr" || h === "dr cr" || h.includes("credit debit") || h.includes("debit credit"));
  const iNarr = find((h) => /(narration|description|particular|remark|details)/.test(h));
  const iRef = find((h) => /(ref|utr|chq|cheque)/.test(h));

  const out: StatementRow[] = [];
  for (const cells of rows.slice(headerAt + 1)) {
    const date = statementDate(cells[iDate] || "");
    if (!date) continue;
    let amount = 0;
    let direction: "in" | "out" = "in";
    const credit = iIn >= 0 ? money(cells[iIn]) : 0;
    const debit = iOut >= 0 ? money(cells[iOut]) : 0;
    if (credit > 0) {
      amount = credit;
    } else if (debit > 0) {
      amount = debit;
      direction = "out";
    } else if (iAmount >= 0) {
      const signed = money(cells[iAmount]);
      const type = iType >= 0 ? String(cells[iType] || "").toLowerCase() : "";
      amount = Math.abs(signed);
      direction = type.startsWith("d") || (!type && signed < 0) ? "out" : "in";
    }
    amount = Math.round(amount * 100) / 100;
    if (!(amount > 0)) continue;
    out.push({
      date,
      amount,
      direction,
      narration: (iNarr >= 0 ? cells[iNarr] : "").slice(0, 200),
      reference: (iRef >= 0 && iRef !== iNarr ? cells[iRef] : "").slice(0, 80),
    });
  }
  return out;
}

function nameScore(a: string, b: string) {
  const x = a.toLowerCase().replace(/[^a-z0-9]/g, "");
  const y = b.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.75;
  return 0;
}

export function suggestPaymentMatches(txns: CsvTxn[], bills: UnpaidBill[]): MatchSuggestion[] {
  const used = new Set<string>();
  return txns.map((txn) => {
    let best: UnpaidBill | null = null;
    let bestScore = 0;
    let reason = "No close match — pick manually";
    for (const b of bills) {
      if (used.has(b.id)) continue;
      let score = 0;
      const bal = b.balance;
      if (Math.abs(bal - txn.amount) < 0.5) score += 0.7;
      else if (Math.abs(bal - txn.amount) / Math.max(bal, 1) < 0.02) score += 0.55;
      else if (txn.amount > 0 && bal > 0 && txn.amount <= bal + 1) score += 0.15;
      const ns = nameScore(txn.counterparty || txn.reference, b.customer_name);
      score += ns * 0.3;
      if (txn.reference.toLowerCase().includes(b.number.toLowerCase())) score += 0.25;
      if (score > bestScore) {
        bestScore = score;
        best = b;
        reason =
          Math.abs(bal - txn.amount) < 0.5
            ? `Amount matches ${b.number}`
            : ns > 0.5
              ? `Name + amount near ${b.number}`
              : `Possible ${b.number}`;
      }
    }
    if (best && bestScore >= 0.55) used.add(best.id);
    return {
      txn,
      invoiceId: best && bestScore >= 0.55 ? best.id : null,
      invoiceNumber: best && bestScore >= 0.55 ? best.number : null,
      confidence: Math.min(0.99, +bestScore.toFixed(2)),
      reason,
    };
  });
}
