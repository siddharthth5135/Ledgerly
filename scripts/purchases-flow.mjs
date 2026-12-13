/**
 * Vendors → purchase orders → bills, the Zoho / Vyapar way, against a running server.
 * node scripts/purchases-flow.mjs [baseUrl]
 */
import { createCanvas } from "@napi-rs/canvas";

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
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const inv = (body) => api("/api/inventory", body);

/** GSTIN with a correct check digit, for test vendors. */
function gstin(state, pan) {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const body = `${state}${pan}1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = chars.indexOf(body[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return body + chars[(36 - (sum % 36)) % 36];
}

const run = Date.now().toString().slice(-5);
const L = String.fromCharCode(65 + (Number(run) % 26));

async function main() {
  await api("/api/auth/login", { email: "owner@demopackers.in", password: "Password@123" });
  ok("login", Boolean(cookie));

  // ---------- Vendors ----------
  const g1 = gstin("24", `AAB${L}K${run.slice(0, 4)}`.slice(0, 5) + run.slice(0, 4) + "F");
  const name = `Ambica Agencies ${run}`;
  let r = await inv({ action: "supplier", name, phone: "9876512345", email: "ambica@example.in", gstin: g1, paymentDays: 15 });
  ok("vendor saved with GSTIN, email, terms", r.data.ok, r.data.error);
  const vendorId = r.data.id;
  r = await inv({ action: "supplier", name: name.toUpperCase() });
  ok("same name in other case is refused politely", !r.data.ok && /already saved/.test(r.data.error) && !/duplicate key/.test(r.data.error), r.data.error);
  r = await inv({ action: "supplier", name: `Ambica ${run}` });
  ok("a name that only starts the same is allowed", r.data.ok, r.data.error);
  r = await inv({ action: "supplier", name: `Bad GST ${run}`, gstin: "24AAAAA0000A1Z0" });
  ok("wrong GSTIN check digit is refused", !r.data.ok && /not a valid GSTIN/.test(r.data.error), r.data.error);
  r = await inv({ action: "supplier", name: `Other ${run}`, gstin: g1 });
  ok("same GSTIN on a second vendor is refused", !r.data.ok && /already saved on vendor/.test(r.data.error), r.data.error);
  const twice = await Promise.all([1, 2].map(() => inv({ action: "supplier", name: `Double Click ${run}` })));
  ok(
    "double click saves one vendor, second gets a friendly message",
    twice.filter((x) => x.data.ok).length === 1 && twice.every((x) => x.data.ok || !/duplicate key/.test(x.data.error)),
    twice.map((x) => x.data.error || "ok").join(" | ")
  );
  r = await inv({ action: "check-gstin", gstin: g1 });
  ok(
    "GSTIN check shows state, PAN and history",
    r.data.ok && r.data.check.validChecksum && r.data.check.state === "Gujarat" && r.data.check.pan === g1.slice(2, 12) && r.data.check.savedAs?.id === vendorId,
    JSON.stringify({ state: r.data.check?.state, kind: r.data.check?.kind })
  );

  // ---------- Items for the test ----------
  const itemName = `Reorder Dal ${run}`;
  r = await api("/api/products", { name: itemName, sale: "120", purchase: "90", gst: "5", unit: "kg", stock: "2", reorder: "10", supplier: name, track: true });
  ok("low-stock item added", r.data.ok, r.data.error);
  const shop = await api("/api/products");
  const item = shop.data.products.find((p) => p.name === itemName);
  const item2Name = `Reorder Oil ${run}`;
  await api("/api/products", { name: item2Name, sale: "200", purchase: "150", gst: "5", unit: "L", stock: "0", reorder: "4", track: true });
  const item2 = (await api("/api/products")).data.products.find((p) => p.name === item2Name);

  // ---------- Reorder list: nothing is created until the owner confirms ----------
  let home = await inv();
  const before = home.data.orders.length;
  const sug = home.data.suggestions.find((s) => s.itemId === item.id);
  ok("item shows on the reorder list with its vendor", sug && sug.supplierId === vendorId && sug.suggested === 18, JSON.stringify(sug));
  const sug2 = home.data.suggestions.find((s) => s.itemId === item2.id);
  ok("item without a vendor still shows, vendor empty", sug2 && !sug2.supplierId);
  ok("viewing the list made no purchase order", home.data.orders.length === before);
  r = await inv({ action: "orders-from-reorder", picks: [{ itemId: item2.id, qty: 4, supplierId: "" }] });
  ok("ticked item without vendor is refused", !r.data.ok && /vendor/.test(r.data.error), r.data.error);
  r = await inv({
    action: "orders-from-reorder",
    picks: [
      { itemId: item.id, qty: 20, supplierId: vendorId, rate: 88 },
      { itemId: item2.id, qty: 4, supplierId: vendorId },
    ],
  });
  ok("one draft PO per vendor from the list", r.data.ok && r.data.orders.length === 1, r.data.error);
  const poId = r.data.orders?.[0]?.id;
  home = await inv();
  const after = home.data.suggestions.find((s) => s.itemId === item.id);
  ok("quantity already on order is subtracted from the suggestion", after && after.onOrder === 20 && after.suggested === 0, JSON.stringify(after));

  // ---------- PO: edit, send, numbers ----------
  r = await api(`/api/inventory?order=${poId}`);
  ok("PO opens with lines", r.data.ok && r.data.order.lines.length === 2 && r.data.order.status === "draft");
  r = await inv({ action: "order", id: poId, supplierId: vendorId, lines: [{ itemId: item.id, qty: 25, rate: 88 }], expectedDate: "2026-12-01" });
  ok("draft PO edited: one line removed, qty changed", r.data.ok, r.data.error);
  r = await api(`/api/inventory?order=${poId}`);
  ok("edit kept", r.data.order.lines.length === 1 && Number(r.data.order.lines[0].qty) === 25 && r.data.order.expected_date === "2026-12-01");
  r = await inv({ action: "order-status", id: poId, step: "sent", via: "whatsapp" });
  ok("sending marks the PO issued", r.data.ok);
  r = await inv({ action: "order-status", id: poId, step: "delete" });
  ok("a sent PO cannot be deleted", !r.data.ok && /Cancel it/.test(r.data.error), r.data.error);
  const many = await Promise.all([1, 2, 3].map(() => inv({ action: "order", supplierId: vendorId, lines: [{ itemId: item2.id, qty: 1 }] })));
  const nums = many.map((m) => m.data.number);
  ok("three POs at the same moment get three numbers", many.every((m) => m.data.ok) && new Set(nums).size === 3, nums.join(", "));
  for (const m of many) await inv({ action: "order-status", id: m.data.id, step: "delete" });

  // ---------- Convert PO to bill: review, then save ----------
  const po = (await api(`/api/inventory?order=${poId}`)).data.order;
  const vendorBill = `AA/${run}/26`;
  r = await inv({
    action: "purchase",
    post: true,
    orderId: poId,
    supplierId: po.supplier_id,
    vendorBillNo: vendorBill,
    billDate: "2026-10-09",
    lines: po.lines.map((l) => ({ itemId: l.item_id, qty: 24, rate: Number(l.rate), gst: Number(l.gst_percent) })),
  });
  ok("PO converted: the owner changed qty to 24 on review", r.data.ok, r.data.error);
  const billId = r.data.bill?.id;
  ok("due date follows the vendor's 15 days", r.data.bill && String(r.data.bill.due_date).slice(0, 10) >= "2026-10-23", String(r.data.bill?.due_date));
  r = await api(`/api/inventory?order=${poId}`);
  ok("PO is now billed", r.data.order.status === "billed");
  r = await inv({ action: "purchase", post: true, orderId: poId, supplierId: vendorId, lines: [{ itemId: item.id, qty: 1 }] });
  ok("a billed PO cannot be billed twice", !r.data.ok && /already billed/.test(r.data.error), r.data.error);
  r = await inv({ action: "purchase", post: true, supplierId: vendorId, vendorBillNo: vendorBill.toLowerCase(), lines: [{ itemId: item.id, qty: 1 }] });
  ok("the same vendor bill number cannot be entered twice", !r.data.ok && /already entered/.test(r.data.error), r.data.error);
  const stock = (await api("/api/products")).data.products.find((p) => p.id === item.id);
  ok("stock 2 + 24 = 26", Number(stock.stock_qty) === 26, stock.stock_qty);

  // ---------- Cancel is hidden after a sale ----------
  home = await inv();
  let row = home.data.bills.find((b) => b.id === billId);
  ok("before any sale the bill can be cancelled", row?.can_cancel === true);
  r = await api("/api/invoices", {
    customerName: "Walk-in",
    lines: [{ description: itemName, qty: 1, rate: 120, gstPercent: 5 }],
    status: "sent",
    source: "manual",
  });
  ok("sold 1 kg of the item", r.data.ok, r.data.error);
  home = await inv();
  row = home.data.bills.find((b) => b.id === billId);
  ok("after the sale the cancel button is gone", row?.can_cancel === false);
  r = await inv({ action: "cancel-purchase", id: billId });
  ok("server refuses the cancel too", !r.data.ok && /already been sold/.test(r.data.error), r.data.error);

  // A bill whose items were not sold can be cancelled, and its PO opens again.
  r = await inv({ action: "order", supplierId: vendorId, lines: [{ itemId: item2.id, qty: 5, rate: 150 }] });
  const po2 = r.data.id;
  r = await inv({ action: "purchase", post: true, orderId: po2, supplierId: vendorId, lines: [{ itemId: item2.id, qty: 5, rate: 150 }] });
  const bill2 = r.data.bill?.id;
  r = await inv({ action: "cancel-purchase", id: bill2 });
  ok("unsold bill cancels", r.data.ok, r.data.error);
  r = await api(`/api/inventory?order=${po2}`);
  ok("its PO is open again to bill later", r.data.order.status === "issued");
  await inv({ action: "order-status", id: po2, step: "cancel" });

  // ---------- Draft bill ----------
  r = await inv({ action: "purchase", post: false, supplierId: vendorId, lines: [{ itemId: item2.id, qty: 3, rate: 150 }] });
  ok("draft bill saved without stock", r.data.ok && r.data.bill.status === "draft");
  const draft = r.data.bill.id;
  const s2 = (await api("/api/products")).data.products.find((p) => p.id === item2.id);
  ok("draft did not add stock", Number(s2.stock_qty) === 0, s2.stock_qty);
  r = await api(`/api/inventory?bill=${draft}`);
  ok("draft opens for editing", r.data.ok && r.data.bill.lines.length === 1);
  r = await inv({ action: "delete-bill", id: draft });
  ok("draft deleted", r.data.ok);

  // ---------- Scan a supplier bill photo ----------
  const W = 1240;
  const H = 1500;
  const c = createCanvas(W, H);
  const x = c.getContext("2d");
  x.fillStyle = "#fff";
  x.fillRect(0, 0, W, H);
  x.fillStyle = "#000";
  x.font = "bold 46px Arial";
  x.fillText("AMBICA AGENCIES", 60, 90);
  x.font = "28px Arial";
  x.fillText(`GSTIN: ${g1}`, 60, 140);
  x.fillText("TAX INVOICE", 900, 90);
  x.fillText(`Invoice No: AB-${run}`, 60, 220);
  x.fillText("Date: 05/10/2026", 800, 220);
  x.fillText("Description          HSN      Qty     Rate      Amount", 60, 320);
  x.fillText(`${itemName}     0713     10     88.00     880.00`, 60, 380);
  x.fillText(`${item2Name}     1508     4     150.00     600.00`, 60, 440);
  x.fillText("Taxable Value                                   1480.00", 60, 540);
  x.fillText("CGST 2.5%                                         37.00", 60, 590);
  x.fillText("SGST 2.5%                                         37.00", 60, 640);
  x.fillText("Grand Total                                     1554.00", 60, 700);
  const form = new FormData();
  form.append("file", new Blob([c.toBuffer("image/png")], { type: "image/png" }), "bill.png");
  const t0 = Date.now();
  r = await api("/api/inventory/scan", form);
  const scan = r.data.scan;
  ok("photo read", r.data.ok, r.data.error || `${Date.now() - t0} ms, ${scan?.method}`);
  if (scan) {
    ok("vendor matched by GSTIN", scan.vendor.matchedId === vendorId, JSON.stringify(scan.vendor));
    ok("vendor bill number read", scan.billNo === `AB-${run}`, scan.billNo);
    ok("bill date read", scan.billDate === "2026-10-05", scan.billDate);
    ok("two item lines read", scan.lines.length === 2, JSON.stringify(scan.lines.map((l) => [l.description, l.qty, l.rate, l.amount])));
    ok("numbers inside an item name are kept", scan.lines[0]?.description === itemName && scan.lines[1]?.description === item2Name);
    ok("lines matched to the right shop items", scan.lines[0]?.itemId === item.id && scan.lines[1]?.itemId === item2.id, scan.lines.map((l) => l.itemName).join(", "));
    ok("qty and rate exact", scan.lines[0]?.qty === 10 && scan.lines[0]?.rate === 88 && scan.lines[1]?.qty === 4);
    ok("totals read", scan.taxable === 1480 && scan.tax === 74 && scan.total === 1554, `${scan.taxable} ${scan.tax} ${scan.total}`);
    ok("all checks pass", scan.checks.every((k) => k.ok), scan.checks.map((k) => k.label).join(" | "));
  }

  // ---------- Books ----------
  r = await api("/api/books?period=year");
  ok("books still balance", r.data.ok && r.data.balanced, `${r.data.debit} / ${r.data.credit}`);

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
