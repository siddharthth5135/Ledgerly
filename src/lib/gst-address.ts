/**
 * Pull city / pincode from customer or bill fields for NIC payloads.
 * Bill paste often embeds "Ahmedabad - 382405" in the address line only.
 */

export function pinOf(...parts: Array<string | number | null | undefined>): number {
  for (const part of parts) {
    if (part == null || part === "") continue;
    const digits = String(part).replace(/\D/g, "");
    if (digits.length >= 6) {
      const n = Number(digits.slice(0, 6));
      if (n >= 100000 && n <= 999999) return n;
    }
    const m = String(part).match(/\b([1-9]\d{5})\b/);
    if (m) return Number(m[1]);
  }
  return 0;
}

/** Prefer a short place name; fall back to "City - PIN" / last address segment. */
export function placeName(...parts: Array<string | null | undefined>): string {
  for (const part of parts) {
    const raw = String(part || "").trim();
    if (!raw) continue;
    // Explicit city field (not a multi-line address)
    if (!raw.includes("\n") && raw.length <= 40 && !/^\d+$/.test(raw)) {
      const cleaned = raw.replace(/\d{6}/g, "").replace(/[-–,]/g, " ").replace(/\s+/g, " ").trim();
      if (cleaned.length >= 3) return cleaned.slice(0, 50);
    }
  }
  for (const part of parts) {
    const raw = String(part || "").trim();
    if (!raw) continue;
    // "… Ahmedabad - 382405" or "Pune - 411001"
    const cityPin = raw.match(/([A-Za-z][A-Za-z .]{2,40})\s*[-–]\s*\d{6}\b/);
    if (cityPin) return cityPin[1].trim().slice(0, 50);
    const lines = raw.split(/[\n,]/).map((s) => s.replace(/\d{6}/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (line.length >= 3 && line.length <= 40 && !/^\d+$/.test(line) && !/survey|road|plot|near|floor|block/i.test(line)) {
        return line.slice(0, 50);
      }
    }
  }
  return "";
}
