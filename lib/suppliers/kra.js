/**
 * KRA PINs. A PIN is a letter, nine digits and a letter: A for individuals,
 * P for companies and other bodies (e.g. P051234567X).
 */
export const KRA_PIN_PATTERN = /^[AP]\d{9}[A-Z]$/;

export function normaliseKraPin(raw) {
  return String(raw ?? "").replace(/\s+/g, "").toUpperCase();
}

export function kraPinProblem(raw) {
  const pin = normaliseKraPin(raw);
  if (!pin) return "Enter the supplier's KRA PIN — it is required for every supplier.";
  if (!KRA_PIN_PATTERN.test(pin)) {
    return "That is not a KRA PIN. It is a letter (A or P), nine digits and a letter, e.g. P051234567X.";
  }
  return null;
}

/** Name compared for duplicates: lower case, no punctuation, no Ltd/Limited. */
export function comparableName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/\b(limited|ltd|company|co|kenya|ke|plc|llc|inc)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
