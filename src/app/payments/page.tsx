"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { Alert, Badge, Button, Field, input } from "@/components/shop/ui";
import { inrExact } from "@/lib/format";

type Account = { id: string; name: string; kind: string };
type Bill = { id: string; number: string; customer_name: string; due: string };
type Pay = { id: string; number: string; customer_name: string; amount: string; mode: string; reference: string | null; paid_on: string; account: string; invoice_number: string | null; in_bank: boolean };
type Line = { id: string; amount: string; narration: string | null; reference: string | null; txn_date: string; payment_id: string | null; money_account_id: string; account: string };

export default function PaymentsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [invoices, setInvoices] = useState<Bill[]>([]);
  const [payments, setPayments] = useState<Pay[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [mode, setMode] = useState("upi");
  const [reference, setReference] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [bankAmount, setBankAmount] = useState("");
  const [narration, setNarration] = useState("");
  const [matchFor, setMatchFor] = useState<Record<string, string>>({});

  async function load() {
    const res = await fetch("/api/operations?view=payments", { credentials: "include" }).then((r) => r.json());
    if (!res.ok) setErr(res.error || "Could not load");
    else {
      setAccounts(res.accounts || []);
      setInvoices(res.invoices || []);
      setPayments(res.payments || []);
      setLines(res.lines || []);
      if (!accountId && res.accounts?.[0]) setAccountId(res.accounts[0].id);
    }
  }
  useEffect(() => { void load(); }, []);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/operations", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      if (!res.ok) { setMsg(null); setErr(res.error || "Could not save"); return null; }
      await load();
      return res as Record<string, unknown>;
    } finally { setBusy(false); }
  }

  const banks = accounts.filter((a) => a.kind === "bank");
  const waiting = payments.filter((p) => !p.in_bank && accounts.find((a) => a.name === p.account)?.kind === "bank");

  return (
    <AppShell title="Payments received" subtitle="Record where the customer paid. The bill’s balance drops then. Money is confirmed in the bank only when a statement line of the same amount is matched to that payment.">
      {err && <div className="mb-3"><Alert tone="error" onClose={() => setErr(null)}>{err}</Alert></div>}
      {msg && <div className="mb-3"><Alert tone="success" onClose={() => setMsg(null)}>{msg}</Alert></div>}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Stat label="Recorded, not on a statement" value={String(waiting.length)} />
        <Stat label="Statement lines still open" value={String(lines.filter((l) => !l.payment_id).length)} />
        <Stat label="Bills still due" value={String(invoices.length)} />
      </div>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <form className="surface-card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void post({ action: "payment", invoiceId, amount: Number(amount), moneyAccountId: accountId, mode, reference }).then((d) => { if (!d) return; setMsg(`${d.number} saved in ${d.account}. Match a statement line when the bank shows it.`); setAmount(""); setReference(""); }); }}>
          <h2 className="font-semibold">Record a payment</h2>
          <Field label="Bill" required>
            <select required value={invoiceId} onChange={(e) => {
              setInvoiceId(e.target.value);
              const bill = invoices.find((b) => b.id === e.target.value);
              if (bill) setAmount(String(Number(bill.due)));
            }} className={input}>
              <option value="">Choose an unpaid bill</option>
              {invoices.map((b) => <option key={b.id} value={b.id}>{b.number} · {b.customer_name} · due {inrExact(Number(b.due))}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Amount" required><input required value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={input} /></Field>
            <Field label="Mode">
              <select value={mode} onChange={(e) => setMode(e.target.value)} className={input}>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
              </select>
            </Field>
          </div>
          <Field label="Deposited to" hint="This is the book entry. It is not the bank’s own confirmation.">
            <select required value={accountId} onChange={(e) => setAccountId(e.target.value)} className={input}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.kind}</option>)}
            </select>
          </Field>
          <Field label="UTR or reference"><input value={reference} onChange={(e) => setReference(e.target.value)} className={input} /></Field>
          <Button type="submit" variant="primary" disabled={busy}>Save payment</Button>
        </form>
        <form className="surface-card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void post({ action: "bank-line", moneyAccountId: bankAccount, amount: Number(bankAmount), narration }).then((d) => { if (!d) return; setMsg("Statement line saved. Match it to the payment of the same amount."); setBankAmount(""); setNarration(""); }); }}>
          <h2 className="font-semibold">What the bank statement shows</h2>
          <p className="text-sm text-[var(--muted)]">Type one credit from the statement, or the UPI app. This does not log into the bank.</p>
          <Field label="Bank account" required>
            <select required value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} className={input}>
              <option value="">Choose a bank</option>
              {banks.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          {!banks.length && <p className="text-sm text-amber-800">Add a bank account under Shop → Purchase bills → Vendors, then come back. Cash does not have a statement.</p>}
          <Field label="Amount credited" required><input required value={bankAmount} onChange={(e) => setBankAmount(e.target.value)} inputMode="decimal" className={input} /></Field>
          <Field label="Narration"><input value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="UPI Ramesh" className={input} /></Field>
          <Button type="submit" variant="primary" disabled={busy || !banks.length}>Save statement line</Button>
        </form>
      </div>
      <div className="surface-card mb-4 p-4">
        <h2 className="font-semibold">Payments</h2>
        <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
          {payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{p.number} · {p.customer_name} · {p.invoice_number} · {p.account} · {p.mode}{p.reference ? ` · ${p.reference}` : ""}</span>
              <span className="flex items-center gap-2">{inrExact(Number(p.amount))} {p.in_bank ? <Badge tone="green">In the bank</Badge> : <Badge tone="amber">Not on a statement yet</Badge>}</span>
            </li>
          ))}
          {!payments.length && <li className="py-6 text-[var(--muted)]">No customer payment recorded into an account yet. Cash taken on the bill itself still sits on that bill.</li>}
        </ul>
      </div>
      <div className="surface-card p-4">
        <h2 className="font-semibold">Statement lines</h2>
        <ul className="mt-3 space-y-3 text-sm">
          {lines.map((l) => {
            const choices = payments.filter((p) => !p.in_bank && Math.abs(Number(p.amount) - Number(l.amount)) < 0.5);
            return (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] py-2">
                <span>{l.txn_date} · {l.account} · {inrExact(Number(l.amount))}{l.narration ? ` · ${l.narration}` : ""}</span>
                {l.payment_id ? <Badge tone="green">Matched</Badge> : (
                  <span className="flex gap-2">
                    <select value={matchFor[l.id] || ""} onChange={(e) => setMatchFor((m) => ({ ...m, [l.id]: e.target.value }))} className={input}>
                      <option value="">Same amount</option>
                      {choices.map((p) => <option key={p.id} value={p.id}>{p.number} · {p.customer_name}</option>)}
                    </select>
                    <Button size="sm" variant="primary" disabled={busy || !matchFor[l.id]} onClick={() => void post({ action: "match-bank", lineId: l.id, paymentId: matchFor[l.id] }).then((d) => d && setMsg("Matched. This payment has arrived in the bank."))}>Match</Button>
                  </span>
                )}
              </li>
            );
          })}
          {!lines.length && <li className="text-[var(--muted)]">No statement line yet.</li>}
        </ul>
      </div>
    </AppShell>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="surface-card p-4"><p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p><p className="mt-1 font-display text-2xl font-semibold">{value}</p></div>;
}
