"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { Alert, Badge } from "@/components/shop/ui";

type EventRow = { at: string; actor: string | null; kind: string; summary: string };

const KINDS = ["all", "invoice", "payment", "bank", "purchase", "quote", "challan", "time"];

export default function EventsPage() {
  const [rows, setRows] = useState<EventRow[]>([]);
  const [kind, setKind] = useState("all");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/operations?view=events", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => { if (!d.ok) setErr(d.error || "Could not load"); else setRows(d.events || []); });
  }, []);

  const shown = rows.filter((r) => kind === "all" || r.kind === kind);

  return (
    <AppShell title="All events" subtitle="Who did what, and the bills, purchases, quotes, challans, payments, and time entries already on the books. This list is not edited.">
      {err && <div className="mb-3"><Alert tone="error">{err}</Alert></div>}
      <div className="mb-4 flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)} className={`rounded-full px-3 py-1.5 text-sm font-semibold capitalize ${kind === k ? "bg-[var(--brand)] text-white" : "border border-[var(--line)] bg-white"}`}>{k}</button>
        ))}
      </div>
      <div className="surface-card p-4">
        <ul className="divide-y divide-[var(--line)] text-sm">
          {shown.map((r, i) => (
            <li key={`${r.at}-${i}`} className="flex flex-wrap items-start justify-between gap-2 py-2">
              <span><Badge>{r.kind}</Badge> <span className="ml-2">{r.summary}</span>{r.actor ? <span className="text-[var(--muted)]"> · {r.actor}</span> : null}</span>
              <span className="text-xs text-[var(--muted)]">{new Date(r.at).toLocaleString()}</span>
            </li>
          ))}
          {!shown.length && <li className="py-8 text-[var(--muted)]">Nothing in this filter yet.</li>}
        </ul>
      </div>
    </AppShell>
  );
}
