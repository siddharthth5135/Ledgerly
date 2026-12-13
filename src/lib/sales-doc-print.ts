import { getBusinessProfile } from "./business";
import { inrExact } from "./format";
import { documentDetail } from "./sales-docs";

function money(n: number) {
  return inrExact(Math.round(n * 100) / 100);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
}

type Line = {
  description: string;
  qty: string;
  rate: string;
  gst_percent: string;
  unit?: string | null;
  returned_qty?: string;
};

export async function salesDocHtml(ownerId: string, kind: string, id: string) {
  const doc = await documentDetail(ownerId, kind, id);
  const profile = await getBusinessProfile(ownerId);
  const head = doc.head as {
    number: string;
    status: string;
    customer_name: string;
    customer_phone?: string | null;
    notes?: string | null;
    expiry_date?: string | null;
    created_at: string;
    purpose?: string;
  };
  const lines = doc.lines as Line[];
  const title = kind === "challan" ? "Delivery challan" : "Quotation";
  const rows = lines
    .map((l, i) => {
      const qty = Number(l.qty);
      const rate = Number(l.rate);
      const gst = Number(l.gst_percent);
      const taxable = Math.round(qty * rate * 100) / 100;
      const back = Number(l.returned_qty || 0);
      return `<tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(l.description)}</td>
        <td class="num">${qty}${l.unit ? ` ${escapeHtml(l.unit)}` : ""}${back > 0 ? `<br><span class="muted">${back} back</span>` : ""}</td>
        <td class="num">${money(rate)}</td>
        <td class="num">${gst}%</td>
        <td class="num">${money(taxable)}</td>
      </tr>`;
    })
    .join("");
  const taxable = lines.reduce((s, l) => s + Number(l.qty) * Number(l.rate), 0);
  const tax = lines.reduce((s, l) => s + Number(l.qty) * Number(l.rate) * (Number(l.gst_percent) / 100), 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  const banner =
    kind === "challan"
      ? "This is a delivery challan, not a tax invoice. The customer does not owe this amount until a bill is raised."
      : `This is a quotation, not a tax invoice.${head.expiry_date ? ` Valid until ${escapeHtml(head.expiry_date)}.` : ""} Stock is not reserved.`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(head.number)}</title>
<style>
  body { font-family: Arial, sans-serif; color: #111; font-size: 12px; margin: 28px; }
  h1 { font-size: 22px; margin: 0; letter-spacing: 0.04em; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border-bottom: 1px solid #ddd; padding: 7px 4px; text-align: left; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; color: #444; }
  .num { text-align: right; }
  .muted { color: #555; }
  .banner { margin-top: 14px; padding: 8px 10px; background: #f4f6f8; }
  .totals { width: 280px; margin-left: auto; }
</style></head><body>
  <p class="muted">${escapeHtml(profile.name || "")}${profile.gstin ? ` · GSTIN ${escapeHtml(profile.gstin)}` : ""}</p>
  <h1>${title}</h1>
  <p><strong>${escapeHtml(head.number)}</strong> · ${escapeHtml(head.created_at)} · ${escapeHtml(head.status)}${head.purpose ? ` · ${escapeHtml(head.purpose)}` : ""}</p>
  <p>To ${escapeHtml(head.customer_name)}${head.customer_phone ? ` · ${escapeHtml(head.customer_phone)}` : ""}</p>
  <table>
    <thead><tr><th>#</th><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">GST</th><th class="num">Taxable</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <table class="totals">
    <tr><td>Taxable value</td><td class="num">${money(round(taxable))}</td></tr>
    <tr><td>CGST</td><td class="num">${money(round(tax / 2))}</td></tr>
    <tr><td>SGST</td><td class="num">${money(round(tax / 2))}</td></tr>
    <tr><td><strong>Total</strong></td><td class="num"><strong>${money(round(taxable + tax))}</strong></td></tr>
  </table>
  <p class="banner">${banner} Tax is shown as CGST and SGST. The sales bill uses IGST when the buyer is in another state.</p>
  ${head.notes ? `<p>${escapeHtml(head.notes)}</p>` : ""}
</body></html>`;
}
