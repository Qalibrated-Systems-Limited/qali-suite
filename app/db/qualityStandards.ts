import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "./client";
import { cleanStandards, standardsFor } from "@/lib/quality-standards";

/** The company's own additions to the standards list. */
export async function customStandards(tx: Tx, companyId: string): Promise<string[]> {
  const [r] = (await tx.execute(sql`
    SELECT quality_custom_standards AS s FROM company_settings WHERE company_id = ${companyId}::uuid
  `)) as unknown as Array<{ s: string[] | null }>;
  return r?.s ?? [];
}

/** Every standard this company can choose. */
export async function companyStandards(tx: Tx, companyId: string) {
  return standardsFor(await customStandards(tx, companyId));
}

/** The chosen standards that exist here; refuses anything else. */
export async function checkedStandards(tx: Tx, companyId: string, chosen: unknown): Promise<string[]> {
  const list = Array.isArray(chosen) ? chosen.map(String) : typeof chosen === "string" && chosen ? [chosen] : [];
  const custom = await customStandards(tx, companyId);
  const ok = cleanStandards(list, custom);
  const unknown = list.filter((c) => c.trim() && !ok.includes(c.trim()));
  if (unknown.length) throw new Error(`Not a standard on this company's list: ${unknown.join(", ")}`);
  return ok;
}

export async function saveCustomStandards(tx: Tx, companyId: string, list: string[]) {
  await tx.execute(sql`
    INSERT INTO company_settings (company_id, quality_custom_standards)
    VALUES (${companyId}::uuid, ${`{${list.map((x) => `"${x.replace(/(["\\])/g, "\\$1")}"`).join(",")}}`}::text[])
    ON CONFLICT (company_id) DO UPDATE SET quality_custom_standards = EXCLUDED.quality_custom_standards
  `);
}
