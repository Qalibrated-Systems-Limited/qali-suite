import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/auth";
import { can } from "@/lib/capabilities";
import { ArrowLeft, History } from "lucide-react";
import { getAuditOverviewPg, getAuditEventsPg } from "@/app/db/actions/audit-actions";
import AuditLogBoard from "./AuditLogBoard";

export const metadata = { title: "Audit log | Settings" };
export const dynamic = "force-dynamic";

export default async function AuditLogPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!can(session.user, "admin.manage")) redirect("/dashboard");
  const [overview, first] = await Promise.all([getAuditOverviewPg(), getAuditEventsPg({}, 1)]);
  return (
    <div className="max-w-6xl space-y-6 sm:p-2 lg:p-4">
      <div className="flex items-start gap-3">
        <Link href="/dashboard/settings" aria-label="Back to settings" className="mt-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold tracking-tight sm:text-2xl">
            <History className="h-6 w-6 text-primary" /> Audit log
          </h1>
          <p className="text-sm text-muted-foreground">
            Every record created, changed or deleted in any module, with who did it and when, plus sign-ins and
            exports. Recorded by the database itself, so nothing slips past it, and it cannot be edited or deleted.
          </p>
        </div>
      </div>
      <AuditLogBoard overview={overview} first={first} />
    </div>
  );
}
