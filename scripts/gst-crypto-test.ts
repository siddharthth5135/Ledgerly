// @ts-nocheck — run with node --experimental-strip-types, which needs the .ts import suffix.
import { randomBytes } from "crypto";
import { decryptSek, decryptWithSek, encryptWithSek } from "../src/lib/nic-crypto.ts";
import { buildEinvoicePayload } from "../src/lib/gst-compliance.ts";
import { explainNicError } from "../src/lib/gst-errors.ts";

const appKey = randomBytes(32);
const sek = randomBytes(32);
const wrapped = encryptWithSek(sek.toString("base64"), appKey);
const opened = decryptSek(wrapped, appKey);
if (!opened.equals(sek)) throw new Error("Sek round-trip failed");

const invoice = JSON.stringify({ Version: "1.1", DocDtls: { No: "INV-1" } });
const back = decryptWithSek(encryptWithSek(invoice, sek), sek);
if (back !== invoice) throw new Error("Invoice round-trip failed");

const bad = buildEinvoicePayload({
  sellerGstin: "24AAAAA0000A1Z5",
  sellerName: "Seller",
  sellerAddr: "Address",
  sellerLoc: "",
  sellerPin: 0,
  sellerStateCode: "24",
  buyerGstin: "27BBBBB0000B1Z5",
  buyerName: "Buyer",
  buyerAddr: "Address",
  buyerLoc: "Mumbai",
  buyerPin: 400001,
  buyerStateCode: "27",
  invoiceNumber: "1",
  invoiceDate: "28/09/2026",
  items: [{ desc: "Cloth", hsn: "5208", qty: 1, rate: 100, gstPercent: 5, amount: 100 }],
  total: 105,
  igst: 5,
  cgst: 0,
});
if (bad.ok) throw new Error("Pin 0 should be rejected");
if (!/pincode/i.test(bad.error)) throw new Error(`Unexpected pin error: ${bad.error}`);

const good = buildEinvoicePayload({
  sellerGstin: "24AAAAA0000A1Z5",
  sellerName: "Seller",
  sellerAddr: "Ring road",
  sellerLoc: "Ahmedabad",
  sellerPin: 380001,
  sellerStateCode: "24",
  buyerGstin: "27BBBBB0000B1Z5",
  buyerName: "Buyer",
  buyerAddr: "Lane 2",
  buyerLoc: "Mumbai",
  buyerPin: 400001,
  buyerStateCode: "27",
  invoiceNumber: "INV-1",
  invoiceDate: "28/09/2026",
  items: [{ desc: "Cloth", hsn: "5208", qty: 2, unit: "pcs", rate: 100, gstPercent: 5, amount: 200 }],
  total: 210,
  igst: 10,
  cgst: 0,
});
if (!good.ok) throw new Error(good.error);
const payload = good.payload as {
  SellerDtls: { Pin: number; Loc: string };
  ItemList: Array<{ HsnCd: string; Unit: string; IgstAmt: number; CgstAmt: number }>;
};
if (payload.SellerDtls.Pin !== 380001) throw new Error("Seller pin not kept");
if (payload.SellerDtls.Loc !== "Ahmedabad") throw new Error("City not kept");
if (payload.ItemList[0].HsnCd !== "5208") throw new Error("HSN changed");
if (payload.ItemList[0].Unit !== "NOS") throw new Error("Unit not mapped");
if (payload.ItemList[0].CgstAmt !== 0 || payload.ItemList[0].IgstAmt <= 0) {
  throw new Error("Interstate tax split is wrong");
}

const plain = explainNicError("Duplicate IRN");
if (!/already registered/i.test(plain)) throw new Error("Error text not translated");

console.log("gst crypto and payload ok");
