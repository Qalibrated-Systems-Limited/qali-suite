"use server";

import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { withAuthorizedTenant } from "../tenant";
import { userMessage } from "../errors";
import { PROCUREMENT_ROLES } from "@/lib/utils/role-gates";
import { checkPinWithKra, kraCheckConfigured } from "@/lib/suppliers/kraCheck";

/**
 * Supplier prequalification (suppliers_are_prequalified_with_their_documents).
 * Procurement reviews a supplier's documents and approves it (valid until a
 * date) or rejects it with a reason. Approval needs the KRA PIN certificate
 * and the tax compliance certificate attached.
 */

const DECIDERS = PROCUREMENT_ROLES as unknown as string[];
const REQUIRED = [
  ["kra_pin_certificate", "KRA PIN certificate"],
  ["tax_compliance", "tax compliance certificate"],
] as const;

export async function getSupplierPrequal(partyId: string) {
  try {
    return await withAuthorizedTenant([], async (tx) => {
      const [p] = (await tx.execute(sql`
        SELECT is_supplier AS "isSupplier", prequal_status AS status,
               to_char(prequal_valid_until, 'YYYY-MM-DD') AS "validUntil",
               prequal_decided_by_name AS "decidedBy", prequal_decided_at AS "decidedAt",
               prequal_notes AS notes, tax_pin AS "taxPin", kra_checked_at AS "kraCheckedAt", kra_check_result AS "kraResult",
               (prequal_status = 'approved' AND prequal_valid_until < CURRENT_DATE) AS lapsed
          FROM parties WHERE id = ${partyId}::uuid
      `)) as unknown as Array<Record<string, unknown>>;
      if (!p) return null;
      const docs = (await tx.execute(sql`
        SELECT DISTINCT category FROM inventory_documents WHERE entity_type = 'supplier' AND entity_id = ${partyId}::uuid
      `)) as unknown as Array<{ category: string }>;
      const have = new Set(docs.map((d) => d.category));
      const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
      return {
        ...p,
        status: p.lapsed ? "expired" : p.status,
        decidedAt: iso(p.decidedAt),
        kraCheckedAt: iso(p.kraCheckedAt),
        missing: REQUIRED.filter(([k]) => !have.has(k)).map(([, label]) => label),
        kraCheckAvailable: kraCheckConfigured(),
      };
    });
  } catch {
    return null;
  }
}

export async function decideSupplierPrequal(partyId: string, decision: "approved" | "rejected", validUntil: string, notes: string) {
  if (!["approved", "rejected"].includes(decision)) return { success: false, error: "Approve or reject." };
  const why = String(notes ?? "").trim();
  try {
    await withAuthorizedTenant(DECIDERS, async (tx, { user }) => {
      const [p] = (await tx.execute(sql`SELECT is_supplier FROM parties WHERE id = ${partyId}::uuid`)) as unknown as Array<{ is_supplier: boolean }>;
      if (!p?.is_supplier) throw new Error("Only a supplier is prequalified.");
      if (decision === "rejected" && !why) throw new Error("Say why the supplier is rejected.");
      if (decision === "approved") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil) || validUntil <= new Date().toISOString().slice(0, 10)) {
          throw new Error("Choose the date the prequalification is valid until (in the future).");
        }
        const docs = (await tx.execute(sql`
          SELECT DISTINCT category FROM inventory_documents WHERE entity_type = 'supplier' AND entity_id = ${partyId}::uuid
        `)) as unknown as Array<{ category: string }>;
        const have = new Set(docs.map((d) => d.category));
        const missing = REQUIRED.filter(([k]) => !have.has(k)).map(([, l]) => l);
        if (missing.length) throw new Error(`Attach the ${missing.join(" and the ")} before approving.`);
      }
      await tx.execute(sql`
        UPDATE parties SET prequal_status = ${decision},
               prequal_valid_until = ${decision === "approved" ? validUntil : null}::date,
               prequal_decided_by_name = ${user.name || "Procurement"}, prequal_decided_at = now(),
               prequal_notes = ${why}, updated_at = now()
         WHERE id = ${partyId}::uuid
      `);
    });
    revalidatePath(`/dashboard/parties/${partyId}`);
    revalidatePath("/dashboard/suppliers");
    return { success: true, message: decision === "approved" ? "Supplier prequalified" : "Supplier rejected" };
  } catch (error) {
    return { success: false, error: userMessage(error, "Could not record the decision.") };
  }
}

export async function runKraPinCheck(partyId: string) {
  try {
    const out = await withAuthorizedTenant(DECIDERS, async (tx) => {
      const [p] = (await tx.execute(sql`SELECT tax_pin FROM parties WHERE id = ${partyId}::uuid`)) as unknown as Array<{ tax_pin: string | null }>;
      if (!p?.tax_pin) throw new Error("This party has no KRA PIN to check.");
      const r = await checkPinWithKra(p.tax_pin);
      if (kraCheckConfigured()) {
        await tx.execute(sql`UPDATE parties SET kra_checked_at = now(), kra_check_result = ${r.summary} WHERE id = ${partyId}::uuid`);
      }
      return r;
    });
    revalidatePath(`/dashboard/parties/${partyId}`);
    return out.ok ? { success: true, message: "KRA confirmed the PIN" } : { success: false, error: out.summary };
  } catch (error) {
    return { success: false, error: userMessage(error, "Could not check the PIN.") };
  }
}
