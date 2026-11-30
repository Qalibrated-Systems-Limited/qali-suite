import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/auth";
import { can } from "@/lib/capabilities";
import { ArrowLeft, DatabaseBackup } from "lucide-react";
import { getBackupStatusPg } from "@/app/db/actions/audit-actions";
import BackupsBoard from "./BackupsBoard";

export const metadata = { title: "Backups | Settings" };
export const dynamic = "force-dynamic";

export default async function BackupsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!can(session.user, "admin.manage")) redirect("/dashboard");
  const status = await getBackupStatusPg();
  return (
    <div className="max-w-5xl space-y-6 sm:p-2 lg:p-4">
      <div className="flex items-start gap-3">
        <Link href="/dashboard/settings" aria-label="Back to settings" className="mt-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold tracking-tight sm:text-2xl">
            <DatabaseBackup className="h-6 w-6 text-primary" /> Backups
          </h1>
          <p className="text-sm text-muted-foreground">
            The whole system is backed up every night, checked, encrypted and kept on a schedule. You can also take one now,
            or download your company&apos;s data.
          </p>
        </div>
      </div>
      <BackupsBoard status={status} />
    </div>
  );
}
