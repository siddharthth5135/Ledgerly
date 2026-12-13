"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/SiteChrome";
import { BillEditor } from "@/components/shop/BillEditor";
import { VendorsTab } from "@/components/shop/VendorsTab";
import { Alert, Badge, Button, Empty, Table } from "@/components/shop/ui";
import { fmtDate, today, waPhone, type BillDraft, type Home, type ShopItem, type Suggestion } from "@/components/shop/types";
import { inrExact } from "@/lib/format";

const TABS = [
  { id: "bills", label: "Purchase bills" },
  { id: "vendors", label: "Vendors" },
  { id: "reorder", label: "Reorder" },
  { id: "stock", label: "Godowns" },
  { id: "returns", label: "Returns" },
];

type Pick = Suggestion & { on: boolean; qty: string; vendorId: string };

export default function InventoryPage() {
  const [tab, setTab] = useState("bills");
  const [home, setHome] = useState<Home | null>(null);
  const [items, setItems] = useState<ShopItem[]>([]);
  const [ownState, setOwnState] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editor, setEditor] = useState(false);
  const [upload, setUpload] = useState(false);
  const [draft, setDraft] = useState<BillDraft | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [busy, setBusy] = useState(false);

  async function post(body: Record<string, unknown>) {
    setErr(null);
    const res = await fetch("/api/inventory", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.ok) {
      setMsg(null);
      setErr(data.error || "Could not save");
      return null;
    }
    await load();
    return data as Record<string, unknown>;
  }

  async function load() {
    const [inv, shop, biz] = await Promise.all([
      fetch("/api/inventory", { credentials: "include" }).then((r) => r.json()),
      fetch("/api/products", { credentials: "include" }).then((r) => r.json()),
      fetch("/api/business", { credentials: "include" }).then((r) => r.json()).catch(() => null),
    ]);
    if (!inv.ok) setErr(inv.error || "Could not load inventory");
    else setHome(inv);
    if (shop.ok && Array.isArray(shop.products)) {
      setItems(
        shop.products.map((p: ShopItem) => ({
          ...p,
          track_batch: Boolean(p.track_batch),
          track_serial: Boolean(p.track_serial),
          track_stock: p.track_stock !== false,
        }))
      );
    }
    const gstin = String(biz?.profile?.gstin || "");
    if (gstin.length >= 2) setOwnState(gstin.slice(0, 2));
  }

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "orders") setTab("reorder");
    else if (t) setTab(t);
    void load();
  }, []);

  useEffect(() => {
    const rows = home?.suggestions || [];
    setPicks(
      rows.map((s) => ({
        ...s,
        on: s.suggested > 0,
        qty: String(s.suggested || s.reorderLevel),
        vendorId: s.supplierId || "",
      }))
    );
  }, [home?.suggestions]);

  function openBill(next: BillDraft | null, fromPhoto: boolean) {
    setDraft(next);
    setUpload(fromPhoto);
    setEditor(true);
    setMsg(null);
    setErr(null);
  }

  async function makeOrders() {
    const chosen = picks.filter((p) => p.on && Number(p.qty) > 0);
    if (!chosen.length) return setErr("Tick the items you actually want to order, and set a quantity.");
    if (chosen.some((p) => !p.vendorId)) return setErr("Choose a vendor for every ticked item.");
    setBusy(true);
    const data = await post({
      action: "orders-from-reorder",
      picks: chosen.map((p) => ({ itemId: p.itemId, qty: Number(p.qty), supplierId: p.vendorId, rate: p.rate })),
    });
    setBusy(false);
    if (!data) return;
    const orders = (data.orders || []) as { number: string }[];
    setMsg(
      orders.length
        ? `${orders.map((o) => o.number).join(", ")} saved as a draft. Nothing was added to stock. Send it to the vendor, and record a purchase bill only when the goods arrive.`
        : "No order was saved."
    );
  }

  async function sendOrder(id: string, via: "whatsapp" | "email") {
    const detail = await fetch(`/api/inventory?order=${id}`, { credentials: "include" }).then((r) => r.json());
    if (!detail.ok) return setErr(detail.error || "Could not open that order");
    const o = detail.order as {
      number: string;
      supplier_phone: string | null;
      supplier_email: string | null;
      lines: { name: string; qty: string; unit: string | null; rate: string }[];
    };
    const body = [`Purchase order ${o.number}`, ...o.lines.map((l) => `${l.name} — ${Number(l.qty)} ${l.unit || ""} at ₹${Number(l.rate)}`)].join("\n");
    if (via === "whatsapp") {
      const phone = waPhone(o.supplier_phone);
      if (!phone) return setErr("Add the vendor's mobile number before sending on WhatsApp.");
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(body)}`, "_blank", "noopener");
    } else {
      if (!o.supplier_email) return setErr("Add the vendor's email before sending mail.");
      window.open(`mailto:${o.supplier_email}?subject=${encodeURIComponent(o.number)}&body=${encodeURIComponent(body)}`);
    }
    const saved = await post({ action: "order-status", id, step: "sent", via });
    if (saved) setMsg(`${o.number} is marked as sent. Stock stays the same until the goods arrive.`);
  }

  async function receiveOrder(id: string) {
    const detail = await fetch(`/api/inventory?order=${id}`, { credentials: "include" }).then((r) => r.json());
    if (!detail.ok) return setErr(detail.error || "Could not open that order");
    const o = detail.order as {
      id: string;
      number: string;
      supplier_id: string;
      warehouse_id: string | null;
      lines: { item_id: string; qty: string; rate: string; gst_percent: string }[];
    };
    openBill(
      {
        orderId: o.id,
        orderNumber: o.number,
        supplierId: o.supplier_id,
        warehouseId: o.warehouse_id || undefined,
        billDate: today(),
        lines: o.lines.map((l) => ({
          itemId: l.item_id,
          qty: String(Number(l.qty)),
          rate: String(Number(l.rate)),
          gst: String(Number(l.gst_percent)),
        })),
      },
      false
    );
  }

  const owed = (home?.suppliers || []).reduce((s, v) => s + Number(v.balance), 0);

  return (
    <AppShell title="Purchases" subtitle="Vendors, their bills, and what to reorder. Stock changes only when you publish a bill or record a return.">
      {home && (
        <div className="mb-5 grid gap-3 sm:grid-cols-3">
          <div className="surface-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Owed to vendors</p>
            <p className="mt-1 font-display text-2xl font-semibold">{inrExact(owed)}</p>
          </div>
          <div className="surface-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Open purchase orders</p>
            <p className="mt-1 font-display text-2xl font-semibold">{(home.orders || []).filter((o) => o.status === "draft" || o.status === "issued").length}</p>
          </div>
          <div className="surface-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Items to reorder</p>
            <p className="mt-1 font-display text-2xl font-semibold">{(home.suggestions || []).length}</p>
          </div>
        </div>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${tab === t.id ? "bg-[var(--brand)] text-white" : "border border-[var(--line)] bg-white"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {err && <div className="mb-3"><Alert tone="error" onClose={() => setErr(null)}>{err}</Alert></div>}
      {msg && <div className="mb-3"><Alert tone="success" onClose={() => setMsg(null)}>{msg}</Alert></div>}

      {tab === "bills" && (
        <div className="surface-card overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3">
            <p className="text-sm text-[var(--muted)]">A published bill adds the stock and what you owe. A photo fills the lines; you check them before saving.</p>
            <Button variant="primary" className="ml-auto" onClick={() => openBill(null, false)}>New bill</Button>
            <Button onClick={() => openBill(null, true)}>Upload or photograph</Button>
          </div>
          {(home?.bills || []).length === 0 ? (
            <Empty title="No purchase bills yet" action={<Button variant="primary" onClick={() => openBill(null, true)}>Upload a vendor bill</Button>}>
              Photograph the wholesaler's bill, check the lines, then publish.
            </Empty>
          ) : (
            <Table
              head={
                <tr>
                  <th className="px-4 py-2.5">Bill</th>
                  <th className="px-4 py-2.5">Vendor</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Total</th>
                  <th className="px-4 py-2.5" />
                </tr>
              }
            >
              {home?.bills.map((b) => (
                <tr key={b.id}>
                  <td className="px-4 py-3 font-semibold">{b.number}{b.vendor_bill_no ? <span className="block text-[11px] font-normal text-[var(--muted)]">Vendor bill {b.vendor_bill_no}</span> : null}</td>
                  <td className="px-4 py-3">{b.supplier}</td>
                  <td className="px-4 py-3 text-xs">{fmtDate(b.bill_date)}</td>
                  <td className="px-4 py-3"><Badge tone={b.status === "posted" ? "green" : b.status === "cancelled" ? "red" : "amber"}>{b.status === "posted" ? "Published" : b.status}</Badge></td>
                  <td className="px-4 py-3 text-right">{inrExact(Number(b.total))}</td>
                  <td className="px-4 py-3 text-right">
                    {b.can_cancel ? (
                      <button type="button" className="text-xs font-semibold text-red-700" onClick={() => void post({ action: "cancel-purchase", id: b.id }).then((d) => d && setMsg(`${b.number} cancelled. Stock and the amount owed were reversed.`))}>
                        Cancel
                      </button>
                    ) : b.status === "posted" ? (
                      <span className="text-[11px] text-[var(--muted)]">Sold or moved — cannot cancel</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      )}

      {tab === "vendors" && home && (
        <VendorsTab vendors={home.suppliers} accounts={home.accounts || []} post={post} onChanged={(text) => setMsg(text)} />
      )}

      {tab === "reorder" && (
        <div className="space-y-4">
          <div className="surface-card overflow-hidden">
            <div className="border-b border-[var(--line)] px-4 py-3">
              <h2 className="font-semibold">Suggested reorder</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">These items are at or below the reorder level. Change the quantity, untick what you will not buy, then save a draft order. Stock does not change here.</p>
            </div>
            {picks.length === 0 ? (
              <Empty title="Nothing to reorder">Every tracked item is above its reorder level.</Empty>
            ) : (
              <Table
                head={
                  <tr>
                    <th className="px-4 py-2.5" />
                    <th className="px-4 py-2.5">Item</th>
                    <th className="px-4 py-2.5 text-right">In stock</th>
                    <th className="px-4 py-2.5 text-right">Order qty</th>
                    <th className="px-4 py-2.5">Vendor</th>
                  </tr>
                }
              >
                {picks.map((p, i) => (
                  <tr key={p.itemId}>
                    <td className="px-4 py-3">
                      <input type="checkbox" checked={p.on} onChange={(e) => setPicks(picks.map((row, n) => (n === i ? { ...row, on: e.target.checked } : row)))} aria-label={`Include ${p.name}`} />
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium">{p.name}</span>
                      <span className="block text-[11px] text-[var(--muted)]">Reorder at {p.reorderLevel} {p.unit || ""} · sold {p.sold30} in 30 days · already on order {p.onOrder}</span>
                    </td>
                    <td className="px-4 py-3 text-right">{p.stock} {p.unit || ""}</td>
                    <td className="px-4 py-3 text-right">
                      <input value={p.qty} inputMode="decimal" onChange={(e) => setPicks(picks.map((row, n) => (n === i ? { ...row, qty: e.target.value } : row)))} className="w-20 rounded-lg border border-[var(--line)] px-2 py-1 text-right text-sm" />
                    </td>
                    <td className="px-4 py-3">
                      <select value={p.vendorId} onChange={(e) => setPicks(picks.map((row, n) => (n === i ? { ...row, vendorId: e.target.value } : row)))} className="w-full rounded-lg border border-[var(--line)] px-2 py-1 text-sm">
                        <option value="">Choose vendor</option>
                        {(home?.suppliers || []).map((v) => (
                          <option key={v.id} value={v.id}>{v.name}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            {picks.length > 0 && (
              <div className="border-t border-[var(--line)] px-4 py-3">
                <Button variant="primary" disabled={busy} onClick={() => void makeOrders()}>{busy ? "Saving…" : "Save draft purchase orders"}</Button>
              </div>
            )}
          </div>

          <div className="surface-card overflow-hidden">
            <div className="border-b border-[var(--line)] px-4 py-3">
              <h2 className="font-semibold">Purchase orders</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">Send the draft on WhatsApp or email. When the goods arrive, open it as a bill, check the lines, and publish. That is the moment stock and the amount owed change.</p>
            </div>
            {(home?.orders || []).length === 0 ? (
              <Empty title="No purchase orders">Save a draft from the suggestion list above.</Empty>
            ) : (
              <Table
                head={
                  <tr>
                    <th className="px-4 py-2.5">Order</th>
                    <th className="px-4 py-2.5">Vendor</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5" />
                  </tr>
                }
              >
                {home?.orders.map((o) => (
                  <tr key={o.id}>
                    <td className="px-4 py-3 font-semibold">{o.number}<span className="block text-[11px] font-normal text-[var(--muted)]">{fmtDate(o.order_date)} · {o.lines} items</span></td>
                    <td className="px-4 py-3">{o.supplier || "—"}</td>
                    <td className="px-4 py-3"><Badge tone={o.status === "billed" ? "green" : o.status === "cancelled" ? "red" : "amber"}>{o.status}{o.bill_number ? ` · ${o.bill_number}` : ""}</Badge></td>
                    <td className="px-4 py-3 text-right">{inrExact(Number(o.total))}</td>
                    <td className="px-4 py-3 text-right text-xs font-semibold">
                      {(o.status === "draft" || o.status === "issued") && (
                        <span className="flex flex-wrap justify-end gap-2">
                          <button type="button" className="text-[var(--brand)]" onClick={() => void sendOrder(o.id, "whatsapp")}>WhatsApp</button>
                          <button type="button" className="text-[var(--brand)]" onClick={() => void sendOrder(o.id, "email")}>Email</button>
                          <button type="button" className="text-[var(--brand)]" onClick={() => void receiveOrder(o.id)}>Goods arrived</button>
                          {o.status === "draft" && (
                            <button type="button" className="text-red-700" onClick={() => void post({ action: "order-status", id: o.id, step: "delete" }).then((d) => d && setMsg(`${o.number} removed.`))}>Delete</button>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        </div>
      )}

      {tab === "stock" && <StockPanel home={home} items={items} post={post} onMsg={setMsg} />}
      {tab === "returns" && <ReturnsPanel home={home} post={post} onMsg={setMsg} />}

      {home && (
        <BillEditor
          open={editor}
          draft={draft}
          startWithUpload={upload}
          vendors={home.suppliers}
          items={items}
          warehouses={home.warehouses}
          ownStateCode={ownState}
          onClose={() => setEditor(false)}
          onSaved={(text) => {
            setEditor(false);
            setMsg(text);
            void load();
          }}
          onVendorsChanged={async () => {
            await load();
          }}
          onItemsChanged={setItems}
        />
      )}
    </AppShell>
  );
}

function StockPanel({ home, items, post, onMsg }: { home: Home | null; items: ShopItem[]; post: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null>; onMsg: (s: string) => void }) {
  const [name, setName] = useState("");
  const [move, setMove] = useState({ itemId: "", fromId: "", toId: "", qty: "" });
  const field = "w-full rounded-xl border border-[var(--line)] px-3 py-2 text-sm";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <form
        className="surface-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void post({ action: "warehouse", name }).then((d) => d && (setName(""), onMsg("Godown added. Moving stock does not change what you own.")));
        }}
      >
        <h2 className="font-semibold">Godowns</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">The counter is the first godown. Add a store room, then move goods. The total you own stays the same.</p>
        <div className="mt-3 flex gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Store room" className={field} />
          <Button variant="primary">Add</Button>
        </div>
        <ul className="mt-3 text-sm">{(home?.warehouses || []).map((w) => <li key={w.id}>{w.name}{w.is_default ? " · default" : ""}</li>)}</ul>
      </form>
      <form
        className="surface-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void post({ action: "transfer", ...move, qty: Number(move.qty) }).then((d) => d && onMsg("Stock moved. The books did not change."));
        }}
      >
        <h2 className="font-semibold">Move stock</h2>
        <div className="mt-3 grid gap-2">
          <select required value={move.itemId} onChange={(e) => setMove({ ...move, itemId: e.target.value })} className={field}><option value="">Item</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
          <select required value={move.fromId} onChange={(e) => setMove({ ...move, fromId: e.target.value })} className={field}><option value="">From</option>{(home?.warehouses || []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          <select required value={move.toId} onChange={(e) => setMove({ ...move, toId: e.target.value })} className={field}><option value="">To</option>{(home?.warehouses || []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          <input required placeholder="Quantity" value={move.qty} onChange={(e) => setMove({ ...move, qty: e.target.value })} className={field} />
          <Button variant="primary">Move</Button>
        </div>
      </form>
    </div>
  );
}

function ReturnsPanel({ home, post, onMsg }: { home: Home | null; post: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null>; onMsg: (s: string) => void }) {
  const [ret, setRet] = useState({ invoiceId: "", description: "", qty: "1", rate: "" });
  const field = "w-full rounded-xl border border-[var(--line)] px-3 py-2 text-sm";
  return (
    <form
      className="surface-card max-w-lg p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void post({
          action: "return",
          invoiceId: ret.invoiceId || undefined,
          lines: [{ description: ret.description, qty: Number(ret.qty), rate: ret.rate === "" ? undefined : Number(ret.rate) }],
        }).then((d) => d && onMsg(`${d.number} put the goods back and reduced what that customer owes.`));
      }}
    >
      <h2 className="font-semibold">Customer returned goods</h2>
      <p className="mt-1 text-xs text-[var(--muted)]">Pick the original bill. The quantity returns to the shelf and the amount still due on that bill comes down, including GST.</p>
      <div className="mt-3 grid gap-2">
        <select value={ret.invoiceId} onChange={(e) => setRet({ ...ret, invoiceId: e.target.value })} className={field}>
          <option value="">Choose the bill</option>
          {(home?.openInvoices || []).map((inv) => (
            <option key={inv.id} value={inv.id}>{inv.number} · {inv.customer_name}</option>
          ))}
        </select>
        <input required placeholder="Item name" value={ret.description} onChange={(e) => setRet({ ...ret, description: e.target.value })} className={field} />
        <input required placeholder="Quantity" value={ret.qty} onChange={(e) => setRet({ ...ret, qty: e.target.value })} className={field} />
        <input placeholder="Sale price per unit" value={ret.rate} onChange={(e) => setRet({ ...ret, rate: e.target.value })} className={field} />
        <Button variant="primary">Record the return</Button>
      </div>
      {(home?.returns || []).length > 0 && (
        <ul className="mt-4 space-y-1 text-sm">
          {home?.returns.map((r) => (
            <li key={r.id} className="flex justify-between gap-3">
              <span>{r.number}</span>
              <a className="font-semibold text-[var(--brand)]" href={`/api/inventory/credit-note?id=${r.id}`} target="_blank" rel="noreferrer">Print credit note</a>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
