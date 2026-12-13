"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { Alert, Badge, Button, Dialog, Drawer, Empty, Field, Section, Table, input } from "@/components/shop/ui";
import { inrExact } from "@/lib/format";

type Row = Record<string, string | number | null>;
type Item = { id: string; name: string; stock_qty: string; default_rate: string; gst_percent: string; unit: string };
type DraftLine = { key: string; itemId: string; qty: string; rate: string };
type Doc = { kind: string; head: Row; lines: Row[] };

const TABS = [
  { id: "quotes", label: "Quotes" },
  { id: "orders", label: "Sales orders" },
  { id: "challans", label: "Delivery challans" },
];

const PURPOSES = [
  { id: "approval", label: "Sent for approval" },
  { id: "job work", label: "Job work" },
  { id: "exhibition", label: "Exhibition or fair" },
  { id: "line sales", label: "Line sales" },
  { id: "other", label: "Other" },
];

const STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "gray" },
  sent: { label: "Sent", tone: "blue" },
  accepted: { label: "Accepted", tone: "green" },
  declined: { label: "Declined", tone: "red" },
  ordered: { label: "Converted", tone: "blue" },
  open: { label: "Open", tone: "amber" },
  delivered: { label: "Delivered", tone: "green" },
  returned: { label: "Returned", tone: "amber" },
  invoiced: { label: "Billed", tone: "green" },
  cancelled: { label: "Cancelled", tone: "gray" },
};

function blankLine(): DraftLine {
  return { key: Math.random().toString(36).slice(2), itemId: "", qty: "1", rate: "" };
}

function statusOf(value: string | number | null | undefined) {
  return STATUS[String(value || "draft")] || { label: String(value || ""), tone: "gray" };
}

export default function DocumentsPage() {
  const [tab, setTab] = useState("quotes");
  const [data, setData] = useState<{ quotes: Row[]; orders: Row[]; challans: Row[] } | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<"quote" | "challan" | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [orderForChallan, setOrderForChallan] = useState<Doc | null>(null);
  const [returning, setReturning] = useState(false);

  async function load() {
    const res = await fetch("/api/sales-docs", { credentials: "include" }).then((r) => r.json());
    if (!res.ok) setErr(res.error || "Could not load");
    else setData(res);
  }

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "challans" || t === "orders" || t === "quotes") setTab(t);
    void load();
    void fetch("/api/products", { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (d.ok && Array.isArray(d.products)) {
          setItems(d.products.filter((p: { track_stock?: boolean }) => p.track_stock !== false));
        }
      });
  }, []);

  function showTab(id: string) {
    setTab(id);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    window.history.replaceState(null, "", url.pathname + url.search);
  }

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/sales-docs", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).then((r) => r.json());
      if (!res.ok) {
        setMsg(null);
        setErr(res.error || "Could not save");
        return null;
      }
      await load();
      return res as Record<string, unknown>;
    } finally {
      setBusy(false);
    }
  }

  async function openDoc(kind: string, id: string) {
    const res = await fetch(`/api/sales-docs?kind=${kind}&id=${id}`, { credentials: "include" }).then((r) => r.json());
    if (!res.ok) {
      setErr(res.error || "Could not open");
      return;
    }
    setDoc(res);
  }

  const needle = q.trim().toLowerCase();
  const quotes = useMemo(() => filterRows(data?.quotes || [], needle), [data, needle]);
  const orders = useMemo(() => filterRows(data?.orders || [], needle), [data, needle]);
  const challans = useMemo(() => filterRows(data?.challans || [], needle), [data, needle]);
  const openQuotes = (data?.quotes || []).filter((r) => r.status === "draft" || r.status === "sent").length;
  const openOrders = (data?.orders || []).filter((r) => r.status === "open" || r.status === "draft").length;
  const out = (data?.challans || []).filter((r) => r.status === "delivered").length;

  return (
    <AppShell
      title="Quotes and delivery challans"
      subtitle="A quote offers a price. A sales order reserves the quantity. A delivery challan is what travels with the goods before the customer is billed."
    >
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Stat label="Quotes waiting" value={String(openQuotes)} />
        <Stat label="Open sales orders" value={String(openOrders)} />
        <Stat label="Challans not billed" value={String(out)} />
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => showTab(t.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${tab === t.id ? "bg-[var(--brand)] text-white" : "border border-[var(--line)] bg-white"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {err && <div className="mb-3"><Alert tone="error" onClose={() => setErr(null)}>{err}</Alert></div>}
      {msg && <div className="mb-3"><Alert tone="success" onClose={() => setMsg(null)}>{msg}</Alert></div>}

      <div className="surface-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search number or customer" className={`${input} max-w-xs`} />
          <div className="ml-auto">
            {tab === "quotes" && <Button variant="primary" onClick={() => setEditor("quote")}>New quote</Button>}
            {tab === "challans" && <Button variant="primary" onClick={() => setEditor("challan")}>New delivery challan</Button>}
            {tab === "orders" && <p className="text-sm text-[var(--muted)]">An open order promises the goods. Create it from an accepted quote.</p>}
          </div>
        </div>

        {tab === "quotes" && (
          quotes.length ? (
            <Table head={<tr><th className="px-4 py-2">Quote</th><th>Customer</th><th>Date</th><th>Status</th><th className="px-4 text-right">Total</th></tr>}>
              {quotes.map((r) => (
                <tr key={String(r.id)} className="cursor-pointer hover:bg-slate-50" onClick={() => void openDoc("quote", String(r.id))}>
                  <td className="px-4 py-3 font-semibold">{r.number}</td>
                  <td>{r.customer_name}</td>
                  <td>{r.created_at || "—"}</td>
                  <td><Badge tone={statusOf(r.status).tone}>{statusOf(r.status).label}</Badge></td>
                  <td className="px-4 text-right">{inrExact(Number(r.total))}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty title="No quotes yet" action={<Button variant="primary" onClick={() => setEditor("quote")}>New quote</Button>}>A quote is a price you offer. Stock stays on the shelf until the customer accepts and you deliver.</Empty>
        )}

        {tab === "orders" && (
          orders.length ? (
            <Table head={<tr><th className="px-4 py-2">Order</th><th>Customer</th><th>Date</th><th>Status</th><th className="px-4 text-right">Total</th></tr>}>
              {orders.map((r) => (
                <tr key={String(r.id)} className="cursor-pointer hover:bg-slate-50" onClick={() => void openDoc("order", String(r.id))}>
                  <td className="px-4 py-3 font-semibold">{r.number}</td>
                  <td>{r.customer_name}</td>
                  <td>{r.created_at || "—"}</td>
                  <td><Badge tone={statusOf(r.status).tone}>{statusOf(r.status).label}</Badge></td>
                  <td className="px-4 text-right">{inrExact(Number(r.total))}</td>
                </tr>
              ))}
            </Table>
          ) : <Empty title="No sales orders">Accept a quote, then turn it into a sales order. That reserves the quantity so another bill cannot take it.</Empty>
        )}

        {tab === "challans" && (
          challans.length ? (
            <Table head={<tr><th className="px-4 py-2">Challan</th><th>Customer</th><th>Purpose</th><th>Date</th><th>Status</th></tr>}>
              {challans.map((r) => (
                <tr key={String(r.id)} className="cursor-pointer hover:bg-slate-50" onClick={() => void openDoc("challan", String(r.id))}>
                  <td className="px-4 py-3 font-semibold">{r.number}</td>
                  <td>{r.customer_name}</td>
                  <td className="capitalize">{r.purpose}</td>
                  <td>{r.created_at || "—"}</td>
                  <td><Badge tone={statusOf(r.status).tone}>{statusOf(r.status).label}</Badge></td>
                </tr>
              ))}
            </Table>
          ) : <Empty title="No delivery challans" action={<Button variant="primary" onClick={() => setEditor("challan")}>New delivery challan</Button>}>Use a challan when goods leave the shop before you raise the bill. Job work, approval, and exhibition are the usual reasons.</Empty>
        )}
      </div>

      {editor && (
        <DocEditor
          kind={editor}
          items={items}
          busy={busy}
          onClose={() => setEditor(null)}
          onSave={async (body) => {
            const saved = await post(body);
            if (!saved) return;
            setEditor(null);
            setMsg(editor === "quote"
              ? `${saved.number} saved as a draft. Stock has not changed. Send it, and accept it when the customer agrees.`
              : `${saved.number} saved as a draft. Stock stays here until you mark it delivered.`);
            showTab(editor === "quote" ? "quotes" : "challans");
            await openDoc(editor === "quote" ? "quote" : "challan", String(saved.id));
          }}
        />
      )}

      {doc && (
        <DocView
          doc={doc}
          busy={busy}
          onClose={() => setDoc(null)}
          onAct={async (body, note) => {
            const saved = await post({ ...body, id: doc.head.id });
            if (!saved) return;
            setMsg(note);
            if (body.action === "quote-to-order") {
              setDoc(null);
              showTab("orders");
              await openDoc("order", String(saved.id));
              return;
            }
            if (body.action === "challan-to-invoice" || body.action === "order-to-invoice") {
              setMsg(`${note} Bill ${saved.number}.`);
            }
            await openDoc(doc.kind, String(doc.head.id));
          }}
          onChallan={() => setOrderForChallan(doc)}
          onReturn={() => setReturning(true)}
        />
      )}

      {orderForChallan && (
        <ChallanFromOrder
          doc={orderForChallan}
          busy={busy}
          onClose={() => setOrderForChallan(null)}
          onSave={async (purpose, quantities) => {
            const saved = await post({ action: "order-to-challan", id: orderForChallan.head.id, purpose, deliver: false, quantities });
            if (!saved) return;
            setOrderForChallan(null);
            setDoc(null);
            setMsg(`${saved.number} is a draft. Stock has not left. Open it and mark it delivered when the goods go.`);
            showTab("challans");
            await openDoc("challan", String(saved.id));
          }}
        />
      )}

      {returning && doc?.kind === "challan" && (
        <ReturnDialog
          doc={doc}
          busy={busy}
          onClose={() => setReturning(false)}
          onSave={async (lines) => {
            const saved = await post({ action: "return-challan", id: doc.head.id, lines });
            if (!saved) return;
            setReturning(false);
            setMsg(saved.status === "returned" ? `${saved.number} came back onto the shelf.` : `Part of ${saved.number} came back. What they kept is still out.`);
            await openDoc("challan", String(doc.head.id));
          }}
        />
      )}
    </AppShell>
  );
}

function filterRows(rows: Row[], needle: string) {
  if (!needle) return rows;
  return rows.filter((r) => `${r.number} ${r.customer_name}`.toLowerCase().includes(needle));
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="surface-card p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold">{value}</p>
    </div>
  );
}

function DocEditor({
  kind,
  items,
  busy,
  onClose,
  onSave,
}: {
  kind: "quote" | "challan";
  items: Item[];
  busy: boolean;
  onClose: () => void;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [customer, setCustomer] = useState("");
  const [phone, setPhone] = useState("");
  const [expiry, setExpiry] = useState("");
  const [notes, setNotes] = useState("");
  const [purpose, setPurpose] = useState("approval");
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const quote = kind === "quote";

  function setLine(key: string, patch: Partial<DraftLine>) {
    setLines((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  const priced = lines.map((l) => {
    const item = items.find((p) => p.id === l.itemId);
    const qty = Number(l.qty) || 0;
    const rate = Number(l.rate) || 0;
    const gst = Number(item?.gst_percent || 0);
    return { taxable: qty * rate, tax: qty * rate * (gst / 100), gst };
  });
  const taxable = priced.reduce((s, l) => s + l.taxable, 0);
  const tax = priced.reduce((s, l) => s + l.tax, 0);

  return (
    <Drawer
      open
      width="max-w-3xl"
      title={quote ? "New quote" : "New delivery challan"}
      subtitle={quote ? "A quote does not reserve stock and the customer does not owe it." : "A draft challan does not move stock. Mark it delivered when the goods leave."}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void onSave({
              action: quote ? "quote" : "challan",
              customerName: customer,
              customerPhone: phone,
              notes,
              expiryDate: expiry || undefined,
              purpose,
              lines: lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, qty: Number(l.qty), rate: Number(l.rate) })),
            })}
          >
            Save as draft
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer" required>
          <input required value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Ramesh Kirana" className={input} />
        </Field>
        <Field label="Phone">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98xxxxxxxx" className={input} />
        </Field>
        {quote ? (
          <Field label="Valid until" hint="After this date the price is no longer offered.">
            <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} className={input} />
          </Field>
        ) : (
          <Field label="Why the goods are moving" required>
            <select value={purpose} onChange={(e) => setPurpose(e.target.value)} className={input}>
              {PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </Field>
        )}
        <Field label="Note for the customer" className={quote ? "" : "sm:col-span-2"}>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={quote ? "Prices hold for 7 days" : "Vehicle and who is carrying the goods"} className={input} />
        </Field>
      </div>
      <Section title="Items" description="Price is for 1 kg, 1 L, or 1 pc. Quantity multiplies it. GST is the rate already saved on the item.">
        <div className="space-y-2">
          {lines.map((l) => {
            const item = items.find((p) => p.id === l.itemId);
            return (
              <div key={l.key} className="grid gap-2 sm:grid-cols-[1fr_6rem_7rem_auto] sm:items-end">
                <Field label="Item">
                  <select
                    value={l.itemId}
                    onChange={(e) => {
                      const next = items.find((p) => p.id === e.target.value);
                      setLine(l.key, { itemId: e.target.value, rate: next ? String(next.default_rate) : l.rate });
                    }}
                    className={input}
                  >
                    <option value="">Choose an item</option>
                    {items.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} · {Number(p.stock_qty)} {p.unit} in stock</option>
                    ))}
                  </select>
                </Field>
                <Field label="Qty">
                  <input value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} inputMode="decimal" className={input} />
                </Field>
                <Field label="Rate" hint={item ? `GST ${Number(item.gst_percent)}%` : undefined}>
                  <input value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} inputMode="decimal" className={input} />
                </Field>
                <Button variant="ghost" className="mb-0.5" onClick={() => setLines((rows) => rows.length > 1 ? rows.filter((r) => r.key !== l.key) : rows)}>Remove</Button>
              </div>
            );
          })}
          <Button variant="secondary" size="sm" onClick={() => setLines((rows) => [...rows, blankLine()])}>Add a line</Button>
        </div>
        <p className="mt-4 text-right text-sm">
          Taxable {inrExact(taxable)} · GST {inrExact(tax)} · <span className="font-semibold">Total {inrExact(taxable + tax)}</span>
        </p>
      </Section>
    </Drawer>
  );
}

function DocView({
  doc,
  busy,
  onClose,
  onAct,
  onChallan,
  onReturn,
}: {
  doc: Doc;
  busy: boolean;
  onClose: () => void;
  onAct: (body: Record<string, unknown>, note: string) => Promise<void>;
  onChallan: () => void;
  onReturn: () => void;
}) {
  const head = doc.head;
  const status = String(head.status || "");
  const badge = statusOf(status);
  const title = doc.kind === "quote" ? "Quote" : doc.kind === "order" ? "Sales order" : "Delivery challan";
  const printable = doc.kind === "quote" || doc.kind === "challan";
  return (
    <Drawer
      open
      width="max-w-3xl"
      title={`${title} ${head.number}`}
      subtitle={String(head.customer_name || "")}
      onClose={onClose}
      footer={
        <>
          {printable && (
            <a className="mr-auto" href={`/api/sales-docs/pdf?kind=${doc.kind}&id=${head.id}`} target="_blank" rel="noreferrer">
              <Button>Print</Button>
            </a>
          )}
          {doc.kind === "quote" && (status === "draft" || status === "sent") && (
            <>
              {status === "draft" && <Button disabled={busy} onClick={() => void onAct({ action: "quote-status", status: "sent" }, "Marked sent. Stock has not changed.")}>Mark sent</Button>}
              <Button disabled={busy} variant="danger" onClick={() => void onAct({ action: "quote-status", status: "declined" }, "Quote declined. Nothing was reserved.")}>Decline</Button>
              <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "quote-status", status: "accepted" }, "Accepted. You can now make the sales order.")}>Accept</Button>
            </>
          )}
          {doc.kind === "quote" && status === "accepted" && (
            <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "quote-to-order" }, "Sales order opened. The quantity is reserved. Stock has not left.")}>Make sales order</Button>
          )}
          {doc.kind === "order" && status === "draft" && (
            <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "confirm-order" }, "Order is open. That quantity is reserved.")}>Confirm order</Button>
          )}
          {doc.kind === "order" && status === "open" && (
            <>
              <Button disabled={busy} onClick={onChallan}>Create delivery challan</Button>
              <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "order-to-invoice" }, "Billed. Stock and the amount owed changed together.")}>Bill now</Button>
            </>
          )}
          {doc.kind === "challan" && status === "draft" && (
            <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "deliver-challan" }, "Delivered. The goods have left. Nothing is owed until you bill it.")}>Mark delivered</Button>
          )}
          {doc.kind === "challan" && status === "delivered" && (
            <>
              <Button disabled={busy} onClick={onReturn}>Goods came back</Button>
              <Button disabled={busy} variant="primary" onClick={() => void onAct({ action: "challan-to-invoice" }, "Billed what they kept. Stock was not taken a second time.")}>Bill what they kept</Button>
            </>
          )}
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <span className="text-[var(--muted)]">{head.created_at}</span>
        {head.purpose ? <span className="capitalize text-[var(--muted)]">{String(head.purpose)}</span> : null}
        {head.expiry_date ? <span className="text-[var(--muted)]">Valid until {head.expiry_date}</span> : null}
        {head.invoice_number ? <span>Bill {String(head.invoice_number)}</span> : null}
        {head.order_number ? <span>Order {String(head.order_number)}</span> : null}
      </div>
      {head.customer_phone ? <p className="mb-3 text-sm">{String(head.customer_phone)}</p> : null}
      {head.notes ? <p className="mb-4 rounded-lg bg-slate-50 px-3 py-2 text-sm">{String(head.notes)}</p> : null}
      <p className="mb-3 text-sm text-[var(--muted)]">{explain(doc.kind, status)}</p>
      <Table head={<tr><th className="py-2">Item</th><th className="text-right">Qty</th><th className="text-right">Rate</th><th className="text-right">GST</th><th className="text-right">Amount</th></tr>}>
        {doc.lines.map((l) => {
          const qty = Number(l.qty);
          const back = Number(l.returned_qty || 0);
          const delivered = Number(l.delivered_qty || 0);
          const invoiced = Number(l.invoiced_qty || 0);
          return (
            <tr key={String(l.id)}>
              <td className="py-2">
                {l.description}
                {back > 0 && <span className="mt-0.5 block text-xs text-[var(--muted)]">{back} came back</span>}
                {doc.kind === "order" && <span className="mt-0.5 block text-xs text-[var(--muted)]">{delivered} delivered · {invoiced} billed</span>}
              </td>
              <td className="text-right">{qty}{l.unit ? ` ${l.unit}` : ""}</td>
              <td className="text-right">{inrExact(Number(l.rate))}</td>
              <td className="text-right">{Number(l.gst_percent)}%</td>
              <td className="text-right">{inrExact(l.amount != null ? Number(l.amount) : qty * Number(l.rate))}</td>
            </tr>
          );
        })}
      </Table>
      {head.total != null && <p className="mt-3 text-right text-sm font-semibold">Total {inrExact(Number(head.total))}</p>}
    </Drawer>
  );
}

function explain(kind: string, status: string) {
  if (kind === "quote" && (status === "draft" || status === "sent")) return "Stock has not moved. Accept it when the customer agrees to the price.";
  if (kind === "quote" && status === "accepted") return "Accepted. Making a sales order reserves the quantity. The goods are still in the shop.";
  if (kind === "order" && status === "open") return "This quantity is reserved. Deliver it on a challan, or bill it now if the goods and the payment happen together.";
  if (kind === "challan" && status === "draft") return "Draft only. Stock is still in the shop. Mark it delivered when the goods actually leave.";
  if (kind === "challan" && status === "delivered") return "The goods are with the customer. Bill what they kept, or record what came back. Stock is not taken twice.";
  if (kind === "challan" && status === "returned") return "The goods are back on the shelf. There is nothing to bill.";
  if (status === "invoiced") return "This is already on a sales bill.";
  return "";
}

function ChallanFromOrder({
  doc,
  busy,
  onClose,
  onSave,
}: {
  doc: Doc;
  busy: boolean;
  onClose: () => void;
  onSave: (purpose: string, quantities: { lineId: string; qty: number }[]) => Promise<void>;
}) {
  const [purpose, setPurpose] = useState("approval");
  const [qty, setQty] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const l of doc.lines) {
      const left = Number(l.qty) - Number(l.delivered_qty || 0) - Number(l.invoiced_qty || 0);
      if (left > 0) next[String(l.id)] = String(left);
    }
    return next;
  });
  return (
    <Drawer
      open
      title={`Challan from ${doc.head.number}`}
      subtitle="Choose how much leaves now. Saving a draft does not move stock."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void onSave(purpose, Object.entries(qty).map(([lineId, value]) => ({ lineId, qty: Number(value) })))}
          >
            Save challan as draft
          </Button>
        </>
      }
    >
      <Field label="Why the goods are moving">
        <select value={purpose} onChange={(e) => setPurpose(e.target.value)} className={input}>
          {PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Field>
      <div className="mt-4 space-y-3">
        {doc.lines.map((l) => {
          const left = Number(l.qty) - Number(l.delivered_qty || 0) - Number(l.invoiced_qty || 0);
          if (left <= 0) return null;
          return (
            <Field key={String(l.id)} label={String(l.description)} hint={`${left} still on this order`}>
              <input value={qty[String(l.id)] || ""} onChange={(e) => setQty((m) => ({ ...m, [String(l.id)]: e.target.value }))} inputMode="decimal" className={input} />
            </Field>
          );
        })}
      </div>
    </Drawer>
  );
}

function ReturnDialog({
  doc,
  busy,
  onClose,
  onSave,
}: {
  doc: Doc;
  busy: boolean;
  onClose: () => void;
  onSave: (lines: { lineId: string; qty: number }[]) => Promise<void>;
}) {
  const [qty, setQty] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const l of doc.lines) next[String(l.id)] = String(Math.max(0, Number(l.qty) - Number(l.returned_qty || 0)));
    return next;
  });
  return (
    <Dialog
      open
      title="What came back?"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void onSave(Object.entries(qty).map(([lineId, value]) => ({ lineId, qty: Number(value) })))}>
            Put it back
          </Button>
        </>
      }
    >
      <p>Enter the quantity that returned. Leave 0 for what the customer kept. This cannot be undone from here.</p>
      <div className="mt-3 space-y-2">
        {doc.lines.map((l) => {
          const left = Number(l.qty) - Number(l.returned_qty || 0);
          if (left <= 0) return null;
          return (
            <label key={String(l.id)} className="block text-sm text-[var(--ink)]">
              <span className="mb-1 block font-semibold">{l.description} · {left} still out</span>
              <input value={qty[String(l.id)] || ""} onChange={(e) => setQty((m) => ({ ...m, [String(l.id)]: e.target.value }))} inputMode="decimal" className={input} />
            </label>
          );
        })}
      </div>
    </Dialog>
  );
}
