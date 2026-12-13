"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { Alert, Badge, Button, Field, input } from "@/components/shop/ui";
import { inrExact } from "@/lib/format";

type Project = { id: string; customer_name: string; name: string; billing: string; hourly_rate: string; fixed_amount: string; gst_percent: string; status: string; invoice_id: string | null };
type Task = { id: string; project_id: string; name: string; hourly_rate: string | null };
type Entry = { id: string; work_date: string; hours: string; note: string | null; billable: boolean; invoice_id: string | null; project: string; task: string | null };

export default function TimePage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [customer, setCustomer] = useState("");
  const [name, setName] = useState("");
  const [billing, setBilling] = useState("hourly");
  const [rate, setRate] = useState("");
  const [gst, setGst] = useState("18");
  const [projectId, setProjectId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [hours, setHours] = useState("1");
  const [note, setNote] = useState("");
  const [started, setStarted] = useState<number | null>(null);

  async function load() {
    const res = await fetch("/api/operations?view=time", { credentials: "include" }).then((r) => r.json());
    if (!res.ok) setErr(res.error || "Could not load");
    else {
      setProjects(res.projects || []);
      setTasks(res.tasks || []);
      setEntries(res.entries || []);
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

  const openTasks = tasks.filter((t) => t.project_id === projectId);
  const unbilled = entries.filter((e) => e.billable && !e.invoice_id);

  return (
    <AppShell title="Time tracking" subtitle="A project belongs to a customer. Log the hours, then bill only the time that has not been billed. The bill does not take goods off the shelf.">
      {err && <div className="mb-3"><Alert tone="error" onClose={() => setErr(null)}>{err}</Alert></div>}
      {msg && <div className="mb-3"><Alert tone="success" onClose={() => setMsg(null)}>{msg}</Alert></div>}
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <form className="surface-card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void post({ action: "project", customerName: customer, name, billing, hourlyRate: Number(rate), fixedAmount: billing === "fixed" ? Number(rate) : 0, gstPercent: Number(gst) }).then((d) => { if (!d) return; setMsg("Project saved."); setCustomer(""); setName(""); }); }}>
          <h2 className="font-semibold">New project</h2>
          <Field label="Customer" required><input required value={customer} onChange={(e) => setCustomer(e.target.value)} className={input} /></Field>
          <Field label="Project" required><input required value={name} onChange={(e) => setName(e.target.value)} className={input} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="How you bill">
              <select value={billing} onChange={(e) => setBilling(e.target.value)} className={input}>
                <option value="hourly">Hourly rate</option>
                <option value="fixed">Fixed price</option>
              </select>
            </Field>
            <Field label={billing === "fixed" ? "Fixed price" : "Rate per hour"}><input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className={input} /></Field>
          </div>
          <Field label="GST %" hint="Work bills use this rate. Use 0 if the job is exempt."><input value={gst} onChange={(e) => setGst(e.target.value)} inputMode="decimal" className={input} /></Field>
          <Button type="submit" variant="primary" disabled={busy}>Save project</Button>
        </form>
        <form className="surface-card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void post({ action: "time", projectId, taskId: taskId || undefined, hours: Number(hours), note }).then((d) => { if (!d) return; setMsg(`${hours} h logged. Stock did not change.`); setNote(""); }); }}>
          <h2 className="font-semibold">Log time</h2>
          <Field label="Project" required>
            <select required value={projectId} onChange={(e) => { setProjectId(e.target.value); setTaskId(""); }} className={input}>
              <option value="">Choose a project</option>
              {projects.filter((p) => p.status === "open").map((p) => <option key={p.id} value={p.id}>{p.name} · {p.customer_name}</option>)}
            </select>
          </Field>
          <Field label="Task">
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={input}>
              <option value="">Whole project</option>
              {openTasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Hours"><input value={hours} onChange={(e) => setHours(e.target.value)} inputMode="decimal" className={input} /></Field>
          <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} className={input} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy}>Save hours</Button>
            {!started ? (
              <Button type="button" onClick={() => setStarted(Date.now())}>Start timer</Button>
            ) : (
              <Button type="button" variant="primary" onClick={() => {
                const h = Math.max(0.01, Math.round(((Date.now() - started) / 3600000) * 100) / 100);
                setStarted(null);
                setHours(String(h));
                void post({ action: "time", projectId, taskId: taskId || undefined, hours: h, note }).then((d) => d && setMsg(`Timer stopped at ${h} h.`));
              }}>Stop and save</Button>
            )}
          </div>
          {started ? <p className="text-xs text-[var(--muted)]">Timer running since {new Date(started).toLocaleTimeString()}.</p> : null}
        </form>
      </div>
      <div className="surface-card mb-4 p-4">
        <h2 className="font-semibold">Projects</h2>
        <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
          {projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-semibold">{p.name}</span> · {p.customer_name} · {p.billing === "fixed" ? inrExact(Number(p.fixed_amount)) : `${inrExact(Number(p.hourly_rate))}/h`}
                <Badge tone={p.status === "open" ? "green" : "gray"}>{p.status}</Badge>
              </span>
              <span className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => { const task = window.prompt("Task name"); if (task) void post({ action: "task", projectId: p.id, name: task }); }}>Add task</Button>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void post({ action: "invoice-project", projectId: p.id }).then((d) => d && setMsg(`Billed as ${d.number}. Hours already billed stay off the next bill.`))}>Bill unbilled work</Button>
              </span>
            </li>
          ))}
          {!projects.length && <li className="py-6 text-[var(--muted)]">No project yet. A shop that sells only goods can leave this empty.</li>}
        </ul>
      </div>
      <div className="surface-card p-4">
        <h2 className="font-semibold">Recent time · {unbilled.length} unbilled</h2>
        <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
          {entries.map((e) => (
            <li key={e.id} className="flex justify-between gap-2 py-2">
              <span>{e.work_date} · {e.project}{e.task ? ` · ${e.task}` : ""}{e.note ? ` · ${e.note}` : ""}</span>
              <span>{e.hours} h {e.invoice_id ? <Badge tone="green">Billed</Badge> : e.billable ? <Badge tone="amber">Unbilled</Badge> : <Badge>Not billed</Badge>}</span>
            </li>
          ))}
        </ul>
      </div>
    </AppShell>
  );
}
