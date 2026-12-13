"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { inrExact } from "@/lib/format";

type JournalLine = { account: string; debit: number; credit: number };
type Doc = {
  id: string;
  kind: string;
  number: string;
  party: string;
  date: string;
  amount: number;
  journal: JournalLine[];
};

const PERIODS = ["weekly", "monthly", "quarterly", "yearly"] as const;

export default function BooksPage() {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>("monthly");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [profit, setProfit] = useState<{ taxable: number; cogs: number; gross: number } | null>(null);
  const [accounts, setAccounts] = useState<JournalLine[]>([]);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [balanced, setBalanced] = useState(true);

  async function load() {
    const res = await fetch(`/api/books?period=${period}`);
    const data = await res.json();
    if (!data.ok) {
      setError(data.error || "Failed to load");
      return;
    }
    setError(null);
    setAccounts(data.accounts || []);
    setDocuments(data.documents || []);
    setBalanced(data.balanced !== false);
    const profitRes = await fetch("/api/inventory", { credentials: "include" }).then((r) => r.json()).catch(() => null);
    if (profitRes?.ok && profitRes.profit) setProfit(profitRes.profit);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);

  function download(kind: "sales" | "zoho") {
    setNote(
      kind === "sales"
        ? `Downloading ${period} sales CSV (DATE · INV · COMPANY · GST · TAXABLE · CGST · SGST · IGST · TOTAL)…`
        : `Downloading ${period} Zoho Books CSV…`
    );
    window.location.href = `/api/books?export=${kind}&period=${period}`;
  }

  return (
    <AppShell
      title="Books"
      subtitle="Every sales bill, credit note, purchase, supplier payment, and stock change posts to the same accounts. Debits match credits."
    >
      <div className="mb-6 flex flex-wrap items-center gap-2">
        {PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPeriod(p)}
            className={`rounded-full px-4 py-2 text-sm font-semibold capitalize ${
              period === p ? "bg-[var(--brand)] text-white" : "border border-[var(--line)] bg-white"
            }`}
          >
            {p}
          </button>
        ))}
      </div>

      {profit && (
        <p className="mb-4 text-sm text-[var(--muted)]">
          This month, sales before tax {inrExact(profit.taxable)} minus what those goods cost {inrExact(profit.cogs)} leaves a gross profit of {inrExact(profit.gross)}.
        </p>
      )}

      <section className="surface-card mb-6 overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
          <h2 className="font-semibold">Accounts for this {period.replace("ly", "")}</h2>
          <span className={`text-xs font-semibold ${balanced ? "text-emerald-800" : "text-red-700"}`}>
            {balanced ? "Debits equal credits" : "Out of balance"}
          </span>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2">Account</th>
              <th className="px-4 py-2 text-right">Debit</th>
              <th className="px-4 py-2 text-right">Credit</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => (
              <tr key={a.account} className="border-t border-[var(--line)]">
                <td className="px-4 py-2">{a.account}</td>
                <td className="px-4 py-2 text-right font-mono">{a.debit ? inrExact(a.debit) : ""}</td>
                <td className="px-4 py-2 text-right font-mono">{a.credit ? inrExact(a.credit) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="mb-8 flex flex-wrap gap-3 rounded-2xl border border-[var(--line)] bg-white p-5">
        <button
          type="button"
          onClick={() => download("sales")}
          className="rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white"
        >
          Download sales CSV ({period})
        </button>
        <button
          type="button"
          onClick={() => download("zoho")}
          className="rounded-full border border-[var(--line)] px-5 py-2.5 text-sm font-semibold"
        >
          Download Zoho CSV ({period})
        </button>
        <p className="w-full text-xs text-[var(--muted)]">
          Sales CSV matches your Excel register style (Design Comprint): one row per invoice for the
          selected period — not per single bill.
        </p>
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      {note && <p className="mb-4 text-sm text-[var(--ok)]">{note}</p>}

      <div className="mb-8 space-y-3">
        <p className="text-sm font-semibold text-[var(--muted)]">
          {documents.length} document{documents.length === 1 ? "" : "s"} posted this {period.replace("ly", "")}
        </p>
        {documents.map((d) => (
          <section key={`${d.kind}-${d.id}`} className="rounded-2xl border border-[var(--line)] bg-white p-4">
            <p className="text-sm font-semibold">{d.kind} · {d.number}</p>
            <p className="text-xs text-[var(--muted)]">{d.date}{d.party ? ` · ${d.party}` : ""} · {inrExact(d.amount)}</p>
            <ul className="mt-2 space-y-1 text-xs text-[var(--muted)]">
              {d.journal.map((j, i) => (
                <li key={`${j.account}-${i}`} className="flex justify-between border-t border-[var(--line)] pt-1">
                  <span>{j.account}</span>
                  <span className="font-mono">{j.debit ? `Dr ${inrExact(j.debit)}` : `Cr ${inrExact(j.credit)}`}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

    </AppShell>
  );
}
