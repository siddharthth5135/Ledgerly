"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/SiteChrome";
import { inrExact } from "@/lib/format";
import { SALE_UNITS, canonicalUnit, unitPhrase } from "@/lib/units";
import { Alert, Badge, Button, Combobox, Dialog, Drawer, Empty, Field, Section, Stat, Table, imageToDataUrl, input } from "@/components/shop/ui";

type Product = {
  id: string;
  name: string;
  hsn: string | null;
  default_rate: string;
  purchase_rate: string;
  gst_percent: string;
  unit: string | null;
  stock_qty: string;
  reorder_level: string;
  supplier_name: string | null;
  track_stock: boolean;
  category: string | null;
  barcode: string | null;
  image_url: string | null;
  track_batch: boolean;
  track_serial: boolean;
  pack_unit: string | null;
  pack_size: string | null;
};
type Vendor = { id: string; name: string; gstin: string | null };

const SHOPS = [
  { id: "kirana", label: "Kirana / grocery", blurb: "Rice, oil, soap, biscuits" },
  { id: "hardware", label: "Hardware", blurb: "Cement, pipes, paint, tools" },
  { id: "garments", label: "Garments", blurb: "Shirts, fabric, stitched sets" },
  { id: "pharmacy", label: "Pharmacy", blurb: "Medicines and wellness" },
  { id: "wholesale", label: "Wholesale", blurb: "Cartons and trade packs" },
  { id: "factory", label: "Factory", blurb: "Godowns, packs, and batches" },
  { id: "electronics", label: "Electronics", blurb: "A serial number on each piece" },
  { id: "restaurant", label: "Restaurant", blurb: "Ingredients by kg or litre" },
  { id: "distributor", label: "Distributor", blurb: "Godowns and cartons" },
  { id: "services", label: "Services", blurb: "Jobs and contracts, no stock count" },
  { id: "other", label: "My own list", blurb: "Start empty and add what you sell" },
];

const CATEGORY_PRESETS: Record<string, string[]> = {
  kirana: ["Staples", "Oil and ghee", "Spices", "Snacks", "Beverages", "Personal care", "Household", "Dairy"],
  hardware: ["Cement", "Pipes and fittings", "Paint", "Tools", "Electrical", "Sanitary"],
  garments: ["Men", "Women", "Kids", "Fabric", "Accessories"],
  pharmacy: ["Tablets", "Syrups", "Injections", "Over the counter", "Surgical", "Wellness"],
  wholesale: ["FMCG", "Staples", "Beverages", "Household"],
  distributor: ["FMCG", "Staples", "Beverages", "Household"],
  factory: ["Raw material", "Packing material", "Finished goods", "Consumables"],
  electronics: ["Mobiles", "Accessories", "Appliances", "Spare parts"],
  restaurant: ["Vegetables", "Dairy", "Grains", "Spices", "Beverages", "Packaging"],
  services: ["Services", "Labour", "Contracts"],
  other: ["General"],
};

const PACK_UNITS = ["Carton", "Box", "Bag", "Case", "Dozen", "Bundle", "Strip", "Tray"];
const GST_RATES = ["0", "0.25", "3", "5", "12", "18", "28", "40"];

type Form = {
  name: string;
  category: string;
  unit: string;
  hsn: string;
  barcode: string;
  imageUrl: string;
  sale: string;
  purchase: string;
  gst: string;
  supplier: string;
  track: boolean;
  stock: string;
  reorder: string;
  usePack: boolean;
  packUnit: string;
  packSize: string;
  tracking: "none" | "batch" | "serial";
};

const blank: Form = {
  name: "",
  category: "",
  unit: "pc",
  hsn: "",
  barcode: "",
  imageUrl: "",
  sale: "",
  purchase: "",
  gst: "18",
  supplier: "",
  track: true,
  stock: "",
  reorder: "",
  usePack: false,
  packUnit: "Carton",
  packSize: "",
  tracking: "none",
};

function fromProduct(p: Product): Form {
  const size = Number(p.pack_size || 1);
  return {
    name: p.name,
    category: p.category || "",
    unit: canonicalUnit(p.unit),
    hsn: p.hsn || "",
    barcode: p.barcode || "",
    imageUrl: p.image_url || "",
    sale: String(Number(p.default_rate)),
    purchase: String(Number(p.purchase_rate)),
    gst: String(Number(p.gst_percent)),
    supplier: p.supplier_name || "",
    track: p.track_stock,
    stock: String(Number(p.stock_qty)),
    reorder: String(Number(p.reorder_level)),
    usePack: Boolean(p.pack_unit) && size > 1,
    packUnit: p.pack_unit || "Carton",
    packSize: size > 1 ? String(size) : "",
    tracking: p.track_serial ? "serial" : p.track_batch ? "batch" : "none",
  };
}

/** Shop-made EAN-13 starting with 2 (reserved for in-store codes). */
function makeBarcode() {
  const d = [2, ...Array.from({ length: 11 }, () => Math.floor(Math.random() * 10))];
  const sum = d.reduce((s, n, i) => s + n * (i % 2 ? 3 : 1), 0);
  return d.join("") + ((10 - (sum % 10)) % 10);
}

export default function ProductsPage() {
  const [shopType, setShopType] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [csv, setCsv] = useState("");

  const load = useCallback(async () => {
    const [res, inv] = await Promise.all([
      fetch("/api/products", { credentials: "include" }).then((r) => r.json()),
      fetch("/api/inventory?vendors=1", { credentials: "include" })
        .then((r) => r.json())
        .catch(() => ({ ok: false })),
    ]);
    if (res.ok) {
      setShopType(res.shopType ?? null);
      setProducts(res.products || []);
    } else setErr(res.error || "Could not load the shop");
    if (inv.ok) setVendors(inv.vendors || []);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = useMemo(() => {
    const set = new Set<string>(CATEGORY_PRESETS[shopType || "other"] || []);
    for (const p of products) if (p.category) set.add(p.category);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [products, shopType]);

  const isLow = (p: Product) => p.track_stock && Number(p.reorder_level) > 0 && Number(p.stock_qty) <= Number(p.reorder_level);
  const low = products.filter(isLow);
  const shown = products.filter((p) => {
    if (cat && (p.category || "") !== cat) return false;
    if (lowOnly && !isLow(p)) return false;
    const needle = q.trim().toLowerCase();
    return !needle || `${p.name} ${p.barcode || ""} ${p.hsn || ""} ${p.category || ""}`.toLowerCase().includes(needle);
  });
  const stockValue = products.reduce((s, p) => s + (p.track_stock ? Math.max(0, Number(p.stock_qty)) * Number(p.purchase_rate) : 0), 0);

  function openNew() {
    setForm({ ...blank, category: cat || "" });
    setFormErr(null);
    setEditing("new");
  }
  function openEdit(p: Product) {
    setForm(fromProduct(p));
    setFormErr(null);
    setEditing(p);
  }

  async function chooseShop(id: string) {
    setBusy(true);
    const res = await fetch("/api/products", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setup", shopType: id }),
    });
    const data = await res.json();
    setBusy(false);
    if (!data.ok) return setErr(data.error || "Could not set up the shop");
    await load();
    setMsg("Sample items are in. Change any name, price or GST before you bill a customer.");
  }

  async function addVendor(name: string) {
    const res = await fetch("/api/inventory", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "supplier", name }),
    });
    const data = await res.json();
    if (!data.ok) return setFormErr(data.error);
    setVendors((v) => [...v, { id: data.id, name, gstin: null }].sort((a, b) => a.name.localeCompare(b.name)));
    setForm((f) => ({ ...f, supplier: name }));
  }

  async function save() {
    if (busy) return;
    const f = form;
    if (!f.name.trim()) return setFormErr("Enter the item name.");
    if (!f.category) return setFormErr("Choose a category.");
    if (f.sale === "" || !(Number(f.sale) >= 0)) return setFormErr("Enter the selling price.");
    if (f.usePack && !(Number(f.packSize) > 1)) return setFormErr(`Enter how many ${unitPhrase(f.unit).replace("1 ", "")} are inside one ${f.packUnit.toLowerCase()}.`);
    if (editing === "new" && f.track && f.tracking === "none" && Number(f.stock) > 0 && !(Number(f.purchase) > 0)) {
      return setFormErr("Enter the purchase price. Opening stock is recorded in the books at that cost.");
    }
    setBusy(true);
    setFormErr(null);
    const isNew = editing === "new";
    const body = {
      ...(isNew ? {} : { id: (editing as Product).id }),
      name: f.name,
      category: f.category,
      unit: f.unit,
      hsn: f.hsn,
      barcode: f.barcode.trim(),
      imageUrl: f.imageUrl,
      sale: f.sale,
      purchase: f.purchase || "0",
      gst: f.gst,
      supplier: f.supplier,
      track: f.track,
      reorder: f.track ? f.reorder || "0" : "0",
      packUnit: f.usePack ? f.packUnit : "",
      packSize: f.usePack ? Number(f.packSize) : 1,
      trackBatch: f.track && f.tracking === "batch",
      trackSerial: f.track && f.tracking === "serial",
      ...(isNew ? { stock: f.track && f.tracking === "none" ? f.stock || "0" : "0" } : {}),
    };
    const res = await fetch("/api/products", {
      method: isNew ? "POST" : "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    setBusy(false);
    if (!data.ok) return setFormErr(data.error || "Could not save the item");
    setEditing(null);
    await load();
    setMsg(isNew ? `${f.name} added. Its price is for ${unitPhrase(f.unit)}; on a bill, quantity 8 charges it eight times.` : `${f.name} updated.`);
  }

  async function remove(p: Product) {
    const res = await fetch("/api/products", {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: p.id,
        name: p.name,
        hsn: p.hsn || "",
        sale: p.default_rate,
        purchase: p.purchase_rate,
        gst: p.gst_percent,
        unit: p.unit || "pc",
        reorder: p.reorder_level,
        supplier: p.supplier_name || "",
        track: p.track_stock,
        active: false,
      }),
    });
    const data = await res.json();
    if (!data.ok) return setErr(data.error || "Could not remove the item");
    await load();
    setMsg(`${p.name} is discontinued. Old bills keep it; new bills will not show it.`);
  }

  async function sendImport(payload: { text?: string; xlsxBase64?: string }) {
    setBusy(true);
    const res = await fetch("/api/products", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "import", ...payload }),
    });
    const data = await res.json();
    setBusy(false);
    if (!data.ok) return setErr(data.error || "Import failed");
    setImportOpen(false);
    setCsv("");
    await load();
    const skipped = Array.isArray(data.skipped) ? data.skipped.filter(Boolean) : [];
    setMsg(`Imported ${data.added || 0} new, updated ${data.updated || 0}.${skipped.length ? " " + skipped.slice(0, 3).join(" ") : ""}`);
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".xlsx")) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return sendImport({ xlsxBase64: btoa(binary) });
    }
    return sendImport({ text: await file.text() });
  }

  const dropping = products.find((p) => p.id === dropId) || null;
  const editingProduct = editing && editing !== "new" ? editing : null;
  const hasStock = Boolean(editingProduct && Number(editingProduct.stock_qty) > 0);
  const unitWord = unitPhrase(form.unit).replace("1 ", "");

  return (
    <AppShell title="Items" subtitle="Everything you buy and sell. The price is for one unit — 1 kg, 1 L or 1 pc — and the quantity on a bill multiplies it.">
      {!loaded ? (
        <div className="h-40 animate-pulse rounded-2xl bg-white/70" />
      ) : !shopType ? (
        <div className="surface-card p-6">
          <h2 className="text-lg font-semibold">What kind of business is this?</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">We add a few sample items and the right categories. You can change everything later in Settings.</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {SHOPS.map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={busy}
                onClick={() => chooseShop(s.id)}
                className="rounded-xl border border-[var(--line)] bg-white px-4 py-4 text-left transition hover:border-[var(--brand)] hover:shadow-sm"
              >
                <div className="font-semibold">{s.label}</div>
                <div className="mt-1 text-sm text-[var(--muted)]">{s.blurb}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {err && <Alert tone="error" onClose={() => setErr(null)}>{err}</Alert>}
          {msg && <Alert tone="success" onClose={() => setMsg(null)}>{msg}</Alert>}

          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Active items" value={String(products.length)} note={`${categories.filter((c) => products.some((p) => p.category === c)).length} categories in use`} />
            <Stat label="Stock value at cost" value={inrExact(stockValue)} note="Quantity on hand × purchase price" />
            <Stat label="Low stock" value={String(low.length)} tone={low.length ? "red" : undefined} note={low.length ? "At or below the reorder level" : "Nothing to reorder"} />
          </div>

          {low.length > 0 && (
            <Alert tone="warn">
              <span className="font-semibold">{low.length} item{low.length === 1 ? " is" : "s are"} running low:</span> {low.slice(0, 4).map((p) => p.name).join(", ")}
              {low.length > 4 ? ` and ${low.length - 4} more` : ""}.{" "}
              <Link href="/inventory?tab=reorder" className="font-semibold underline">
                Review the reorder list
              </Link>
            </Alert>
          )}

          <div className="surface-card overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, barcode or HSN" className={`${input} max-w-xs`} aria-label="Search items" />
              <select value={cat} onChange={(e) => setCat(e.target.value)} className={`${input} w-auto`} aria-label="Category filter">
                <option value="">All categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 px-1 text-sm text-slate-600">
                <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />
                Low stock only
              </label>
              <div className="ml-auto flex gap-2">
                <Button onClick={() => setImportOpen(true)}>Import</Button>
                <Button variant="primary" onClick={openNew}>
                  + New item
                </Button>
              </div>
            </div>

            {shown.length === 0 ? (
              <Empty
                title={products.length ? "No item matches" : "No items yet"}
                action={!products.length && <Button variant="primary" onClick={openNew}>+ New item</Button>}
              >
                {products.length ? "Clear the search or the filters." : "Add what you sell, or import your list from Excel, Vyapar or Tally."}
              </Empty>
            ) : (
              <Table
                head={
                  <tr>
                    <th className="px-4 py-2.5">Item</th>
                    <th className="px-4 py-2.5">Category</th>
                    <th className="px-4 py-2.5 text-right">Sells at</th>
                    <th className="px-4 py-2.5 text-right">Cost</th>
                    <th className="px-4 py-2.5 text-right">In stock</th>
                    <th className="px-4 py-2.5">Vendor</th>
                    <th className="px-4 py-2.5" />
                  </tr>
                }
              >
                {shown.map((p) => {
                  const lowRow = isLow(p);
                  const size = Number(p.pack_size || 1);
                  return (
                    <tr key={p.id} className="group hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <button type="button" onClick={() => openEdit(p)} className="flex items-center gap-3 text-left">
                          {p.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.image_url} alt="" className="h-10 w-10 shrink-0 rounded-lg border border-[var(--line)] object-cover" />
                          ) : (
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-sm font-semibold text-slate-500">
                              {p.name.slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <span>
                            <span className="block font-semibold text-[var(--ink)] group-hover:text-[var(--brand)]">{p.name}</span>
                            <span className="mt-0.5 flex flex-wrap gap-1 text-[11px] text-[var(--muted)]">
                              {p.barcode && <span>{p.barcode}</span>}
                              {p.hsn && <span>· HSN {p.hsn}</span>}
                              <span>· GST {Number(p.gst_percent)}%</span>
                            </span>
                            <span className="mt-1 flex flex-wrap gap-1">
                              {p.track_batch && <Badge tone="blue">Batch and expiry</Badge>}
                              {p.track_serial && <Badge tone="blue">Serial numbers</Badge>}
                              {p.pack_unit && size > 1 && (
                                <Badge>
                                  1 {p.pack_unit.toLowerCase()} = {size} {canonicalUnit(p.unit)}
                                </Badge>
                              )}
                              {!p.track_stock && <Badge>No stock count</Badge>}
                            </span>
                          </span>
                        </button>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{p.category || <span className="text-amber-700">Not set</span>}</td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        <span className="font-semibold">{inrExact(Number(p.default_rate))}</span>
                        <span className="block text-[11px] text-[var(--muted)]">per {unitPhrase(p.unit).replace("1 ", "")}</span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{inrExact(Number(p.purchase_rate))}</td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {p.track_stock ? (
                          <>
                            <span className={`font-semibold ${lowRow ? "text-red-700" : ""}`}>
                              {Number(p.stock_qty)} {canonicalUnit(p.unit)}
                            </span>
                            {lowRow && <span className="block text-[11px] font-semibold text-red-700">Reorder at {Number(p.reorder_level)}</span>}
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{p.supplier_name || "—"}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex justify-end gap-1 opacity-70 group-hover:opacity-100">
                          <Button size="sm" variant="ghost" onClick={() => openEdit(p)}>
                            Edit
                          </Button>
                          <Button size="sm" variant="ghost" className="text-red-700 hover:bg-red-50" onClick={() => setDropId(p.id)} aria-label={`Remove ${p.name}`}>
                            Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </div>
          <p className="text-xs text-[var(--muted)]">
            Stock goes up only through a <Link href="/inventory?tab=bills" className="font-semibold text-[var(--brand)]">purchase bill</Link> or a sales return, and down through a sale. To correct a count, damage or theft use{" "}
            <Link href="/inventory?tab=stock" className="font-semibold text-[var(--brand)]">Stock adjustments</Link>.
          </p>
        </div>
      )}

      <Drawer
        open={editing !== null}
        title={editing === "new" ? "New item" : `Edit ${editingProduct?.name || "item"}`}
        subtitle="Fields with * are needed."
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save item"}
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-6"
        >
          {formErr && <Alert tone="error">{formErr}</Alert>}
          <Section title="Basic details">
            <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Item name" required className="sm:col-span-2">
                  <input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} placeholder="Tata Salt 1 kg" />
                </Field>
                <Field label="Category" required hint="Choose one from your business list. Click the box and pick. Typing only searches that list.">
                  <Combobox
                    ariaLabel="Category"
                    value={form.category}
                    options={categories.map((c) => ({ value: c, label: c }))}
                    placeholder="Choose a category"
                    onChange={(v) => setForm({ ...form, category: v })}
                  />
                </Field>
                <Field label="Unit" required hint="The selling price is for one of this.">
                  <select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className={input}>
                    {SALE_UNITS.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.label.replace("1 ", "")}
                      </option>
                    ))}
                    {!SALE_UNITS.some((u) => u.id === form.unit) && <option value={form.unit}>{form.unit}</option>}
                  </select>
                </Field>
                <Field label="HSN / SAC code" hint="From the supplier's bill; needed on GST bills.">
                  <input value={form.hsn} inputMode="numeric" maxLength={8} onChange={(e) => setForm({ ...form, hsn: e.target.value.replace(/\D/g, "") })} className={input} placeholder="2501" />
                </Field>
                <Field label="Barcode" hint="Scan the code printed on the pack. No code? Make one and print it as a sticker.">
                  <div className="flex gap-2">
                    <input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value.replace(/\s/g, "") })} className={input} placeholder="8901234567890" />
                    <Button size="md" onClick={() => setForm({ ...form, barcode: makeBarcode() })}>
                      Make
                    </Button>
                  </div>
                </Field>
              </div>
              <div className="sm:w-36">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Photo</span>
                <label className="flex h-36 w-full cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed border-[var(--line-strong)] bg-slate-50 text-center text-xs text-[var(--muted)] hover:border-[var(--brand)]">
                  {form.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={form.imageUrl} alt="Item" className="h-full w-full object-cover" />
                  ) : (
                    <>
                      <span className="text-2xl text-slate-400">⊕</span>
                      Upload or take a photo
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) setForm({ ...form, imageUrl: await imageToDataUrl(file) });
                    }}
                  />
                </label>
                {form.imageUrl && (
                  <button type="button" className="mt-1 text-xs font-semibold text-red-700" onClick={() => setForm({ ...form, imageUrl: "" })}>
                    Remove photo
                  </button>
                )}
              </div>
            </div>
          </Section>

          <Section title="Sales and purchase">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={`Selling price per ${unitWord}`} required>
                <input inputMode="decimal" value={form.sale} onChange={(e) => setForm({ ...form, sale: e.target.value })} className={input} placeholder="0.00" />
              </Field>
              <Field label={`Purchase price per ${unitWord}`} hint="Updates itself from each purchase bill.">
                <input inputMode="decimal" value={form.purchase} onChange={(e) => setForm({ ...form, purchase: e.target.value })} className={input} placeholder="0.00" />
              </Field>
              <Field label="GST rate" required>
                <select value={form.gst} onChange={(e) => setForm({ ...form, gst: e.target.value })} className={input}>
                  {GST_RATES.map((r) => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Preferred vendor" className="sm:col-span-3" hint="The reorder list puts this item on this vendor's purchase order.">
                <Combobox
                  ariaLabel="Preferred vendor"
                  value={vendors.find((v) => v.name === form.supplier)?.id || ""}
                  options={vendors.map((v) => ({ value: v.id, label: v.name, hint: v.gstin || undefined }))}
                  placeholder="Select a vendor"
                  onChange={(id) => setForm({ ...form, supplier: vendors.find((v) => v.id === id)?.name || "" })}
                  onCreate={addVendor}
                  createLabel={(n) => `+ New vendor “${n}”`}
                />
              </Field>
            </div>
          </Section>

          <Section title="Inventory" description="Turn off for services and jobs that have no stock.">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={form.track} onChange={(e) => setForm({ ...form, track: e.target.checked })} />
              Track stock for this item
            </label>
            {form.track && (
              <div className="mt-4 space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  {editing === "new" ? (
                    <Field
                      label={`Opening stock (${unitWord})`}
                      hint={form.tracking === "none" ? "What is on the shelf today. Enter the purchase price too, so the books record this stock." : "Enter tracked stock on a purchase bill, where each batch or serial is written."}
                    >
                      <input inputMode="decimal" disabled={form.tracking !== "none"} value={form.tracking === "none" ? form.stock : ""} onChange={(e) => setForm({ ...form, stock: e.target.value })} className={input} placeholder="0" />
                    </Field>
                  ) : (
                    <Field label="In stock now" hint="Change it through a purchase bill or a stock adjustment, so the history stays right.">
                      <input disabled value={`${Number(editingProduct?.stock_qty || 0)} ${unitWord}`} className={input} />
                    </Field>
                  )}
                  <Field label={`Reorder level (${unitWord})`} hint="At or below this, the item shows on the reorder list.">
                    <input inputMode="decimal" value={form.reorder} onChange={(e) => setForm({ ...form, reorder: e.target.value })} className={input} placeholder="0" />
                  </Field>
                </div>

                <div className="rounded-xl border border-[var(--line)] p-4">
                  <label className="flex items-center gap-2 text-sm font-semibold">
                    <input type="checkbox" checked={form.usePack} onChange={(e) => setForm({ ...form, usePack: e.target.checked })} />
                    I buy this in packs
                  </label>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    The vendor bills cartons; you sell pieces. On a purchase bill, 2 cartons of 24 add 48 {unitWord} to stock.
                  </p>
                  {form.usePack && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                      <span>1</span>
                      <select value={form.packUnit} onChange={(e) => setForm({ ...form, packUnit: e.target.value })} className={`${input} w-32`} aria-label="Pack type">
                        {PACK_UNITS.map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                      <span>=</span>
                      <input inputMode="numeric" value={form.packSize} onChange={(e) => setForm({ ...form, packSize: e.target.value.replace(/[^\d.]/g, "") })} className={`${input} w-24`} placeholder="24" aria-label="Pieces in one pack" />
                      <span>{unitWord}</span>
                    </div>
                  )}
                </div>

                <fieldset className="rounded-xl border border-[var(--line)] p-4">
                  <legend className="px-1 text-sm font-semibold">Track each unit by</legend>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {(
                      [
                        { id: "none", title: "Quantity only", text: "Most items. Stock is a number." },
                        { id: "batch", title: "Batch and expiry", text: "Medicines, food. Sells the earliest expiry first." },
                        { id: "serial", title: "Serial number", text: "Phones, appliances. One number per piece." },
                      ] as const
                    ).map((o) => {
                      const locked = hasStock && o.id !== form.tracking && o.id !== "none" && editingProduct && !(o.id === "batch" ? editingProduct.track_batch : editingProduct.track_serial);
                      return (
                        <label
                          key={o.id}
                          className={`cursor-pointer rounded-lg border p-3 text-sm transition ${form.tracking === o.id ? "border-[var(--brand)] bg-[var(--brand-soft)]" : "border-[var(--line)]"} ${locked ? "cursor-not-allowed opacity-50" : ""}`}
                        >
                          <input type="radio" name="tracking" className="sr-only" disabled={Boolean(locked)} checked={form.tracking === o.id} onChange={() => setForm({ ...form, tracking: o.id })} />
                          <span className="block font-semibold">{o.title}</span>
                          <span className="mt-0.5 block text-xs text-[var(--muted)]">{o.text}</span>
                        </label>
                      );
                    })}
                  </div>
                  {hasStock && <p className="mt-2 text-xs text-[var(--muted)]">Batch or serial tracking can be switched on only while stock is 0, because the stock on the shelf has no batch or serial written on it.</p>}
                </fieldset>
              </div>
            )}
          </Section>
          <button type="submit" className="hidden" />
        </form>
      </Drawer>

      <Drawer
        open={importOpen}
        title="Import items"
        subtitle="From Excel, Vyapar or Tally"
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <Button onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !csv.trim()} onClick={() => void sendImport({ text: csv })}>
              Import rows
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--muted)]">
          Copy the cells from Excel and paste them, or choose a .csv or .xlsx file. A column called Name, Item or Particulars is enough. Prices like ₹1,400 and GST like 18% are read correctly. The same item name updates price and stock.
        </p>
        <textarea
          value={csv}
          onChange={(e) => setCsv(e.target.value)}
          rows={10}
          placeholder={"Item name\tHSN\tSelling price\tPurchase price\tStock\nGroundnut 500 g\t2008\t90\t70\t12"}
          className="mt-3 w-full rounded-lg border border-[var(--line)] px-3 py-2 font-mono text-xs"
        />
        <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-[var(--line)] px-4 py-2 text-sm font-semibold hover:bg-slate-50">
          Choose file
          <input
            type="file"
            accept=".csv,.txt,.tsv,.xlsx,text/csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              void importFile(file);
            }}
          />
        </label>
      </Drawer>

      <Dialog
        open={Boolean(dropping)}
        title={`Remove ${dropping?.name}?`}
        onClose={() => setDropId(null)}
        actions={
          <>
            <Button onClick={() => setDropId(null)}>Keep it</Button>
            <Button
              variant="primary"
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                const item = dropping!;
                setDropId(null);
                void remove(item);
              }}
            >
              Discontinue
            </Button>
          </>
        }
      >
        It will no longer appear when you make a bill. Past bills and stock history keep it.
      </Dialog>
    </AppShell>
  );
}
