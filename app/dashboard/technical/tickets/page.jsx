import { Suspense } from "react";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import AccessDenied from "../../projects/components/AccessDenied";
import { getServiceDesk } from "@/app/db/actions/service-desk-actions";
import ServiceDeskBoard from "./ServiceDeskBoard";

export const metadata = {
  title: "Service desk | Technical",
  description: "Every request from ticket to invoice — logged, assigned, worked, reviewed, confirmed and billed",
};
export const dynamic = "force-dynamic";

/**
 * The service desk (QaliSuite Service Desk — Ticket-to-Invoice Workflow).
 * Open to the technical team, the technical manager and the service desk.
 */
export default async function ServiceDeskPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const data = await getServiceDesk();
  if (!data.success) return <AccessDenied />;
  if (!data.me.isTechnician && !data.me.isManager && !data.me.desk && !data.me.isAdmin) return <AccessDenied />;
  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <Suspense>
        <ServiceDeskBoard data={JSON.parse(JSON.stringify(data))} />
      </Suspense>
    </div>
  );
}
