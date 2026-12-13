/**
 * FIFO cost, opening stock, bank payment, and a printed credit note.
 * node scripts/cost-and-credit.mjs
 */
const BASE = process.argv[2] || "http://localhost:3000";
let cookie = "";
let failed = 0;
const ok = (name, cond, detail = "") => {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

async function api(path, body, method) {
  const res = await fetch(`${BASE}${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: { Cookie: cookie, ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const buf = path.includes("credit-note") ? Buffer.from(await res.arrayBuffer()) : null;
  return { status: res.status, data: buf ? {} : await res.json().catch(() => ({})), pdf: buf };
}
const inv = (body) => api("/api/inventory", body);

function cogsOf(books, number) {
  const doc = (books.documents || []).find((d) => d.number === number && d.kind === "Sales bill");
  const row = doc?.journal?.find((j) => j.account === "Cost of Goods Sold");
  return row ? Number(row.debit) : null;
}

const run = Date.now().toString().slice(-5);

async function main() {
  await api("/api/auth/login", { email: "owner@demopackers.in", password: "Password@123" });
  ok("login", Boolean(cookie));

  const vendorName = `Cost Vendor ${run}`;
  let r = await inv({ action: "supplier", name: vendorName });
  ok("vendor", r.data.ok, r.data.error);
  const vendorId = r.data.id;

  const name = `Cost Oil ${run}`;
  r = await api("/api/products", { name, sale: "80", purchase: "10", gst: "0", unit: "L", stock: "0", reorder: "0", track: true, category: "Oil and ghee" });
  ok("item with no opening stock", r.data.ok, r.data.error);

  r = await api("/api/products", { name: `No Price ${run}`, sale: "10", purchase: "0", gst: "0", unit: "pc", stock: "5", track: true, category: "Staples" });
  ok("opening stock without a cost is refused", !r.data.ok && /purchase price/.test(r.data.error), r.data.error);

  const openName = `Open Rice ${run}`;
  r = await api("/api/products", { name: openName, sale: "40", purchase: "8", gst: "0", unit: "kg", stock: "2", track: true, category: "Staples" });
  ok("opening stock with a cost is saved", r.data.ok, r.data.error);

  r = await inv({ action: "purchase", post: true, supplierId: vendorId, lines: [{ itemId: (await api("/api/products")).data.products.find((p) => p.name === name).id, qty: 10, rate: 10, gst: 0 }] });
  ok("first purchase 10 at ₹10", r.data.ok, r.data.error);
  const item = (await api("/api/products")).data.products.find((p) => p.name === name);
  r = await inv({ action: "purchase", post: true, supplierId: vendorId, lines: [{ itemId: item.id, qty: 10, rate: 30, gst: 0 }] });
  ok("second purchase 10 at ₹30", r.data.ok, r.data.error);

  r = await api("/api/invoices", { customerName: "FIFO Buyer", lines: [{ description: name, qty: 10, rate: 80, gstPercent: 0 }], status: "sent", source: "manual" });
  ok("sold the older 10 litres", r.data.ok, r.data.error || JSON.stringify(r.data).slice(0, 180));
  const billNo = r.data.invoice?.number || r.data.number;
  let books = await api("/api/books?period=year");
  const cogs1 = cogsOf(books.data, billNo);
  ok("cost is the older ₹10, not the latest ₹30", cogs1 === 100, `COGS ${cogs1} on ${billNo}`);

  r = await api("/api/invoices", { customerName: "FIFO Buyer", lines: [{ description: name, qty: 4, rate: 80, gstPercent: 0 }], status: "sent", source: "manual" });
  const billNo2 = r.data.invoice?.number || r.data.number;
  books = await api("/api/books?period=year");
  const cogs2 = cogsOf(books.data, billNo2);
  ok("the next sale takes the ₹30 layer", cogs2 === 120, `COGS ${cogs2} on ${billNo2}`);

  const invoiceId = r.data.invoice?.id || r.data.id;
  r = await inv({ action: "return", invoiceId, lines: [{ description: name, qty: 1, rate: 80 }] });
  ok("return saved", r.data.ok, r.data.error);
  const ret = (await inv()).data.returns.find((x) => x.number === r.data.number);
  const pdf = await api(`/api/inventory/credit-note?id=${ret?.id || ""}`);
  ok("credit note PDF", pdf.status === 200 && pdf.pdf && pdf.pdf.slice(0, 4).toString() === "%PDF", `status ${pdf.status} bytes ${pdf.pdf?.length}`);

  r = await inv({ action: "money-account", name: `HDFC ${run}`, kind: "bank", bankName: "HDFC", accountNo: "123456789", ifsc: "HDFC0001234" });
  ok("bank account saved", r.data.ok, r.data.error);
  const bankId = r.data.id;
  r = await inv({ action: "pay", supplierId: vendorId, amount: 50, moneyAccountId: bankId });
  ok("payment leaves the bank", r.data.ok, r.data.error);
  books = await api("/api/books?period=year");
  const pay = (books.data.documents || []).find((d) => d.kind === "Supplier payment" && d.party === vendorName && (d.journal || []).some((j) => j.account === `HDFC ${run}`));
  ok("books credit that bank, not a single cash box", Boolean(pay), pay ? pay.journal.map((j) => j.account).join(", ") : "missing");

  books = await api("/api/books?period=year");
  const opening = (books.data.documents || []).find((d) => d.kind === "Opening stock" && d.number === openName);
  ok("opening stock posts ₹16", opening && Number(opening.amount) === 16, opening ? String(opening.amount) : "missing");
  ok("books still balance", books.data.balanced, `${books.data.debit} / ${books.data.credit}`);

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
