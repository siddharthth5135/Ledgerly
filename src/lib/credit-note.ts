import { queryOne, queryRows } from "./db";
import { getBusinessProfile } from "./business";
import { inrExact } from "./format";

function money(n: number) {
  return inrExact(Math.round(n * 100) / 100);
}

/** A GST credit note for goods the customer sent back. */
export async function creditNoteHtml(ownerId: string, returnId: string) {
  const head = await queryOne<{
    number: string;
    total: string;
    credited: string;
    created_at: string;
    notes: string | null;
    invoice_number: string | null;
    customer_name: string | null;
    igst_amount: string | null;
  }>(
    `SELECT r.number, r.total, r.credited, r.created_at::date::text AS created_at, r.notes,
            i.number AS invoice_number, i.customer_name, i.igst_amount
       FROM sales_returns r
       LEFT JOIN invoices i ON i.id = r.invoice_id
      WHERE r.id = $1 AND r.owner_id = $2`,
    [returnId, ownerId]
  );
  if (!head) throw new Error("Credit note not found");
  const lines = await queryRows<{ description: string; qty: string; amount: string; gst_percent: string | null }>(
    `SELECT l.description, l.qty, l.amount, c.gst_percent
       FROM sales_return_lines l
       LEFT JOIN catalog_items c ON c.id = l.item_id
      WHERE l.return_id = $1`,
    [returnId]
  );
  const profile = await getBusinessProfile(ownerId);
  const taxable = Number(head.total);
  const credited = Number(head.credited);
  const tax = Math.max(0, Math.round((credited - taxable) * 100) / 100);
  const igst = Number(head.igst_amount || 0) > 0;
  const rows = lines
    .map(
      (l) => `<tr>
        <td>${escapeHtml(l.description)}</td>
        <td class="num">${Number(l.qty)}</td>
        <td class="num">${money(Number(l.amount))}</td>
        <td class="num">${Number(l.gst_percent || 0)}%</td>
      </tr>`
    )
    .join("");
  const taxRows = igst
    ? `<tr><td>IGST</td><td class="num">${money(tax)}</td></tr>`
    : `<tr><td>CGST</td><td class="num">${money(tax / 2)}</td></tr><tr><td>SGST</td><td class="num">${money(tax / 2)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(head.number)}</title>
<style>
  body { font-family: Arial, sans-serif; color: #111; font-size: 13px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border-bottom: 1px solid #ddd; padding: 6px 4px; text-align: left; }
  .num { text-align: right; }
  .muted { color: #555; }
</style></head><body>
  <p class="muted">${escapeHtml(profile.name || "Credit note")}${profile.gstin ? ` · GSTIN ${escapeHtml(profile.gstin)}` : ""}</p>
  <h1>Credit note ${escapeHtml(head.number)}</h1>
  <p>Date ${escapeHtml(head.created_at)}${head.customer_name ? ` · ${escapeHtml(head.customer_name)}` : ""}${head.invoice_number ? ` · Against bill ${escapeHtml(head.invoice_number)}` : ""}</p>
  <table>
    <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Taxable</th><th class="num">GST</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <table>
    <tr><td>Taxable value</td><td class="num">${money(taxable)}</td></tr>
    ${taxRows}
    <tr><td><strong>Credit total</strong></td><td class="num"><strong>${money(credited)}</strong></td></tr>
  </table>
  <p class="muted">${head.notes ? escapeHtml(head.notes) : "Goods returned. This note reduces what the customer owes and puts the quantity back in stock."}</p>
</body></html>`;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
}
