/**
 * NIC session crypto. Official IRP samples use AES-256-ECB with PKCS7.
 * The AppKey decrypts Sek. The decrypted Sek encrypts the invoice and decrypts the response.
 * Never log the AppKey, Sek, or ciphertext.
 */
import { createCipheriv, createDecipheriv } from "crypto";

function algo(key: Buffer) {
  if (key.length === 16) return "aes-128-ecb";
  if (key.length === 24) return "aes-192-ecb";
  if (key.length === 32) return "aes-256-ecb";
  throw new Error(`Session key must be 16, 24, or 32 bytes (got ${key.length}).`);
}

function aesEcb(mode: "enc" | "dec", key: Buffer, input: Buffer): Buffer {
  if (mode === "enc") {
    const cipher = createCipheriv(algo(key), key, null);
    return Buffer.concat([cipher.update(input), cipher.final()]);
  }
  const decipher = createDecipheriv(algo(key), key, null);
  return Buffer.concat([decipher.update(input), decipher.final()]);
}

/** Decrypt the Sek NIC returned. Result is the raw AES key for this login. */
export function decryptSek(encryptedSekB64: string, appKey: Buffer): Buffer {
  const encrypted = Buffer.from(String(encryptedSekB64 || "").replace(/\s+/g, ""), "base64");
  if (!encrypted.length) throw new Error("NIC did not return a session key.");
  const plain = aesEcb("dec", appKey, encrypted);
  if (plain.length === 16 || plain.length === 24 || plain.length === 32) return plain;
  const asText = plain.toString("utf8").trim();
  if (/^[A-Za-z0-9+/]+=*$/.test(asText)) {
    const decoded = Buffer.from(asText, "base64");
    if (decoded.length === 16 || decoded.length === 24 || decoded.length === 32) return decoded;
  }
  throw new Error("NIC session key could not be unlocked. Check the sandbox or production public key matches this environment.");
}

/** Encrypt a JSON string for an IRP or e-Way POST body. Returns base64 ciphertext. */
export function encryptWithSek(json: string, sek: Buffer): string {
  return aesEcb("enc", sek, Buffer.from(json, "utf8")).toString("base64");
}

/** Decrypt an IRP or e-Way `Data` field. */
export function decryptWithSek(dataB64: string, sek: Buffer): string {
  const raw = Buffer.from(String(dataB64 || "").replace(/\s+/g, ""), "base64");
  return aesEcb("dec", sek, raw).toString("utf8");
}
