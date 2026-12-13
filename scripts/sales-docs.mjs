/**
 * Quote → sales order → delivery challan → invoice, plus a kit.
 * node scripts/sales-docs.mjs
 */
const BASE = process.argv[2] || "http://localhost:3000";
let cookie = "";
let failed = 0;
const ok = (name, cond, detail = "") => {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};
async function api(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const docs = (body) => api("/api/sales-docs", body);
const stockOf = async (name) => Number((await api("/api/products")).data.products.find((p) => p.name === name)?.stock_qty);

const run = Date.now().toString().slice(-5);

async function main() {
  await api("/api/auth/login", { email: "owner@demopackers.in", password: "Password@123" });
  ok("login", Boolean(cookie));
  const vendor = await api("/api/inventory", { action: "supplier", name: `Docs Vendor ${run}` });
  const itemName = `Docs Oil ${run}`;
  let r = await api("/api/products", { name: itemName, sale: "100", purchase: "40", gst: "0", unit: "L", stock: "0", track: true, category: "Oil and ghee" });
  ok("item", r.data.ok, r.data.error);
  const item = (await api("/api/products")).data.products.find((p) => p.name === itemName);
  r = await api("/api/inventory", { action: "purchase", post: true, supplierId: vendor.data.id, lines: [{ itemId: item.id, qty: 10, rate: 40, gst: 0 }] });
  ok("purchased 10", r.data.ok, r.data.error);

  r = await docs({ action: "quote", customerName: `Buyer ${run}`, lines: [{ itemId: item.id, qty: 4, rate: 100 }] });
  ok("quote saved", r.data.ok && String(r.data.number).startsWith("QT-"), r.data.error || r.data.number);
  ok("quote did not move stock", (await stockOf(itemName)) === 10);
  const quoteId = r.data.id;
  r = await docs({ action: "quote-to-order", id: quoteId });
  ok("quote must be accepted first", !r.data.ok && /accepted/.test(r.data.error), r.data.error);
  await docs({ action: "quote-status", id: quoteId, status: "accepted" });
  r = await docs({ action: "quote-to-order", id: quoteId });
  ok("accepted quote became a sales order", r.data.ok && String(r.data.number).startsWith("SO-"), r.data.error);
  ok("order reserved stock but did not remove it", (await stockOf(itemName)) === 10);
  const orderId = r.data.id;

  r = await api("/api/invoices", { customerName: "Other", lines: [{ description: itemName, qty: 8, rate: 100, gstPercent: 0 }], status: "sent", source: "manual" });
  ok("another bill cannot take the reserved quantity", !r.data.ok && /free to sell/.test(r.data.error), r.data.error);

  r = await docs({ action: "order-to-challan", id: orderId, purpose: "approval" });
  ok("challan delivered", r.data.ok && String(r.data.number).startsWith("DC-"), r.data.error || r.data.number);
  ok("goods left the shelf", (await stockOf(itemName)) === 6, String(await stockOf(itemName)));
  const challanId = r.data.id;
  const beforeBill = await stockOf(itemName);
  r = await docs({ action: "challan-to-invoice", id: challanId });
  ok("challan became a bill", r.data.ok && r.data.invoiceId, r.data.error);
  ok("billing did not take the goods a second time", (await stockOf(itemName)) === beforeBill);

  const books = await api("/api/books?period=year");
  const challanDoc = (books.data.documents || []).find((d) => d.kind === "Delivery challan" && String(d.number).startsWith("DC-"));
  const sale = (books.data.documents || []).find((d) => d.number === r.data.number);
  const cogs = sale?.journal?.find((j) => j.account === "Cost of Goods Sold");
  ok("challan moved cost off inventory", challanDoc && challanDoc.journal.some((j) => j.account === "Goods with customer" && j.debit === 160), JSON.stringify(challanDoc?.journal));
  ok("the bill costs the same ₹160 and clears goods with customer", cogs && Number(cogs.debit) === 160 && sale.journal.some((j) => j.account === "Goods with customer" && j.credit === 160), JSON.stringify(sale?.journal));
  ok("books balance", books.data.balanced, `${books.data.debit} / ${books.data.credit}`);

  const partName = `Docs Cap ${run}`;
  const kitName = `Docs Bottle ${run}`;
  await api("/api/products", { name: partName, sale: "5", purchase: "5", gst: "0", unit: "pc", stock: "0", track: true, category: "Household" });
  await api("/api/products", { name: kitName, sale: "30", purchase: "0", gst: "0", unit: "pc", stock: "0", track: true, category: "Household" });
  const products = (await api("/api/products")).data.products;
  const part = products.find((p) => p.name === partName);
  const kit = products.find((p) => p.name === kitName);
  await api("/api/inventory", { action: "purchase", post: true, supplierId: vendor.data.id, lines: [{ itemId: part.id, qty: 6, rate: 5, gst: 0 }] });
  r = await docs({ action: "components", parentId: kit.id, lines: [{ itemId: part.id, qty: 2 }] });
  ok("kit parts saved", r.data.ok, r.data.error);
  r = await docs({ action: "assemble", parentId: kit.id, qty: 2 });
  ok("two kits made at ₹10 each", r.data.ok && r.data.unitCost === 10, JSON.stringify(r.data));
  ok("parts were used", (await stockOf(partName)) === 2);
  ok("kits are in stock", (await stockOf(kitName)) === 2);

  const today = new Date().toISOString().slice(0, 10);
  r = await docs({
    action: "recurring-purchase",
    supplierId: vendor.data.id,
    title: `Monthly ${run}`,
    cadence: "monthly",
    nextRunDate: today,
    lines: [{ itemId: item.id, qty: 1, rate: 40 }],
  });
  ok("repeat purchase saved", r.data.ok, r.data.error);
  const stockBefore = await stockOf(itemName);
  r = await docs({ action: "run-purchases" });
  ok("repeat purchase created a draft bill", r.data.ok && r.data.bills?.length === 1, r.data.error || JSON.stringify(r.data.bills));
  ok("the draft did not add stock", (await stockOf(itemName)) === stockBefore);

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
