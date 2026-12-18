/**
 * The project compiles with "strict": false, and without strictNullChecks
 * TypeScript does not narrow a union on a boolean field like `ok`. A type
 * predicate does narrow, in both modes, so the mobile code tests results
 * through these instead of `if (!r.ok)`.
 */
export function failed<T extends { ok: boolean }>(r: T): r is Extract<T, { ok: false }> {
  return r.ok === false;
}
export function notLive<T extends { live: boolean }>(r: T): r is Extract<T, { live: false }> {
  return r.live === false;
}
export function refused<T extends { allowed: boolean }>(r: T): r is Extract<T, { allowed: false }> {
  return r.allowed === false;
}
