import "server-only";
import { normaliseKraPin } from "./kra";

/**
 * Validate a PIN with KRA's PIN checker (GavaConnect). Needs credentials from
 * KRA's developer portal, set on the server:
 *   KRA_CONSUMER_KEY, KRA_CONSUMER_SECRET
 *   KRA_TOKEN_URL       (OAuth client-credentials token endpoint)
 *   KRA_PIN_CHECK_URL   (PIN checker endpoint)
 * Without them this reports that the check is not set up, and the PIN is only
 * checked for its format.
 */
export function kraCheckConfigured() {
  return Boolean(process.env.KRA_CONSUMER_KEY && process.env.KRA_CONSUMER_SECRET && process.env.KRA_TOKEN_URL && process.env.KRA_PIN_CHECK_URL);
}

export async function checkPinWithKra(rawPin: string): Promise<{ ok: boolean; summary: string }> {
  const pin = normaliseKraPin(rawPin);
  if (!kraCheckConfigured()) {
    return { ok: false, summary: "KRA check is not set up on the server (KRA_CONSUMER_KEY, KRA_CONSUMER_SECRET, KRA_TOKEN_URL, KRA_PIN_CHECK_URL)." };
  }
  try {
    const basic = Buffer.from(`${process.env.KRA_CONSUMER_KEY}:${process.env.KRA_CONSUMER_SECRET}`).toString("base64");
    const tokenRes = await fetch(process.env.KRA_TOKEN_URL!, { headers: { Authorization: `Basic ${basic}` }, signal: AbortSignal.timeout(15000) });
    const tokenBody = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
    if (!tokenRes.ok || !tokenBody.access_token) return { ok: false, summary: `KRA refused the credentials (HTTP ${tokenRes.status}).` };
    const res = await fetch(process.env.KRA_PIN_CHECK_URL!, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenBody.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ KRAPIN: pin }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, summary: `KRA answered HTTP ${res.status}: ${text.slice(0, 200)}` };
    // The answer names the taxpayer; keep it short for the record.
    return { ok: !/invalid|not found|does not exist/i.test(text), summary: text.slice(0, 500) };
  } catch (e) {
    return { ok: false, summary: `Could not reach KRA: ${(e as Error).message}` };
  }
}
