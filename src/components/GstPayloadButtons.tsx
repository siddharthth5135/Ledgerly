"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/**
 * Register a bill, move the goods, or cancel inside the government window.
 * Credentials always come from this business's Settings, never from a shared password.
 */
export function GstPayloadButtons({
  invoiceId,
  irn,
  ewbNumber,
  irnAckDate,
  irnStatus,
  total,
  buyerGstin,
  lastError,
}: {
  invoiceId: string;
  irn?: string | null;
  ewbNumber?: string | null;
  irnAckDate?: string | null;
  irnStatus?: string | null;
  total?: number;
  buyerGstin?: string | null;
  lastError?: string | null;
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(lastError ?? null);
  const [busy, setBusy] = useState(false);
  const [vehicleNo, setVehicleNo] = useState("");
  const [distance, setDistance] = useState("");
  const activeIrn = !!irn && irnStatus !== "cancelled";
  const isDemoIrn = irnStatus === "demo";
  const ack = irnAckDate ? new Date(irnAckDate) : null;
  const canCancel =
    activeIrn &&
    (isDemoIrn ||
      (!!ack && !Number.isNaN(ack.getTime()) && Date.now() - ack.getTime() < 24 * 60 * 60 * 1000));
  const needsEway = activeIrn && !ewbNumber && Number(total || 0) > 50000;
  const b2b = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test((buyerGstin || "").toUpperCase());

  async function run(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/gst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoiceId, vehicleNo: vehicleNo || undefined, distance: distance || undefined, ...body }),
      });
      const data = await res.json();
      if (!data.ok) {
        setMsg(data.error || "The portal did not accept this.");
        return;
      }
      if (body.live || String(body.action || "").startsWith("cancel")) {
        setMsg(data.note || (data.irn ? `IRN ${data.irn}` : data.ewbNumber ? `e-Way ${data.ewbNumber}` : "Done"));
        router.refresh();
        return;
      }
      const blob = new Blob([JSON.stringify(data.payload, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = body.kind === "eway" ? `eway-${invoiceId.slice(0, 8)}.json` : `einvoice-${invoiceId.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setMsg(data.note || "File downloaded. Nothing was sent to the portal.");
    } finally {
      setBusy(false);
    }
  }

  async function creditNote() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ as: "credit" }),
      });
      const data = await res.json();
      if (!data.ok) {
        setMsg(data.error || "Could not create the credit note");
        return;
      }
      const id = data.invoice?.id;
      if (id) router.push(`/invoices/${id}`);
      else setMsg("Credit note created. Open it from the invoice list and register it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-semibold text-[var(--ink)]">Government registration</p>
        <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
          Uses this business&apos;s login from{" "}
          <Link href="/settings#gst-api" className="text-[var(--brand)] underline">
            Settings → GST API
          </Link>
          . The number comes back in the same request.
        </p>
      </div>

      {(irn || ewbNumber) && (
        <div className="rounded-xl bg-[var(--ok)]/10 px-3 py-2 text-xs leading-5 text-[var(--ok)]">
          {isDemoIrn && <p className="font-semibold text-amber-900">DEMO — not a government IRN</p>}
          {irn && <p className="break-all">IRN {irn}</p>}
          {ewbNumber && <p>e-Way {ewbNumber}</p>}
        </div>
      )}
      {irnStatus === "cancelled" && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          This IRN was cancelled. This invoice number cannot be registered again.
        </p>
      )}
      {!b2b && !activeIrn && (
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          A buyer without a GSTIN does not get an IRN. An e-Way bill is still available when goods are moving.
        </p>
      )}
      {needsEway && (
        <p className="text-xs leading-relaxed text-amber-900">
          This bill is above ₹50,000. Generate the e-Way number before the vehicle leaves.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <input
          value={vehicleNo}
          onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
          placeholder="Vehicle number"
          className="rounded-xl border border-[var(--line)] px-3 py-2 text-xs"
        />
        <input
          value={distance}
          onChange={(e) => setDistance(e.target.value.replace(/[^\d.]/g, ""))}
          placeholder="Km (blank = portal)"
          className="rounded-xl border border-[var(--line)] px-3 py-2 text-xs"
        />
      </div>

      <div className="flex flex-wrap gap-2">
        {b2b && !activeIrn && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run({ kind: "einvoice", live: true })}
            className="rounded-full bg-[var(--brand)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            Register invoice
          </button>
        )}
        {!ewbNumber && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run({ kind: "eway", live: true })}
            className="rounded-full bg-[var(--ink)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {activeIrn ? "e-Way from this IRN" : "e-Way bill"}
          </button>
        )}
        {canCancel && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run({ action: "cancel-irn", remark: "Data entry mistake" })}
            className="rounded-full border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-800 disabled:opacity-50"
          >
            Cancel IRN
          </button>
        )}
        {ewbNumber && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run({ action: "cancel-eway", remark: "Data entry mistake" })}
            className="rounded-full border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-800 disabled:opacity-50"
          >
            Cancel e-Way
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => creditNote()}
          className="rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          Credit note
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run({ kind: "einvoice", live: false })}
          className="rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          Preview JSON
        </button>
      </div>
      {msg && <p className="text-xs leading-relaxed text-[var(--muted)]">{msg}</p>}
    </div>
  );
}
