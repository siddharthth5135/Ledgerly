/**
 * NIC e-Invoice and e-Way client. Each business uses its own portal login.
 * AuthToken and Sek are cached encrypted per business until they expire.
 * Invoice and e-Way bodies are AES-encrypted with Sek. Responses are decrypted the same way.
 * A failed call never invents an IRN or an e-Way number.
 */
import { createHash, publicEncrypt, randomBytes, constants } from "crypto";
import type { OwnerGstApiSecrets } from "@/lib/owner-gst-api";
import { clearGstSession, loadGstSession, saveGstSession } from "@/lib/owner-gst-api";
import { explainNicError } from "@/lib/gst-errors";
import { decryptSek, decryptWithSek, encryptWithSek } from "@/lib/nic-crypto";
import {
  demoAckDate,
  demoAckNo,
  demoEwbNumber,
  demoEwbValidUpto,
  demoIrn,
  demoPause,
  demoSignedQr,
  isDemoEnv,
} from "@/lib/gst-demo";

const SANDBOX_EINV_BASE = "https://einvapigateway.gstsandbox.nic.in/eivital/v1.04";
const PROD_EINV_BASE = "https://api.einvoice1.gst.gov.in/eivital/v1.04";
const SANDBOX_EWB_BASE = "https://ewb1api.gstsandbox.nic.in/ewaybillapi/v1.03";
const PROD_EWB_BASE = "https://api.ewaybillgst.gov.in/ewaybillapi/v1.03";

function einvBase(env: string) {
  return process.env.EINV_API_BASE || (env === "production" ? PROD_EINV_BASE : SANDBOX_EINV_BASE);
}
function ewbBase(env: string) {
  return process.env.EWB_API_BASE || (env === "production" ? PROD_EWB_BASE : SANDBOX_EWB_BASE);
}

/** Auth is v1.04. Generate IRN is v1.03 on the eicore service. */
function einvInvoiceUrl(env: string) {
  if (process.env.EINV_IRN_PATH) return process.env.EINV_IRN_PATH;
  return `${einvBase(env).replace("/eivital/v1.04", "/eicore/v1.03")}/Invoice`;
}
function einvCancelUrl(env: string) {
  return `${einvInvoiceUrl(env)}/Cancel`;
}
function einvEwayUrl(env: string) {
  return `${einvBase(env).replace("/eivital/v1.04", "/eiewb/v1.03")}/ewaybill`;
}

function loadPublicKeyPem(kind: "einv" | "ewb", env: string): string | null {
  const sandbox = env !== "production";
  const pem =
    kind === "einv"
      ? sandbox
        ? process.env.EINV_SANDBOX_PUBLIC_KEY_PEM || process.env.EINV_PUBLIC_KEY_PEM
        : process.env.EINV_PUBLIC_KEY_PEM
      : sandbox
        ? process.env.EWB_SANDBOX_PUBLIC_KEY_PEM ||
          process.env.EWB_PUBLIC_KEY_PEM ||
          process.env.EINV_SANDBOX_PUBLIC_KEY_PEM ||
          process.env.EINV_PUBLIC_KEY_PEM
        : process.env.EWB_PUBLIC_KEY_PEM || process.env.EINV_PUBLIC_KEY_PEM;
  if (!pem) return null;
  return pem.includes("BEGIN") ? pem : `-----BEGIN PUBLIC KEY-----\n${pem}\n-----END PUBLIC KEY-----`;
}

function rsaEncryptB64(pem: string, data: Buffer): string {
  const enc = publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_PADDING }, data);
  return enc.toString("base64");
}

export type NicSession = {
  authtoken: string;
  sek: Buffer;
  expiry: Date | null;
};

type Json = Record<string, unknown>;

function asJson(text: string): Json | null {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? (v as Json) : null;
  } catch {
    return null;
  }
}

function errorText(json: Json, fallback: string) {
  if (Array.isArray(json.ErrorDetails) && json.ErrorDetails.length) {
    return json.ErrorDetails.map((e) => {
      if (!e || typeof e !== "object") return String(e);
      const row = e as Json;
      return String(row.ErrorMessage || row.error_message || row.ErrorCode || e);
    }).join("; ");
  }
  const nested = json.error;
  if (nested && typeof nested === "object") {
    const row = nested as Json;
    if (row.message) return String(row.message);
  }
  return String(json.error_description || json.message || json.error || json.ErrorMessage || fallback);
}

function failedStatus(json: Json) {
  const status = String(json.Status ?? json.status ?? "");
  return status === "0" || status.toLowerCase() === "failed";
}

function parseExpiry(raw: unknown, kind: "einv" | "ewb"): Date {
  const text = String(raw || "").trim();
  if (text) {
    const iso = text.includes("T") ? text : text.replace(" ", "T");
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const minutes = kind === "einv" ? 60 : 360;
  return new Date(Date.now() + minutes * 60_000);
}

function tokenFrom(json: Json): { token: string; sek: string; expiryRaw: unknown } | null {
  const data = (json.Data || json.data) as Json | string | undefined;
  const bag: Json = data && typeof data === "object" ? data : json;
  const token = String(bag.AuthToken || bag.authtoken || bag.authToken || "");
  const sek = String(bag.Sek || bag.sek || "");
  if (!token || !sek) return null;
  return { token, sek, expiryRaw: bag.TokenExpiry || bag.expiry || bag.tokenExpiry };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  return { status: res.status, text, json: asJson(text) };
}

export type NicAuthResult = {
  ok: boolean;
  authtoken?: string;
  sek?: string;
  error?: string;
};

async function authenticateEinvoice(
  secrets: OwnerGstApiSecrets,
  forceRefresh: boolean
): Promise<{ ok: true; session: NicSession } | { ok: false; error: string }> {
  const cred = secrets.einv;
  const pem = loadPublicKeyPem("einv", secrets.apiEnv);
  if (!pem) {
    return {
      ok: false,
      error:
        "Platform missing NIC public key. Add EINV_PUBLIC_KEY_PEM to server .env (download from einv-apisandbox.nic.in developer portal — this is a public key, not your password).",
    };
  }
  const appKey = randomBytes(32);
  let dataEncrypted: string;
  try {
    const payload = Buffer.from(
      JSON.stringify({
        UserName: cred.username,
        Password: cred.password,
        AppKey: appKey.toString("base64"),
        ForceRefreshAccessToken: forceRefresh,
      }),
      "utf8"
    );
    dataEncrypted = rsaEncryptB64(pem, payload);
  } catch (e) {
    return {
      ok: false,
      error: `Could not encrypt auth payload with NIC public key: ${e instanceof Error ? e.message : "error"}`,
    };
  }
  try {
    const res = await postJson(
      `${einvBase(secrets.apiEnv)}/auth`,
      { client_id: cred.clientId, client_secret: cred.clientSecret, gstin: secrets.gstin },
      { Data: dataEncrypted }
    );
    if (!res.json) return { ok: false, error: explainNicError(`Auth HTTP ${res.status}: ${res.text.slice(0, 180)}`) };
    if (!res.status || res.status >= 500) {
      return { ok: false, error: explainNicError(errorText(res.json, `Auth failed HTTP ${res.status}`)) };
    }
    if (failedStatus(res.json)) return { ok: false, error: explainNicError(errorText(res.json, "Auth failed")) };
    const picked = tokenFrom(res.json);
    if (!picked) {
      return {
        ok: false,
        error: explainNicError(
          "Auth response had no AuthToken. Check username, password, GSTIN, sandbox versus production, and Client ID."
        ),
      };
    }
    let sek: Buffer;
    try {
      sek = decryptSek(picked.sek, appKey);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Could not unlock session key" };
    }
    return {
      ok: true,
      session: { authtoken: picked.token, sek, expiry: parseExpiry(picked.expiryRaw, "einv") },
    };
  } catch (e) {
    return { ok: false, error: `Network error calling NIC auth: ${e instanceof Error ? e.message : "failed"}` };
  }
}

/** Same login body the e-Invoice portal uses. Some e-Way hosts accept it too. */
async function authenticateDataStyle(
  base: string,
  cred: { username: string; password: string; clientId: string; clientSecret: string },
  gstin: string,
  pem: string,
  kind: "einv" | "ewb"
): Promise<{ ok: true; session: NicSession } | { ok: false; error: string }> {
  const appKey = randomBytes(32);
  let dataEncrypted: string;
  try {
    dataEncrypted = rsaEncryptB64(
      pem,
      Buffer.from(
        JSON.stringify({
          UserName: cred.username,
          Password: cred.password,
          AppKey: appKey.toString("base64"),
          ForceRefreshAccessToken: false,
        }),
        "utf8"
      )
    );
  } catch (e) {
    return { ok: false, error: `Could not encrypt auth payload: ${e instanceof Error ? e.message : "error"}` };
  }
  const res = await postJson(
    `${base}/auth`,
    { client_id: cred.clientId, client_secret: cred.clientSecret, gstin },
    { Data: dataEncrypted }
  );
  if (!res.json) return { ok: false, error: explainNicError(`Auth HTTP ${res.status}: ${res.text.slice(0, 180)}`) };
  if (failedStatus(res.json)) return { ok: false, error: explainNicError(errorText(res.json, "Auth failed")) };
  const picked = tokenFrom(res.json);
  if (!picked) return { ok: false, error: "Auth response had no AuthToken." };
  try {
    return {
      ok: true,
      session: { authtoken: picked.token, sek: decryptSek(picked.sek, appKey), expiry: parseExpiry(picked.expiryRaw, kind) },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not unlock session key" };
  }
}

async function authenticateEway(
  secrets: OwnerGstApiSecrets
): Promise<{ ok: true; session: NicSession } | { ok: false; error: string }> {
  const cred = secrets.ewb;
  const pem = loadPublicKeyPem("ewb", secrets.apiEnv);
  if (!pem) {
    return {
      ok: false,
      error:
        "Platform missing NIC public key. Add EWB_PUBLIC_KEY_PEM (or EINV_PUBLIC_KEY_PEM) to server .env. This is a public key, not your password.",
    };
  }
  const appKey = randomBytes(32);
  let passwordEnc: string;
  let appKeyEnc: string;
  try {
    passwordEnc = rsaEncryptB64(pem, Buffer.from(cred.password, "utf8"));
    appKeyEnc = rsaEncryptB64(pem, appKey);
  } catch (e) {
    return {
      ok: false,
      error: `Could not encrypt e-Way auth with NIC public key: ${e instanceof Error ? e.message : "error"}`,
    };
  }
  try {
    const res = await postJson(
      `${ewbBase(secrets.apiEnv)}/auth`,
      { client_id: cred.clientId, client_secret: cred.clientSecret, gstin: secrets.gstin },
      { action: "ACCESSTOKEN", username: cred.username, password: passwordEnc, app_key: appKeyEnc }
    );
    if (!res.json) return { ok: false, error: explainNicError(`e-Way auth HTTP ${res.status}: ${res.text.slice(0, 180)}`) };
    const picked = !failedStatus(res.json) ? tokenFrom(res.json) : null;
    if (!picked) {
      const fallback = await authenticateDataStyle(
        ewbBase(secrets.apiEnv),
        cred,
        secrets.gstin,
        pem,
        "ewb"
      );
      if (fallback.ok) return fallback;
      return {
        ok: false,
        error: explainNicError(errorText(res.json, fallback.error)),
      };
    }
    let sek: Buffer;
    try {
      sek = decryptSek(picked.sek, appKey);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Could not unlock e-Way session key" };
    }
    return {
      ok: true,
      session: { authtoken: picked.token, sek, expiry: parseExpiry(picked.expiryRaw, "ewb") },
    };
  } catch (e) {
    return { ok: false, error: `Network error calling e-Way auth: ${e instanceof Error ? e.message : "failed"}` };
  }
}

async function openSession(
  secrets: OwnerGstApiSecrets,
  kind: "einv" | "ewb",
  ownerId?: string,
  force?: boolean
): Promise<{ ok: true; session: NicSession } | { ok: false; error: string }> {
  const cred = kind === "einv" ? secrets.einv : secrets.ewb;
  if (!cred.username || !cred.password || !cred.clientId || !cred.clientSecret) {
    return {
      ok: false,
      error: "Missing API username, password, Client ID, or Client Secret. Save them under Settings → GST API.",
    };
  }
  if (!force && ownerId) {
    const cached = await loadGstSession(ownerId, kind);
    if (cached) return { ok: true, session: { authtoken: cached.token, sek: cached.sek, expiry: cached.expiry } };
  }
  const auth = kind === "einv" ? await authenticateEinvoice(secrets, false) : await authenticateEway(secrets);
  if (!auth.ok) return auth;
  if (ownerId && auth.session.expiry) {
    await saveGstSession(ownerId, kind, {
      token: auth.session.authtoken,
      sek: auth.session.sek,
      expiry: auth.session.expiry,
    });
  }
  return auth;
}

function unwrapData(json: Json, sek: Buffer): Json {
  const data = json.Data ?? json.data;
  if (typeof data === "string" && data.trim()) {
    const text = decryptWithSek(data, sek);
    const inner = asJson(text);
    if (inner) return inner;
    return { rawText: text };
  }
  if (data && typeof data === "object") return data as Json;
  return json;
}

function einvHeaders(secrets: OwnerGstApiSecrets, token: string) {
  return {
    client_id: secrets.einv.clientId,
    client_secret: secrets.einv.clientSecret,
    gstin: secrets.gstin,
    user_name: secrets.einv.username,
    AuthToken: token,
  };
}

export async function testOwnerGstConnection(
  secrets: OwnerGstApiSecrets,
  kind: "einv" | "ewb",
  ownerId?: string
): Promise<{ ok: boolean; message: string }> {
  const cred = kind === "einv" ? secrets.einv : secrets.ewb;
  if (!cred.enabled) {
    return { ok: false, message: `Enable ${kind === "einv" ? "e-Invoice" : "e-Way"} in Settings first.` };
  }
  if (!secrets.gstin || secrets.gstin.length !== 15) {
    return { ok: false, message: "GSTIN must be 15 characters." };
  }
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause(200);
    return {
      ok: true,
      message: `${kind === "einv" ? "e-Invoice" : "e-Way"} Demo mode OK. No NIC call — safe for fake bills. Switch to Sandbox when you have portal credentials.`,
    };
  }
  const auth = await openSession(secrets, kind, ownerId, true);
  if (!auth.ok) return { ok: false, message: auth.error };
  return {
    ok: true,
    message: `${kind === "einv" ? "e-Invoice" : "e-Way"} login succeeded (${secrets.apiEnv}). A session token was saved for this business.`,
  };
}

export type IrnSubmitResult = {
  ok: boolean;
  irn?: string;
  ackNo?: string;
  ackDate?: string;
  signedQr?: string;
  error?: string;
};

async function submitEncrypted(
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  session: NicSession
): Promise<{ ok: true; data: Json } | { ok: false; error: string; invalidToken?: boolean }> {
  const res = await postJson(url, headers, { Data: encryptWithSek(JSON.stringify(payload), session.sek) });
  if (!res.json) return { ok: false, error: explainNicError(`HTTP ${res.status}: ${res.text.slice(0, 180)}`) };
  if (failedStatus(res.json) || res.status === 401) {
    const error = explainNicError(errorText(res.json, `Request failed HTTP ${res.status}`));
    return { ok: false, error, invalidToken: /token/i.test(error) };
  }
  try {
    return { ok: true, data: unwrapData(res.json, session.sek) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read the portal response" };
  }
}

export async function submitEinvoiceIrn(
  secrets: OwnerGstApiSecrets,
  payload: unknown,
  ownerId?: string
): Promise<IrnSubmitResult> {
  if (!secrets.einv.enabled) return { ok: false, error: "e-Invoice is not enabled for this business." };
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause();
    const body = (payload && typeof payload === "object" ? payload : {}) as {
      DocDtls?: { No?: string; Dt?: string; Typ?: string };
      SellerDtls?: { Gstin?: string };
    };
    const docNo = String(body.DocDtls?.No || "DEMO");
    const docDate = String(body.DocDtls?.Dt || "");
    const docType = String(body.DocDtls?.Typ || "INV");
    const gstin = String(body.SellerDtls?.Gstin || secrets.gstin);
    const irn = demoIrn(gstin, docNo, docDate, docType);
    return {
      ok: true,
      irn,
      ackNo: demoAckNo(),
      ackDate: demoAckDate(),
      signedQr: demoSignedQr(irn, gstin, docNo),
    };
  }
  let auth = await openSession(secrets, "einv", ownerId);
  if (!auth.ok) return { ok: false, error: auth.error };
  const url = einvInvoiceUrl(secrets.apiEnv);
  try {
    let sent = await submitEncrypted(url, einvHeaders(secrets, auth.session.authtoken), payload, auth.session);
    if (!sent.ok && sent.invalidToken && ownerId) {
      await clearGstSession(ownerId, "einv");
      auth = await openSession(secrets, "einv", ownerId, true);
      if (!auth.ok) return { ok: false, error: auth.error };
      sent = await submitEncrypted(url, einvHeaders(secrets, auth.session.authtoken), payload, auth.session);
    }
    if (!sent.ok) return { ok: false, error: sent.error };
    const irn = String(sent.data.Irn || sent.data.IRN || "");
    if (!irn) {
      return { ok: false, error: explainNicError(errorText(sent.data, "The portal response had no IRN.")) };
    }
    return {
      ok: true,
      irn,
      ackNo: String(sent.data.AckNo || sent.data.ackNo || "") || undefined,
      ackDate: String(sent.data.AckDt || sent.data.ackDate || "") || undefined,
      signedQr: String(sent.data.SignedQRCode || sent.data.QRCode || "") || undefined,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "IRN submit failed" };
  }
}

export async function cancelEinvoiceIrn(
  secrets: OwnerGstApiSecrets,
  irn: string,
  reason: string,
  remark: string,
  ownerId?: string
): Promise<{ ok: boolean; error?: string }> {
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause(200);
    if (!irn) return { ok: false, error: "No IRN to cancel." };
    return { ok: true };
  }
  const auth = await openSession(secrets, "einv", ownerId);
  if (!auth.ok) return { ok: false, error: auth.error };
  try {
    const sent = await submitEncrypted(
      einvCancelUrl(secrets.apiEnv),
      einvHeaders(secrets, auth.session.authtoken),
      { Irn: irn, CnlRsn: reason || "2", CnlRem: remark || "Data entry mistake" },
      auth.session
    );
    if (!sent.ok) return { ok: false, error: sent.error };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Cancel failed" };
  }
}

export type EwbSubmitResult = {
  ok: boolean;
  ewbNumber?: string;
  validUpto?: string;
  error?: string;
};

function ewbHeaders(secrets: OwnerGstApiSecrets, token: string) {
  return {
    client_id: secrets.ewb.clientId,
    client_secret: secrets.ewb.clientSecret,
    gstin: secrets.gstin,
    username: secrets.ewb.username,
    authtoken: token,
  };
}

async function submitEwayAction(
  secrets: OwnerGstApiSecrets,
  action: string,
  payload: unknown,
  ownerId?: string
): Promise<EwbSubmitResult & { data?: Json }> {
  if (!secrets.ewb.enabled) return { ok: false, error: "e-Way is not enabled for this business." };
  let auth = await openSession(secrets, "ewb", ownerId);
  if (!auth.ok) return { ok: false, error: auth.error };
  const url = `${ewbBase(secrets.apiEnv)}/ewayapi`;
  const send = async (session: NicSession) => {
    const res = await postJson(
      url,
      ewbHeaders(secrets, session.authtoken),
      { action, data: encryptWithSek(JSON.stringify(payload), session.sek) }
    );
    if (!res.json) return { ok: false as const, error: explainNicError(`EWB HTTP ${res.status}: ${res.text.slice(0, 180)}`) };
    if (failedStatus(res.json)) {
      const error = explainNicError(errorText(res.json, "e-Way request failed"));
      return { ok: false as const, error, invalidToken: /token/i.test(error) };
    }
    try {
      return { ok: true as const, data: unwrapData(res.json, session.sek) };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Could not read the e-Way response" };
    }
  };
  try {
    let sent = await send(auth.session);
    if (!sent.ok && "invalidToken" in sent && sent.invalidToken && ownerId) {
      await clearGstSession(ownerId, "ewb");
      auth = await openSession(secrets, "ewb", ownerId, true);
      if (!auth.ok) return { ok: false, error: auth.error };
      sent = await send(auth.session);
    }
    if (!sent.ok) return { ok: false, error: sent.error };
    const data = sent.data;
    const ewb = String(data.ewayBillNo || data.EwbNo || data.ewbNumber || "");
    return {
      ok: true,
      ewbNumber: ewb || undefined,
      validUpto: String(data.validUpto || data.ValidUpto || "") || undefined,
      data,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "e-Way submit failed" };
  }
}

/** Standalone e-Way bill. Do not use this when the invoice already has an IRN. */
export async function submitEwayBill(
  secrets: OwnerGstApiSecrets,
  payload: unknown,
  ownerId?: string
): Promise<EwbSubmitResult> {
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause();
    if (!secrets.ewb.enabled) return { ok: false, error: "e-Way is not enabled for this business." };
    return { ok: true, ewbNumber: demoEwbNumber(), validUpto: demoEwbValidUpto() };
  }
  const sent = await submitEwayAction(secrets, "GENEWAYBILL", payload, ownerId);
  if (!sent.ok) return sent;
  if (!sent.ewbNumber) return { ok: false, error: "The portal response had no e-Way number." };
  return sent;
}

/**
 * e-Way bill from an IRN. Uses the e-Invoice login, not the standalone e-Way login.
 */
export async function submitEwayByIrn(
  secrets: OwnerGstApiSecrets,
  payload: unknown,
  ownerId?: string
): Promise<EwbSubmitResult> {
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause();
    if (!secrets.einv.enabled) return { ok: false, error: "e-Invoice is not enabled for this business." };
    return { ok: true, ewbNumber: demoEwbNumber(), validUpto: demoEwbValidUpto() };
  }
  if (!secrets.einv.enabled) return { ok: false, error: "e-Invoice is not enabled for this business." };
  let auth = await openSession(secrets, "einv", ownerId);
  if (!auth.ok) return { ok: false, error: auth.error };
  const url = einvEwayUrl(secrets.apiEnv);
  try {
    let sent = await submitEncrypted(url, einvHeaders(secrets, auth.session.authtoken), payload, auth.session);
    if (!sent.ok && sent.invalidToken && ownerId) {
      await clearGstSession(ownerId, "einv");
      auth = await openSession(secrets, "einv", ownerId, true);
      if (!auth.ok) return { ok: false, error: auth.error };
      sent = await submitEncrypted(url, einvHeaders(secrets, auth.session.authtoken), payload, auth.session);
    }
    if (!sent.ok) return { ok: false, error: sent.error };
    const ewb = String(sent.data.EwbNo || sent.data.ewayBillNo || sent.data.ewbNumber || "");
    if (!ewb) return { ok: false, error: explainNicError(errorText(sent.data, "The portal response had no e-Way number.")) };
    return {
      ok: true,
      ewbNumber: ewb,
      validUpto: String(sent.data.EwbValidTill || sent.data.ValidUpto || sent.data.validUpto || "") || undefined,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "e-Way from IRN failed" };
  }
}

export async function cancelEwayBill(
  secrets: OwnerGstApiSecrets,
  ewbNumber: string,
  remark: string,
  ownerId?: string
): Promise<{ ok: boolean; error?: string }> {
  if (isDemoEnv(secrets.apiEnv)) {
    await demoPause(200);
    if (!ewbNumber) return { ok: false, error: "No e-Way number to cancel." };
    return { ok: true };
  }
  const sent = await submitEwayAction(
    secrets,
    "CANEWB",
    { ewbNo: Number(ewbNumber), cancelRsnCode: 2, cancelRmrk: remark || "Data entry mistake" },
    ownerId
  );
  if (!sent.ok) return { ok: false, error: sent.error };
  return { ok: true };
}

/** Fingerprint for logs without leaking secrets */
export function credFingerprint(secrets: OwnerGstApiSecrets) {
  return createHash("sha256")
    .update(`${secrets.gstin}:${secrets.einv.username}:${secrets.apiEnv}`)
    .digest("hex")
    .slice(0, 12);
}

/** NIC datetimes are India time, often `dd/MM/yyyy hh:mm:ss AM`. */
export function parseNicDateTime(raw: string | null | undefined): Date | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
  if (m) {
    let h = Number(m[4] || 0);
    const ampm = (m[7] || "").toUpperCase();
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    const iso = `${m[3]}-${m[2]}-${m[1]}T${String(h).padStart(2, "0")}:${m[5] || "00"}:${m[6] || "00"}+05:30`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s.includes(" ") ? s.replace(" ", "T") : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
