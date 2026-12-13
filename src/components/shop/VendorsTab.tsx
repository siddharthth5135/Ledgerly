"use client";

import { useEffect, useState } from "react";
import { inrExact } from "@/lib/format";
import { GSTIN_PATTERN, GST_STATES, stateFromGstin } from "@/lib/gst-states";
import { Alert, Badge, Button, Dialog, Drawer, Empty, Field, Section, Table, input } from "./ui";
import { fmtDate, type Post, type Vendor } from "./types";

type Check = {
  gstin: string;
  validFormat: boolean;
  validChecksum: boolean;
  source: string;
  legalName: string | null;
  tradeName: string | null;
  registration: string | null;
  state: string;
  pan: string;
  kind: string;
  network: { trustScore: number; riskLevel: string; badge: string; city: string } | null;
  history: { purchaseBills: number; purchased: number; lastPurchase: string | null; salesBills: number; sold: number; lastSale: string | null; customerName: string | null };
  savedAs: { id: string; name: string } | null;
};

const empty = { name: "", contactPerson: "", phone: "", email: "", gstin: "", state: "", address: "", paymentDays: "0" };

export function VendorForm({
  open,
  vendor,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  vendor: Vendor | null;
  initial?: Partial<typeof empty>;
  onClose: () => void;
  onSaved: (id: string, name: string) => void;
}) {
  const [f, setF] = useState(empty);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setCheck(null);
    setF(
      vendor
        ? {
            name: vendor.name,
            contactPerson: vendor.contact_person || "",
            phone: vendor.phone || "",
            email: vendor.email || "",
            gstin: vendor.gstin || "",
            state: vendor.state || "",
            address: vendor.address || "",
            paymentDays: String(vendor.payment_days || 0),
          }
        : { ...empty, ...initial }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, vendor]);

  const gstin = f.gstin.trim().toUpperCase();
  const gstinReady = GSTIN_PATTERN.test(gstin);

  useEffect(() => {
    if (!open || !gstinReady) {
      setCheck(null);
      return;
    }
    let live = true;
    setChecking(true);
    const t = setTimeout(async () => {
      const res = await fetch("/api/inventory", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check-gstin", gstin }),
      }).then((r) => r.json());
      if (!live) return;
      setChecking(false);
      if (res.ok) {
        setCheck(res.check);
        if (res.check.validChecksum) setF((x) => ({ ...x, state: res.check.state || x.state, name: x.name || res.check.legalName || res.check.tradeName || "" }));
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [gstin, gstinReady, open]);

  async function save() {
    if (busy) return;
    if (!f.name.trim()) return setErr("Enter the vendor's name.");
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/inventory", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "supplier", id: vendor?.id, ...f, gstin, paymentDays: Number(f.paymentDays || 0) }),
    }).then((r) => r.json());
    setBusy(false);
    if (!res.ok) return setErr(res.error || "Could not save the vendor");
    onSaved(res.id, f.name.trim());
  }

  const otherVendor = check?.savedAs && check.savedAs.id !== vendor?.id ? check.savedAs : null;

  return (
    <Drawer
      open={open}
      title={vendor ? `Edit ${vendor.name}` : "New vendor"}
      subtitle="Only the name is needed. A GSTIN fills the state and is checked straight away."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || Boolean(otherVendor)} onClick={() => void save()}>
            {busy ? "Saving…" : "Save vendor"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {err && <Alert tone="error">{err}</Alert>}
        <Section title="GST details" description="From the top of the vendor's bill. Leave it empty for an unregistered vendor.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="GSTIN" hint={gstin && !gstinReady ? `${gstin.length} of 15 characters` : "15 characters, such as 24AAACR5055K1Z4"}>
              <input value={f.gstin} maxLength={15} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/\s/g, "") })} className={`${input} font-mono uppercase tracking-wide`} placeholder="GSTIN" />
            </Field>
            <Field label="State" hint={gstinReady ? "Set by the GSTIN" : "Decides CGST + SGST or IGST on purchases"}>
              <select value={gstinReady ? stateFromGstin(gstin) || f.state : f.state} disabled={gstinReady} onChange={(e) => setF({ ...f, state: e.target.value })} className={input}>
                <option value="">Select state</option>
                {GST_STATES.map((s) => (
                  <option key={s.code} value={s.name}>
                    {s.code} · {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {checking && <p className="mt-3 text-xs text-[var(--muted)]">Checking the GSTIN…</p>}
          {check && !checking && <GstinCard check={check} otherVendor={otherVendor} />}
        </Section>

        <Section title="Vendor">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Vendor name" required className="sm:col-span-2" hint="As on their bill. Names must be different; “Shree Hari” and “Shree Traders” are two vendors.">
              <input autoFocus={!vendor} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={input} placeholder="Shree Hari Traders" />
            </Field>
            <Field label="Contact person">
              <input value={f.contactPerson} onChange={(e) => setF({ ...f, contactPerson: e.target.value })} className={input} placeholder="Name" />
            </Field>
            <Field label="Mobile (WhatsApp)" hint="Purchase orders are sent here.">
              <input value={f.phone} inputMode="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} className={input} placeholder="98765 43210" />
            </Field>
            <Field label="Email">
              <input value={f.email} type="email" onChange={(e) => setF({ ...f, email: e.target.value })} className={input} placeholder="accounts@vendor.in" />
            </Field>
            <Field label="Payment terms" hint="Sets the due date on their bills.">
              <select value={f.paymentDays} onChange={(e) => setF({ ...f, paymentDays: e.target.value })} className={input}>
                <option value="0">Due on receipt</option>
                {[7, 15, 30, 45, 60, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Address" className="sm:col-span-2">
              <textarea value={f.address} rows={2} onChange={(e) => setF({ ...f, address: e.target.value })} className={`${input} h-auto py-2`} placeholder="Shop, street, city, PIN" />
            </Field>
          </div>
        </Section>
        <button type="submit" className="hidden" />
      </form>
    </Drawer>
  );
}

function GstinCard({ check, otherVendor }: { check: Check; otherVendor: { id: string; name: string } | null }) {
  if (!check.validChecksum) {
    return (
      <div className="mt-3">
        <Alert tone="error">
          <span className="font-semibold">{check.gstin} is not a real GSTIN.</span> The last character does not match the other fourteen. Check it against the vendor&apos;s bill.
        </Alert>
      </div>
    );
  }
  const h = check.history;
  const risk = check.network?.riskLevel;
  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] bg-slate-50/60 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="green">GSTIN format and check digit valid</Badge>
        {check.registration && <Badge tone={/active|verified/i.test(check.registration) ? "green" : "amber"}>Registration: {check.registration}</Badge>}
        {check.network && <Badge tone={risk === "low" ? "green" : risk === "medium" ? "amber" : "red"}>Trust score {check.network.trustScore}/100</Badge>}
      </div>
      {otherVendor && (
        <div className="mt-3">
          <Alert tone="warn">This GSTIN is already saved as vendor “{otherVendor.name}”. Open that vendor instead of adding a second one.</Alert>
        </div>
      )}
      <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {(check.legalName || check.tradeName) && (
          <div className="sm:col-span-2">
            <dt className="text-[11px] uppercase text-[var(--muted)]">Registered name</dt>
            <dd className="font-semibold">
              {check.legalName || check.tradeName}
              {check.tradeName && check.legalName && check.tradeName !== check.legalName ? ` (${check.tradeName})` : ""}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[11px] uppercase text-[var(--muted)]">State</dt>
          <dd>{check.state || "—"}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase text-[var(--muted)]">PAN</dt>
          <dd className="font-mono">{check.pan}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase text-[var(--muted)]">Business type</dt>
          <dd>{check.kind || "—"}</dd>
        </div>
        {check.network && (
          <div>
            <dt className="text-[11px] uppercase text-[var(--muted)]">Network</dt>
            <dd>
              {check.network.city} · {risk} risk
            </dd>
          </div>
        )}
        <div className="sm:col-span-2">
          <dt className="text-[11px] uppercase text-[var(--muted)]">Your history with this GSTIN</dt>
          <dd>
            {h.purchaseBills || h.salesBills ? (
              <>
                {h.purchaseBills > 0 && (
                  <span className="block">
                    Bought {h.purchaseBills} bill{h.purchaseBills === 1 ? "" : "s"}, {inrExact(h.purchased)} — last on {fmtDate(h.lastPurchase)}
                  </span>
                )}
                {h.salesBills > 0 && (
                  <span className="block">
                    Sold to them {h.salesBills} bill{h.salesBills === 1 ? "" : "s"}, {inrExact(h.sold)}
                    {h.customerName ? ` as “${h.customerName}”` : ""} — last on {fmtDate(h.lastSale)}
                  </span>
                )}
              </>
            ) : (
              "No bills with this GSTIN yet. This is a new business for you."
            )}
          </dd>
        </div>
      </dl>
      {check.source !== "live" && !check.legalName && (
        <p className="mt-3 text-[11px] text-[var(--muted)]">
          The live GST portal name and filing status appear here once a GST lookup service is connected. Until then, match the name and state with the vendor&apos;s bill.
        </p>
      )}
    </div>
  );
}

export function VendorsTab({
  vendors,
  accounts,
  post,
  onChanged,
}: {
  vendors: Vendor[];
  accounts: { id: string; name: string; kind: string }[];
  post: Post;
  onChanged: (msg: string) => void;
}) {
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Vendor | "new" | null>(null);
  const [paying, setPaying] = useState<Vendor | null>(null);
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const shown = vendors.filter((v) => `${v.name} ${v.gstin || ""} ${v.phone || ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="surface-card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-4 py-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search vendor, GSTIN or phone" className={`${input} max-w-xs`} aria-label="Search vendors" />
        <Button variant="primary" className="ml-auto" onClick={() => setEditing("new")}>
          + New vendor
        </Button>
      </div>
      {!shown.length ? (
        <Empty title={vendors.length ? "No vendor matches" : "No vendors yet"} action={!vendors.length && <Button variant="primary" onClick={() => setEditing("new")}>+ New vendor</Button>}>
          Vendors are the wholesalers and companies you buy from. Their bills add stock and what you owe them.
        </Empty>
      ) : (
        <Table
          head={
            <tr>
              <th className="px-4 py-2.5">Vendor</th>
              <th className="px-4 py-2.5">GSTIN</th>
              <th className="px-4 py-2.5">Contact</th>
              <th className="px-4 py-2.5 text-right">Bills</th>
              <th className="px-4 py-2.5 text-right">You owe</th>
              <th className="px-4 py-2.5" />
            </tr>
          }
        >
          {shown.map((v) => (
            <tr key={v.id} className="hover:bg-slate-50/70">
              <td className="px-4 py-3">
                <button type="button" className="text-left font-semibold hover:text-[var(--brand)]" onClick={() => setEditing(v)}>
                  {v.name}
                </button>
                <span className="block text-[11px] text-[var(--muted)]">
                  {v.state || "State not set"}
                  {v.payment_days ? ` · ${v.payment_days} days credit` : ""}
                </span>
              </td>
              <td className="px-4 py-3 font-mono text-xs">{v.gstin || <span className="font-sans text-slate-400">Unregistered</span>}</td>
              <td className="px-4 py-3 text-xs text-slate-600">
                {v.phone || "—"}
                {v.email && <span className="block">{v.email}</span>}
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                {v.bills}
                {v.last_bill && <span className="block text-[11px] text-[var(--muted)]">last {fmtDate(v.last_bill)}</span>}
              </td>
              <td className={`px-4 py-3 text-right font-semibold tabular-nums ${Number(v.balance) > 0 ? "text-red-700" : "text-slate-500"}`}>{inrExact(Number(v.balance))}</td>
              <td className="px-4 py-3 text-right">
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(v)}>
                    Edit
                  </Button>
                  <Button size="sm" disabled={Number(v.balance) <= 0} onClick={() => (setPaying(v), setAmount(String(Number(v.balance))), setAccountId(accounts.find((a) => a.kind === "cash")?.id || accounts[0]?.id || ""))}>
                    Record payment
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}

      <VendorForm
        open={editing !== null}
        vendor={editing && editing !== "new" ? editing : null}
        onClose={() => setEditing(null)}
        onSaved={(_, name) => {
          setEditing(null);
          onChanged(`${name} saved.`);
        }}
      />

      <Dialog
        open={Boolean(paying)}
        title={`Payment to ${paying?.name}`}
        onClose={() => setPaying(null)}
        actions={
          <>
            <Button onClick={() => setPaying(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={busy || !(Number(amount) > 0)}
              onClick={async () => {
                if (!paying) return;
                setBusy(true);
                const d = await post({ action: "pay", supplierId: paying.id, amount: Number(amount), moneyAccountId: accountId || undefined });
                setBusy(false);
                if (d) {
                  setPaying(null);
                  onChanged(`Paid ${inrExact(Number(amount))} to ${paying.name}. Still owed: ${inrExact(Number(d.balance))}.`);
                }
              }}
            >
              Save payment
            </Button>
          </>
        }
      >
        <p>You owe {inrExact(Number(paying?.balance || 0))}. Choose the cash box or bank this money left.</p>
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={`${input} mt-3`} aria-label="Paid from">
          {(accounts.length ? accounts : [{ id: "", name: "Cash", kind: "cash" }]).map((a) => (
            <option key={a.id || "cash"} value={a.id}>{a.name}</option>
          ))}
        </select>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${input} mt-3`} aria-label="Amount paid" />
      </Dialog>
    </div>
  );
}
