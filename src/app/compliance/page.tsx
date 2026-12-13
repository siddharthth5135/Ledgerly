"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/SiteChrome";
import { inr } from "@/lib/format";
import type { ComplianceHealth } from "@/lib/compliance-health";

const REASON: Record<string, string> = {
  irn: "Needs IRN",
  eway: "Needs e-Way",
  hsn: "Missing HSN",
  buyer_pin: "Buyer PIN",
};

/**
 * Command centre — the screen that keeps a trader inside Quill.
 * Score + open bills + one toggle for auto-register.
 */
export default function CompliancePage() {
  const [health, setHealth] = useState<ComplianceHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await fetch("/api/compliance", { cache: "no-store" });
    const data = await res.json();
    if (!data.ok) {
      setError(data.error || "Could not load compliance");
      return;
    }
    setHealth(data.health);
    setError(null);
  }

  useEffect(() => {
    load().catch(() => setError("Could not load compliance"));
  }, []);

  async function setAutoIrn(on: boolean) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoIrn: on }),
      });
      const data = await res.json();
      if (!data.ok) {
        setError(data.error || "Could not save preference");
        return;
      }
      setHealth(data.health);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell
      title="Compliance"
      subtitle="Portal readiness, open IRNs, and the month your CA will ask about."
    >
      {error && <p className="mb-4 text-sm text-[var(--danger)]">{error}</p>}
      {!health ? (
        <p className="text-sm text-[var(--muted)]">Checking your books against the portal…</p>
      ) : (
        <div className="space-y-6">
          <section className="surface-card grid gap-6 p-6 md:grid-cols-[auto_1fr]">
            <div className="flex h-28 w-28 flex-col items-center justify-center rounded-full border-4 border-[var(--brand)] bg-[var(--brand-soft)]">
              <span className="font-display text-3xl font-semibold text-[var(--ink)]">{health.score}</span>
              <span className="text-xs font-semibold text-[var(--muted)]">Grade {health.grade}</span>
            </div>
            <div>
              <h2 className="font-display text-xl font-semibold text-[var(--ink)]">{health.headline}</h2>
              <p className="mt-2 text-sm text-[var(--muted)]">
                This month · {health.month.invoices} bills · {health.month.withIrn}/{health.month.b2b} B2B with IRN · tax{" "}
                {inr(health.month.tax)}
              </p>
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <Badge ok={health.setup.profileComplete}>Profile</Badge>
                <Badge ok={health.setup.einvReady}>e-Invoice {health.setup.apiEnv}</Badge>
                <Badge ok={health.setup.ewbReady}>e-Way</Badge>
                <Badge ok={health.setup.autoIrn}>Auto-register</Badge>
              </div>
            </div>
          </section>

          <section className="surface-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold">Auto-register IRN</h3>
                <p className="mt-1 max-w-xl text-xs leading-relaxed text-[var(--muted)]">
                  When on, every B2B bill is sent to NIC as soon as it is saved. The number lands on the invoice in that
                  same request. Your history lives here — leaving Quill means rebuilding that trail elsewhere.
                </p>
              </div>
              <button
                type="button"
                disabled={busy || !health.setup.einvReady}
                onClick={() => setAutoIrn(!health.setup.autoIrn)}
                className={`rounded-full px-5 py-2 text-sm font-semibold disabled:opacity-50 ${
                  health.setup.autoIrn
                    ? "bg-[var(--ok)] text-white"
                    : "bg-[var(--ink)] text-white"
                }`}
              >
                {health.setup.autoIrn ? "On — click to pause" : "Turn on"}
              </button>
            </div>
            {!health.setup.einvReady && (
              <p className="mt-3 text-xs text-amber-900">
                Connect e-Invoice under{" "}
                <Link href="/settings#gst-api" className="underline">
                  Settings → GST API
                </Link>{" "}
                before this can turn on.
              </p>
            )}
          </section>

          {health.actions.length > 0 && (
            <section className="surface-card p-5">
              <h3 className="font-display text-lg font-semibold">Next moves</h3>
              <ul className="mt-3 space-y-2">
                {health.actions.map((a) => (
                  <li key={a.id}>
                    <Link
                      href={a.href}
                      className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--line)] px-4 py-3 transition hover:border-[var(--brand)]"
                    >
                      <div>
                        <p className="text-sm font-semibold text-[var(--ink)]">{a.title}</p>
                        <p className="mt-0.5 text-xs text-[var(--muted)]">{a.detail}</p>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-[var(--brand)]">Open →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="surface-card p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="font-display text-lg font-semibold">Open on the portal</h3>
              <Link href="/books" className="text-xs font-semibold text-[var(--brand)]">
                Sales register →
              </Link>
            </div>
            {!health.pending.length ? (
              <p className="text-sm text-[var(--muted)]">Nothing waiting. This is the quiet month-end a CA likes.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--line)] text-xs uppercase text-[var(--muted)]">
                      <th className="py-2 pr-3">Bill</th>
                      <th className="py-2 pr-3">Buyer</th>
                      <th className="py-2 pr-3">Amount</th>
                      <th className="py-2 pr-3">Why</th>
                      <th className="py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {health.pending.map((p) => (
                      <tr key={p.id} className="border-b border-[var(--line)]/70">
                        <td className="py-2.5 pr-3 font-mono text-xs">{p.number}</td>
                        <td className="py-2.5 pr-3">{p.customer_name}</td>
                        <td className="py-2.5 pr-3">{inr(p.total_amount)}</td>
                        <td className="py-2.5 pr-3 text-xs">{REASON[p.reason] || p.reason}</td>
                        <td className="py-2.5 text-right">
                          <Link href={`/invoices/${p.id}`} className="text-xs font-semibold text-[var(--brand)]">
                            Fix →
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}

function Badge({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span
      className={`rounded-full px-3 py-1 font-semibold ${
        ok ? "bg-[var(--ok)]/15 text-[var(--ok)]" : "bg-amber-50 text-amber-900"
      }`}
    >
      {ok ? "✓ " : "○ "}
      {children}
    </span>
  );
}
