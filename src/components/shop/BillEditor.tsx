"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { inrExact } from "@/lib/format";
import { GST_STATES } from "@/lib/gst-states";
import { canonicalUnit } from "@/lib/units";
import { Alert, Badge, Button, Combobox, Drawer, Field, input } from "./ui";
import { VendorForm } from "./VendorsTab";
import { today, type BillDraft, type ShopItem, type Vendor } from "./types";

type Line = {
  key: number;
  itemId: string;
  qty: string;
  rate: string;
  gst: string;
  asPack: boolean;
  batchNo: string;
  expiry: string;
  serials: string;
  scanned?: string;
};

type Scan = {
  method: string;
  vendor: { name: string; gstin: string; state: string; phone: string; matchedId: string | null };
  billNo: string;
  billDate: string;
  dueDate: string;
  lines: { description: string; hsn: string; qty: number; unit: string; rate: number; gstPercent: number | null; amount: number; itemId: string | null }[];
  taxable: number | null;
  tax: number | null;
  total: number | null;
  checks: { label: string; ok: boolean }[];
};

let seq = 1;
const newLine = (p: Partial<Line> = {}): Line => ({ key: seq++, itemId: "", qty: "1", rate: "", gst: "", asPack: false, batchNo: "", expiry: "", serials: "", ...p });
const r2 = (n: number) => Math.round(n * 100) / 100;

function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function serialCount(raw: string) {
  return raw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).length;
}

export function BillEditor({
  open,
  draft,
  startWithUpload,
  vendors,
  items,
  warehouses,
  ownStateCode,
  onClose,
  onSaved,
  onVendorsChanged,
  onItemsChanged,
}: {
  open: boolean;
  draft: BillDraft | null;
  startWithUpload: boolean;
  vendors: Vendor[];
  items: ShopItem[];
  warehouses: { id: string; name: string; is_default: boolean }[];
  ownStateCode: string;
  onClose: () => void;
  onSaved: (msg: string) => void;
  onVendorsChanged: () => Promise<void>;
  onItemsChanged: (items: ShopItem[]) => void;
}) {
  const [supplierId, setSupplierId] = useState("");
  const [vendorBillNo, setVendorBillNo] = useState("");
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState("");
  const [dueTouched, setDueTouched] = useState(false);
  const [warehouseId, setWarehouseId] = useState("");
  const [notes, setNotes] = useState("");
  const [paid, setPaid] = useState("");
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [preview, setPreview] = useState<{ url: string; pdf: boolean } | null>(null);
  const [showUpload, setShowUpload] = useState(false);
  const [camera, setCamera] = useState(false);
  const [vendorForm, setVendorForm] = useState<{ name?: string; gstin?: string; phone?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setScan(null);
    setPreview(null);
    setShowUpload(startWithUpload);
    setSupplierId(draft?.supplierId || "");
    setVendorBillNo(draft?.vendorBillNo || "");
    setBillDate(draft?.billDate || today());
    setDueDate(draft?.dueDate || "");
    setDueTouched(Boolean(draft?.dueDate));
    setWarehouseId(draft?.warehouseId || "");
    setNotes(draft?.notes || "");
    setPaid("");
    setLines(
      draft?.lines.length
        ? draft.lines.map((l) => newLine({ ...l, asPack: Boolean(l.asPack), batchNo: l.batchNo || "", expiry: l.expiry || "", serials: l.serials || "" }))
        : [newLine()]
    );
  }, [open, draft, startWithUpload]);

  const vendor = vendors.find((v) => v.id === supplierId);
  useEffect(() => {
    if (!dueTouched) setDueDate(vendor?.payment_days ? addDays(billDate, vendor.payment_days) : billDate);
  }, [vendor, billDate, dueTouched]);

  const vendorState = vendor?.gstin?.slice(0, 2) || GST_STATES.find((s) => s.name === vendor?.state)?.code || ownStateCode;
  const interState = Boolean(ownStateCode && vendorState && vendorState !== ownStateCode);

  const priced = lines.map((l) => {
    const item = items.find((i) => i.id === l.itemId);
    const qty = Number(l.qty) || 0;
    const rate = l.rate === "" ? Number(item?.purchase_rate || 0) : Number(l.rate) || 0;
    const gst = l.gst === "" ? Number(item?.gst_percent || 0) : Number(l.gst) || 0;
    const amount = r2(qty * rate);
    return { line: l, item, qty, rate, gst, amount, tax: r2((amount * gst) / 100) };
  });
  const taxable = r2(priced.reduce((s, p) => s + p.amount, 0));
  const tax = r2(priced.reduce((s, p) => s + p.tax, 0));
  const total = r2(taxable + tax);
  const balance = r2(total - (Number(paid) || 0));

  const itemOptions = useMemo(
    () =>
      items.map((i) => ({
        value: i.id,
        label: i.name,
        hint: [i.barcode, i.hsn ? `HSN ${i.hsn}` : "", `stock ${Number(i.stock_qty)} ${canonicalUnit(i.unit)}`].filter(Boolean).join(" · "),
      })),
    [items]
  );
  const vendorOptions = vendors.map((v) => ({ value: v.id, label: v.name, hint: [v.gstin, v.state].filter(Boolean).join(" · ") || undefined }));

  const patch = (key: number, next: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...next } : l)));

  async function readBill(file: File) {
    setErr(null);
    setScanning(true);
    setShowUpload(false);
    const url = URL.createObjectURL(file);
    setPreview({ url, pdf: file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf") });
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/inventory/scan", { method: "POST", body: fd, credentials: "include" })
      .then((r) => r.json())
      .catch(() => ({ ok: false, error: "The bill could not be uploaded. Check the connection and try again." }));
    setScanning(false);
    if (!res.ok) {
      setErr(res.error || "The bill could not be read.");
      return;
    }
    const s = res.scan as Scan;
    setScan(s);
    if (s.vendor.matchedId) setSupplierId(s.vendor.matchedId);
    if (s.billNo) setVendorBillNo(s.billNo);
    if (s.billDate) setBillDate(s.billDate);
    if (s.dueDate) {
      setDueDate(s.dueDate);
      setDueTouched(true);
    }
    if (s.lines.length) {
      setLines(
        s.lines.map((l) =>
          newLine({
            itemId: l.itemId || "",
            qty: String(l.qty),
            rate: String(l.rate),
            gst: l.gstPercent != null ? String(l.gstPercent) : "",
            scanned: [l.description, l.hsn && `HSN ${l.hsn}`, l.unit].filter(Boolean).join(" · "),
          })
        )
      );
    }
  }

  async function createItem(name: string, key: number) {
    const line = lines.find((l) => l.key === key);
    const res = await fetch("/api/products", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, purchase: line?.rate || "0", sale: line?.rate || "0", gst: line?.gst || "18", unit: "pc", category: "General", stock: "0", track: true }),
    }).then((r) => r.json());
    if (!res.ok) return setErr(res.error || "Could not add the item");
    onItemsChanged(res.products);
    const made = (res.products as ShopItem[]).find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
    if (made) patch(key, { itemId: made.id, gst: line?.gst || String(Number(made.gst_percent)) });
  }

  function validate() {
    if (!supplierId) return "Choose the vendor who sent this bill.";
    const used = priced.filter((p) => p.line.itemId || p.line.scanned);
    if (!used.length) return "Add at least one item.";
    for (const p of used) {
      if (!p.item) return `Pick the shop item for “${p.line.scanned || "a line"}”.`;
      if (!(p.qty > 0)) return `Enter the quantity of ${p.item.name}.`;
      if (p.item.track_batch && !p.line.batchNo.trim()) return `${p.item.name} needs its batch number (printed on the pack).`;
      if (p.item.track_serial) {
        const n = serialCount(p.line.serials);
        const want = p.line.asPack ? p.qty * Math.max(1, Number(p.item.pack_size || 1)) : p.qty;
        if (n !== want) return `${p.item.name}: enter ${want} serial number${want === 1 ? "" : "s"}, one for each piece (${n} entered).`;
      }
    }
    if (dueDate && dueDate < billDate) return "The due date cannot be before the bill date.";
    if ((Number(paid) || 0) > total + 0.001) return "Paid now is more than the bill total.";
    return null;
  }

  async function save(post: boolean) {
    if (busy) return;
    const problem = validate();
    if (problem) return setErr(problem);
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/inventory", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "purchase",
        id: draft?.id,
        post,
        supplierId,
        vendorBillNo,
        billDate,
        dueDate: dueDate || undefined,
        warehouseId: warehouseId || undefined,
        orderId: draft?.orderId,
        source: scan || draft?.source === "scan" ? "scan" : undefined,
        notes,
        amountPaid: Number(paid) || 0,
        lines: priced
          .filter((p) => p.item)
          .map((p) => ({
            itemId: p.item!.id,
            qty: p.qty,
            asPack: p.line.asPack,
            rate: p.rate,
            gst: p.gst,
            batchNo: p.line.batchNo,
            expiry: p.line.expiry,
            serials: p.line.serials,
          })),
      }),
    }).then((r) => r.json());
    setBusy(false);
    if (!res.ok) return setErr(res.error || "Could not save the bill");
    const n = res.bill?.number || "Bill";
    onSaved(
      post
        ? `${n} saved. ${priced.filter((p) => p.item).length} item${priced.length === 1 ? "" : "s"} added to stock, and ${inrExact(Math.max(0, balance))} is owed to ${vendor?.name}.`
        : `${n} saved as a draft. Stock and the amount owed change only when you publish it.`
    );
  }

  const failing = scan?.checks.filter((c) => !c.ok) || [];
  const wide = Boolean(preview);

  return (
    <Drawer
      open={open}
      title={draft?.id ? "Edit draft bill" : draft?.orderNumber ? `Bill for ${draft.orderNumber}` : "New purchase bill"}
      subtitle="Publishing adds the items to stock and what you owe the vendor, in one step."
      onClose={onClose}
      width={wide ? "max-w-[min(96vw,1400px)]" : "max-w-5xl"}
      footer={
        <>
          <span className="mr-auto text-sm text-[var(--muted)]">
            Total <span className="font-semibold text-[var(--ink)]">{inrExact(total)}</span>
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button disabled={busy || scanning} onClick={() => void save(false)}>
            Save as draft
          </Button>
          <Button variant="primary" disabled={busy || scanning} onClick={() => void save(true)}>
            {busy ? "Saving…" : "Save and publish"}
          </Button>
        </>
      }
    >
      <div className={wide ? "grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" : ""}>
        {preview && (
          <div className="lg:sticky lg:top-0 lg:self-start">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Vendor&apos;s bill</span>
              <Button size="sm" variant="ghost" onClick={() => setShowUpload(true)}>
                Use a different file
              </Button>
            </div>
            {preview.pdf ? (
              <iframe src={preview.url} title="Uploaded bill" className="h-[70vh] w-full rounded-xl border border-[var(--line)]" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview.url} alt="Uploaded bill" className="max-h-[75vh] w-full rounded-xl border border-[var(--line)] object-contain" />
            )}
          </div>
        )}

        <div className="min-w-0 space-y-5">
          {!preview && !draft?.orderId && !draft?.id && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-[var(--line-strong)] bg-slate-50 px-4 py-3">
              <div className="mr-auto">
                <p className="text-sm font-semibold">Have the vendor&apos;s bill?</p>
                <p className="text-xs text-[var(--muted)]">Upload it or take a photo. The vendor, bill number, date and items are filled in for you to check.</p>
              </div>
              <Button variant="primary" onClick={() => setShowUpload(true)}>
                Upload or photograph bill
              </Button>
            </div>
          )}

          {scanning && (
            <Alert tone="info">
              <span className="font-semibold">Reading the bill…</span> This takes 5 to 15 seconds for a photo.
            </Alert>
          )}
          {err && <Alert tone="error" onClose={() => setErr(null)}>{err}</Alert>}

          {scan && (
            <div className={`rounded-xl border px-4 py-3 text-sm ${failing.length ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
              <p className="font-semibold">
                {failing.length ? "Read from the bill — check the highlighted parts before saving." : "Read from the bill. Every total on the bill matches the lines."}
              </p>
              <ul className="mt-1.5 space-y-0.5 text-xs">
                {scan.checks.map((c, i) => (
                  <li key={i} className={c.ok ? "text-emerald-800" : "text-amber-900"}>
                    {c.ok ? "✓" : "!"} {c.label}
                  </li>
                ))}
                {scan.total != null && (
                  <li className={Math.abs(scan.total - total) <= 1 ? "text-emerald-800" : "text-amber-900"}>
                    {Math.abs(scan.total - total) <= 1 ? "✓" : "!"} Bill total {inrExact(scan.total)} · this form {inrExact(total)}
                  </li>
                )}
              </ul>
              <p className="mt-2 text-[11px] text-[var(--muted)]">Nothing is saved until you press Save. Change any value that differs from the paper bill.</p>
            </div>
          )}

          {scan && !scan.vendor.matchedId && (scan.vendor.name || scan.vendor.gstin) && !supplierId && (
            <Alert tone="warn">
              <span className="font-semibold">New vendor on this bill:</span> {scan.vendor.name || "name not read"}
              {scan.vendor.gstin ? ` · GSTIN ${scan.vendor.gstin}` : ""}.{" "}
              <button type="button" className="font-semibold underline" onClick={() => setVendorForm({ name: scan.vendor.name, gstin: scan.vendor.gstin, phone: scan.vendor.phone })}>
                Add this vendor
              </button>{" "}
              or pick an existing one below.
            </Alert>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Vendor" required className="sm:col-span-2 lg:col-span-1">
              <Combobox
                ariaLabel="Vendor"
                value={supplierId}
                options={vendorOptions}
                placeholder="Select a vendor"
                invalid={Boolean(err && !supplierId)}
                onChange={setSupplierId}
                onCreate={(name) => setVendorForm({ name })}
                createLabel={(n) => `+ New vendor “${n}”`}
              />
              {vendor && (
                <span className="mt-1 block text-[11px] text-[var(--muted)]">
                  {vendor.gstin || "Unregistered"} · {vendor.state || "state not set"} · {interState ? "IGST (other state)" : "CGST + SGST"}
                </span>
              )}
            </Field>
            <Field label="Vendor's bill number" hint="Printed on their bill. Stops the same bill being entered twice.">
              <input value={vendorBillNo} onChange={(e) => setVendorBillNo(e.target.value)} className={input} placeholder="INV/1234" />
            </Field>
            <Field label="Godown" hint="Where the goods are kept.">
              <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className={input}>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.is_default ? "" : w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Bill date" required>
              <input type="date" value={billDate} max={today()} onChange={(e) => setBillDate(e.target.value)} className={input} />
            </Field>
            <Field label="Due date" hint={vendor?.payment_days ? `${vendor.payment_days} days from the bill date` : "Payment terms are on the vendor"}>
              <input
                type="date"
                value={dueDate}
                min={billDate}
                onChange={(e) => {
                  setDueDate(e.target.value);
                  setDueTouched(true);
                }}
                className={input}
              />
            </Field>
            {draft?.orderNumber && (
              <Field label="Purchase order">
                <input disabled value={draft.orderNumber} className={input} />
              </Field>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-8 px-2 py-2 text-left">#</th>
                  <th className="px-2 py-2 text-left">Item</th>
                  <th className="w-28 px-2 py-2 text-right">Quantity</th>
                  <th className="w-28 px-2 py-2 text-right">Rate</th>
                  <th className="w-24 px-2 py-2 text-right">GST</th>
                  <th className="w-28 px-2 py-2 text-right">Amount</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {priced.map((p, idx) => {
                  const l = p.line;
                  const it = p.item;
                  const size = Math.max(1, Number(it?.pack_size || 1));
                  const unit = canonicalUnit(it?.unit);
                  const pieces = l.asPack ? p.qty * size : p.qty;
                  return (
                    <tr key={l.key} className="align-top">
                      <td className="px-2 py-2.5 text-xs text-slate-400">{idx + 1}</td>
                      <td className="px-2 py-2">
                        <Combobox
                          ariaLabel={`Item on line ${idx + 1}`}
                          value={l.itemId}
                          options={itemOptions}
                          placeholder="Type or scan an item"
                          invalid={Boolean(l.scanned && !l.itemId)}
                          onChange={(v) => {
                            const chosen = items.find((i) => i.id === v);
                            patch(l.key, { itemId: v, rate: l.rate || (chosen ? String(Number(chosen.purchase_rate)) : ""), gst: l.gst || (chosen ? String(Number(chosen.gst_percent)) : "") });
                          }}
                          onCreate={(name) => createItem(name, l.key)}
                          createLabel={(n) => `+ New item “${n}”`}
                        />
                        {l.scanned && <p className={`mt-1 text-[11px] ${l.itemId ? "text-[var(--muted)]" : "font-semibold text-amber-800"}`}>On the bill: {l.scanned}</p>}
                        {it && (
                          <div className="mt-2 space-y-2">
                            {it.pack_unit && size > 1 && (
                              <label className="flex items-center gap-2 text-xs text-slate-600">
                                <input type="checkbox" checked={l.asPack} onChange={(e) => patch(l.key, { asPack: e.target.checked })} />
                                Quantity is in {it.pack_unit.toLowerCase()}s of {size} {unit}
                              </label>
                            )}
                            {it.track_batch && (
                              <div className="grid grid-cols-2 gap-2">
                                <input value={l.batchNo} onChange={(e) => patch(l.key, { batchNo: e.target.value })} placeholder="Batch no. *" className={`${input} h-8 text-xs`} aria-label="Batch number" />
                                <input type="date" value={l.expiry} onChange={(e) => patch(l.key, { expiry: e.target.value })} className={`${input} h-8 text-xs`} aria-label="Expiry date" />
                              </div>
                            )}
                            {it.track_serial && (
                              <textarea
                                value={l.serials}
                                rows={2}
                                onChange={(e) => patch(l.key, { serials: e.target.value })}
                                placeholder={`${pieces || 1} serial / IMEI number${pieces === 1 ? "" : "s"}, one per line`}
                                className={`${input} h-auto py-1.5 font-mono text-xs`}
                                aria-label="Serial numbers"
                              />
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <input inputMode="decimal" value={l.qty} onChange={(e) => patch(l.key, { qty: e.target.value })} className={`${input} text-right`} aria-label="Quantity" />
                        <span className="mt-1 block text-right text-[11px] text-[var(--muted)]">
                          {l.asPack ? `= ${pieces} ${unit}` : unit}
                        </span>
                      </td>
                      <td className="px-2 py-2">
                        <input inputMode="decimal" value={l.rate} placeholder={it ? String(Number(it.purchase_rate)) : "0.00"} onChange={(e) => patch(l.key, { rate: e.target.value })} className={`${input} text-right`} aria-label="Rate" />
                        <span className="mt-1 block text-right text-[11px] text-[var(--muted)]">per {l.asPack ? it?.pack_unit?.toLowerCase() : unit}</span>
                      </td>
                      <td className="px-2 py-2">
                        <select value={l.gst === "" ? String(Number(it?.gst_percent || 0)) : l.gst} onChange={(e) => patch(l.key, { gst: e.target.value })} className={`${input} px-2 text-right`} aria-label="GST rate">
                          {["0", "0.25", "3", "5", "12", "18", "28", "40"].map((g) => (
                            <option key={g} value={g}>
                              {g}%
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2.5 text-right font-semibold tabular-nums">{inrExact(p.amount)}</td>
                      <td className="px-1 py-2">
                        <button
                          type="button"
                          aria-label={`Remove line ${idx + 1}`}
                          disabled={lines.length === 1}
                          onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-lg text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="border-t border-[var(--line)] px-3 py-2">
              <Button size="sm" variant="ghost" onClick={() => setLines((ls) => [...ls, newLine()])}>
                + Add another line
              </Button>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-[1fr_320px]">
            <Field label="Notes" hint="Only for you. Not printed anywhere.">
              <textarea value={notes} rows={3} onChange={(e) => setNotes(e.target.value)} className={`${input} h-auto py-2`} placeholder="Truck number, who received the goods…" />
            </Field>
            <div className="rounded-xl bg-slate-50 p-4 text-sm">
              <div className="flex justify-between py-1">
                <span className="text-slate-600">Sub total</span>
                <span className="tabular-nums">{inrExact(taxable)}</span>
              </div>
              {interState ? (
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">IGST</span>
                  <span className="tabular-nums">{inrExact(tax)}</span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-600">CGST</span>
                    <span className="tabular-nums">{inrExact(r2(tax / 2))}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-600">SGST</span>
                    <span className="tabular-nums">{inrExact(r2(tax - r2(tax / 2)))}</span>
                  </div>
                </>
              )}
              <div className="mt-1 flex justify-between border-t border-[var(--line)] pt-2 text-base font-semibold">
                <span>Total</span>
                <span className="tabular-nums">{inrExact(total)}</span>
              </div>
              <label className="mt-3 flex items-center justify-between gap-3">
                <span className="text-slate-600">Paid now</span>
                <input inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder="0.00" className={`${input} h-9 w-32 text-right`} aria-label="Paid now" />
              </label>
              <div className="mt-2 flex justify-between font-semibold">
                <span>Balance due</span>
                <span className={`tabular-nums ${balance > 0 ? "text-red-700" : "text-emerald-700"}`}>{inrExact(Math.max(0, balance))}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {showUpload && <UploadChooser onClose={() => setShowUpload(false)} onFile={(f) => void readBill(f)} onCamera={() => (setShowUpload(false), setCamera(true))} />}
      {camera && <CameraCapture onClose={() => setCamera(false)} onPhoto={(f) => (setCamera(false), void readBill(f))} />}

      <VendorForm
        open={vendorForm !== null}
        vendor={null}
        initial={vendorForm || undefined}
        onClose={() => setVendorForm(null)}
        onSaved={async (id) => {
          setVendorForm(null);
          await onVendorsChanged();
          setSupplierId(id);
        }}
      />
    </Drawer>
  );
}

function UploadChooser({ onClose, onFile, onCamera }: { onClose: () => void; onFile: (f: File) => void; onCamera: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const mobile = typeof navigator !== "undefined" && /android|iphone|ipad|mobile/i.test(navigator.userAgent);
  const take = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) onFile(f);
  };
  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Add the vendor's bill" className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-semibold">Add the vendor&apos;s bill</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">A PDF from the vendor reads exactly. For paper, take the photo from straight above in good light.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-xl leading-none text-slate-400 hover:text-slate-700">
            ×
          </button>
        </div>
        <div
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files?.[0];
            if (f) onFile(f);
          }}
          className={`mt-5 grid gap-3 rounded-xl border-2 border-dashed p-4 sm:grid-cols-2 ${drag ? "border-[var(--brand)] bg-[var(--brand-soft)]" : "border-[var(--line)]"}`}
        >
          <button type="button" onClick={() => fileRef.current?.click()} className="rounded-xl border border-[var(--line)] bg-white p-4 text-left transition hover:border-[var(--brand)] hover:shadow-sm">
            <span className="text-2xl">📄</span>
            <span className="mt-2 block font-semibold">Upload file</span>
            <span className="block text-xs text-[var(--muted)]">PDF, JPG or PNG up to 10 MB. Or drop it here.</span>
          </button>
          <button type="button" onClick={() => (mobile ? photoRef.current?.click() : onCamera())} className="rounded-xl border border-[var(--line)] bg-white p-4 text-left transition hover:border-[var(--brand)] hover:shadow-sm">
            <span className="text-2xl">📷</span>
            <span className="mt-2 block font-semibold">Take photo</span>
            <span className="block text-xs text-[var(--muted)]">Use the {mobile ? "phone" : "computer"} camera.</span>
          </button>
        </div>
        <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={take} />
        <input ref={photoRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={take} />
      </div>
    </div>
  );
}

function CameraCapture({ onClose, onPhoto }: { onClose: () => void; onPhoto: (f: File) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const stream = useRef<MediaStream | null>(null);

  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (stop) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play();
        }
      } catch {
        setError("The camera could not start. Allow camera access in the browser, or use Upload file.");
      }
    })();
    return () => {
      stop = true;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function snap() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => b && onPhoto(new File([b], "bill-photo.jpg", { type: "image/jpeg" })), "image/jpeg", 0.92);
  }

  return (
    <div className="fixed inset-0 z-[66] flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-white p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Hold the whole bill inside the frame</h2>
          <button type="button" onClick={onClose} aria-label="Close camera" className="text-xl leading-none text-slate-400 hover:text-slate-700">
            ×
          </button>
        </div>
        {error ? (
          <Alert tone="error">{error}</Alert>
        ) : (
          <video ref={video} playsInline muted className="aspect-video w-full rounded-xl bg-black object-contain" />
        )}
        <div className="mt-3 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={Boolean(error)} onClick={snap}>
            Capture
          </Button>
        </div>
      </div>
    </div>
  );
}

export function BillStatus({ status, canCancel }: { status: string; canCancel?: boolean }) {
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "cancelled") return <Badge tone="red">Cancelled</Badge>;
  return <Badge tone={canCancel ? "blue" : "green"}>{canCancel ? "Published" : "Published · in use"}</Badge>;
}
