import { NextResponse } from "next/server";
import { safeErrorMessage } from "@/lib/safe-error";
import { listAllCompanies } from "@/app/db/platform";
import { runServiceDeskJob } from "@/app/db/serviceDeskPublic";

/**
 * The service desk's clock, every 15 minutes, for every tenant: SLA alerts at
 * 75%, 100% and 150% of the resolution window (P1 breaches straight to the
 * Managing Director), one reminder to a silent client, then auto-close.
 * Protected by CRON_SECRET like the other cron routes.
 */
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const companies = await listAllCompanies();
    const results = [];
    for (const c of companies) {
      try {
        results.push({ company: c.id, ...(await runServiceDeskJob(String(c.id))) });
      } catch (err) {
        results.push({ company: c.id, error: safeErrorMessage(err, "failed") });
      }
    }
    return NextResponse.json({ ok: true, results });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error, "Service desk job failed") }, { status: 500 });
  }
}
