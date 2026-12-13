/**
 * Local Demo GST mode — never calls NIC.
 * Use this while building fake bills. Numbers are prefixed DEMO so nobody confuses them with a real IRN.
 */
import { createHash, randomBytes } from "crypto";

function sha64(parts: string[]) {
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

/** 64-char hex like a real IRN shape, but start is marked DEMO in ack fields / QR text. */
export function demoIrn(gstin: string, docNo: string, docDate: string, docType = "INV") {
  return sha64(["DEMO", gstin, docType, docNo, docDate]);
}

export function demoAckNo() {
  return String(100000000000000 + (Date.now() % 899999999999999));
}

export function demoAckDate() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

/** Signed QR is normally a JWT from NIC. Demo stores a clear string the print page can still draw. */
export function demoSignedQr(irn: string, gstin: string, docNo: string) {
  return JSON.stringify({
    Demo: true,
    Irn: irn,
    SellerGstin: gstin,
    DocNo: docNo,
    Note: "Quill DEMO — not a government IRN",
  });
}

export function demoEwbNumber() {
  // 12-digit style, but starts with 99 so it cannot collide with a real state series casually
  const n = BigInt("99" + String(Date.now()).slice(-10));
  return n.toString().slice(0, 12);
}

export function demoEwbValidUpto(days = 1) {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = d.getHours() > 12 ? d.getHours() - 12 : d.getHours() || 12;
  const ampm = d.getHours() >= 12 ? "PM" : "AM";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(h)}:${pad(d.getMinutes())}:00 ${ampm}`;
}

export function isDemoEnv(env: string | null | undefined) {
  return env === "demo";
}

/** Tiny delay so the UI feels like a portal round-trip. */
export async function demoPause(ms = 350) {
  await new Promise((r) => setTimeout(r, ms));
}

export function demoSessionToken() {
  return `DEMO-${randomBytes(12).toString("hex")}`;
}
