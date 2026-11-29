import { auth } from "@/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { roleAllowed } from "@/lib/permissions";
import { can } from "@/lib/capabilities";
import { ADMIN_ROLES } from "@/lib/utils/role-gates";
import { getRolePermissionMatrix } from "@/app/db/actions/role-actions";
import RolesWorkspace from "./RolesWorkspace";
import EditorBoundary from "./EditorBoundary";

export const metadata = {
  title: "Roles & Permissions | Settings",
  description: "Every role and the permissions it holds.",
};
export const dynamic = "force-dynamic";

export default async function RolesPermissionsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!can(session.user, "system.settings")) redirect("/dashboard");

  const canManage = roleAllowed(session.user.role, ADMIN_ROLES);
  const matrix = await getRolePermissionMatrix();

  return (
    <div className="max-w-6xl space-y-5 sm:p-2 lg:p-4">
      <div className="flex items-start gap-3 border-b border-border pb-4">
        <Link
          href="/dashboard/settings"
          className="mt-1 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Back to settings"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-lg font-bold tracking-tight sm:text-2xl">
            <ShieldCheck className="h-6 w-6 text-primary" />
            Roles &amp; Permissions
          </h1>
          <p className="text-sm text-muted-foreground">
            Choose a role on the left, tick what it may do, and save. Permanent roles are always there — change their
            permissions, never their names. Custom roles are your own; create, rename or remove them.
            {canManage ? "" : " You can view these, but only an administrator can change them."}
          </p>
        </div>
      </div>

      <EditorBoundary>
        <RolesWorkspace modules={matrix.modules} roles={matrix.roles} canManage={canManage} />
      </EditorBoundary>

      <p className="text-xs text-muted-foreground">
        A saved change applies from the next page anyone opens. A role nobody has changed follows its standard permissions;
        Reset puts a changed role back to them.
      </p>
    </div>
  );
}
