import { NextResponse } from "next/server";
import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { auth } from "@/auth";
import { safeErrorMessage } from "@/lib/safe-error";
import { withAuthorizedTenant } from "@/app/db/tenant";
import { ADMIN_ROLES } from "@/lib/utils/role-gates";
import { noteAudit } from "@/app/db/audit";

/**
 * Everything this company holds, as one compressed JSON file — the company's
 * own copy of its data (portability, and a second copy kept off our servers).
 *
 * Read under the company's row-level security, so it holds this company's
 * rows and nothing else; secrets (password hashes, tokens, keys) are masked.
 * The server's nightly backups are separate and cover the whole system.
 */
const SECRET = /(password|passwd|secret|token|api_?key|key_hash|otp|totp|private_key|signature)/i;
const SKIP = new Set(["audit_events", "entry_counters", "notifications", "sync_logs", "kpi_snapshots", "bank_feed_line_suggestions"]);

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const out = await withAuthorizedTenant([...ADMIN_ROLES], async (tx, { companyId, user }) => {
      const tables = await tx.execute(sql`
        SELECT DISTINCT c.table_name AS t
          FROM information_schema.columns c
          JOIN information_schema.tables tb USING (table_schema, table_name)
         WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE' AND c.column_name = 'company_id'
         ORDER BY 1
      `);
      const data = {};
      let rows = 0;
      for (const { t } of tables) {
        if (SKIP.has(t)) continue;
        const list = await tx.execute(sql`SELECT * FROM ${sql.identifier(t)} WHERE company_id = ${companyId}::uuid`);
        if (!list.length) continue;
        data[t] = list.map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r)) o[k] = SECRET.test(k) ? "••••" : v;
          return o;
        });
        rows += list.length;
      }
      // The people with access here — names and roles, never credentials.
      data.users = await tx.execute(sql`
        SELECT u.id, u.name, u.email, a.role, u.status
          FROM user_company_access a JOIN users u ON u.id = a.user_id
         WHERE a.company_id = ${companyId}::uuid
      `);
      await noteAudit(
        { action: "export", entityTable: "companies", entityId: String(companyId), summary: `Downloaded all company data (${rows} records)` },
        tx,
      );
      return {
        exportedAt: new Date().toISOString(),
        exportedBy: user.name,
        companyId: String(companyId),
        format: "QaliSuite company export v1 — one key per table, each an array of rows",
        data,
      };
    });

    const body = gzipSync(Buffer.from(JSON.stringify(out)));
    return new NextResponse(body, {
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="qalisuite-company-data-${new Date().toISOString().slice(0, 10)}.json.gz"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error, "Could not export the company's data") }, { status: 500 });
  }
}
