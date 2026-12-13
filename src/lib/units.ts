/** Sale price is always for one of these. Quantity on a bill multiplies it. */
export const SALE_UNITS: { id: string; label: string }[] = [
  { id: "kg", label: "1 kg" },
  { id: "g", label: "1 g" },
  { id: "L", label: "1 L" },
  { id: "ml", label: "1 ml" },
  { id: "pc", label: "1 pc" },
  { id: "box", label: "1 box" },
  { id: "bag", label: "1 bag" },
  { id: "dz", label: "1 dozen" },
  { id: "strip", label: "1 strip" },
  { id: "pair", label: "1 pair" },
  { id: "m", label: "1 m" },
  { id: "job", label: "1 job" },
];

const ALIAS: Record<string, string> = {
  pcs: "pc",
  piece: "pc",
  pieces: "pc",
  nos: "pc",
  no: "pc",
  litre: "L",
  liter: "L",
  ltr: "L",
  l: "L",
  kilogram: "kg",
  kgs: "kg",
  kilo: "kg",
  gram: "g",
  grams: "g",
  dozen: "dz",
  meter: "m",
  metre: "m",
};

export function canonicalUnit(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "pc";
  const key = trimmed.toLowerCase();
  if (ALIAS[key]) return ALIAS[key];
  const hit = SALE_UNITS.find((u) => u.id.toLowerCase() === key);
  return hit ? hit.id : trimmed;
}

/** "1 kg", "1 L", "1 pc" — the amount the sale price is for. */
export function unitPhrase(raw: string | null | undefined): string {
  const id = canonicalUnit(raw);
  return SALE_UNITS.find((u) => u.id === id)?.label || `1 ${id}`;
}
