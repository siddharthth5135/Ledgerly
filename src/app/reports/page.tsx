"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AppShell } from "@/components/SiteChrome";
import { Alert } from "@/components/shop/ui";
import { inrExact } from "@/lib/format";

type Due = { number: string; customer_name: string; due: string; due_date: string };
type Supplier = { name: string; balance: string };
type Bank = { account: string; received: string; confirmed: number };

const PERIODS = ["weekly", "monthly", "quarterly", "yearly"] as const;

export default function ReportsPage() {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>("monthly");
  const [err, setErr] = useState<string | null>(null);
  const [sales, setSales] = useState<{ bills: string; taxable: string; tax: string; total: string } | null>(null);
  const [dues, setDues] = useState<Due[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [outputGst, setOutputGst] = useState(0);
  const [inputGst, setInputGst] = useState(0);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [unbilled, setUnbilled] = useState<{ hours: string; amount: string } | null>(null);

  useEffect(() => {
    void fetch(`/api/operations?view=reports&period=${period}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (!d.ok) { setErr(d.error || "Could not load"); return; }
        setErr(null);
        setSales(d.sales);
        setDues(d.dues || []);
        setSuppliers(d.suppliers || []);
        setOutputGst(Number(d.outputGst || 0));
        setInputGst(Number(d.inputGst || 0));
        setBanks(d.banks || []);
        setUnbilled(d.unbilled);
      });
  }, [period]);

  return (
    <AppShell title="Reports" subtitle="Sales, who owes you, who you owe, GST collected against GST paid, money that reached each account, and time not yet billed.">
      <div className="mb-4 flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <button key={p} type="button" onClick={() => setPeriod(p)} className={`rounded-full px-3 py-1.5 text-sm font-semibold capitalize ${period === p ? "bg-[var(--brand)] text-white" : "border border-[var(--line)] bg-white"}`}>{p}</button>
        ))}
      </div>
      {err && <div className="mb-3"><Alert tone="error">{err}</Alert></div>}
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Card label="Bills" value={String(sales?.bills || 0)} />
        <Card label="Sales before tax" value={inrExact(Number(sales?.taxable || 0))} />
        <Card label="GST on sales" value={inrExact(Number(sales?.tax || 0))} />
        <Card label="Sales total" value={inrExact(Number(sales?.total || 0))} />
      </div>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Customers who still owe">
          {dues.map((d) => <Row key={d.number} left={`${d.number} · ${d.customer_name}`} right={inrExact(Number(d.due))} />)}
          {!dues.length && <Empty />}
        </Panel>
        <Panel title="Vendors you still owe">
          {suppliers.map((s) => <Row key={s.name} left={s.name} right={inrExact(Number(s.balance))} />)}
          {!suppliers.length && <Empty />}
        </Panel>
        <Panel title="GST">
          <Row left="Output GST on sales" right={inrExact(outputGst)} />
          <Row left="Input GST on purchases" right={inrExact(inputGst)} />
          <Row left="Net" right={inrExact(outputGst - inputGst)} />
        </Panel>
        <Panel title="Payments by account">
          {banks.map((b) => <Row key={b.account} left={`${b.account} · ${b.confirmed} confirmed on a statement`} right={inrExact(Number(b.received))} />)}
          {!banks.length && <Empty />}
          <Row left="Unbilled hours" right={`${Number(unbilled?.hours || 0)} h · ${inrExact(Number(unbilled?.amount || 0))}`} />
        </Panel>
      </div>
    </AppShell>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return <div className="surface-card p-4"><p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p><p className="mt-1 font-display text-2xl font-semibold">{value}</p></div>;
}
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="surface-card p-4"><h2 className="font-semibold">{title}</h2><div className="mt-2">{children}</div></section>;
}
function Row({ left, right }: { left: string; right: string }) {
  return <p className="flex justify-between gap-3 border-b border-[var(--line)] py-2 text-sm"><span>{left}</span><span className="font-semibold">{right}</span></p>;
}
function Empty() {
  return <p className="py-4 text-sm text-[var(--muted)]">Nothing in this period.</p>;
}
