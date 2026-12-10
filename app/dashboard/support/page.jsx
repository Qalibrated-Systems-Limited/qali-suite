import { Suspense } from "react";
import { auth } from "@/auth";
import { redirect } from "next/navigation";
import AccessDenied from "../projects/components/AccessDenied";
import { getServiceDesk } from "@/app/db/actions/service-desk-actions";
import ServiceDeskBoard from "../technical/tickets/ServiceDeskBoard";

export const metadata = {
  title: "Support desk | QaliSuite",
  description: "Every support request, step by step — logged, assigned, worked, reviewed and confirmed by the requester",
};
export const dynamic = "force-dynamic";

/**
 * The Support desk: the same workflow as the Technical service desk, for IT,
 * facilities, finance, HR and every other help desk ticket. Open to the
 * support agents and the desk managers; anyone raises a ticket from Shared
 * Services → Help Desk.
 */
export default async function SupportDeskPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const data = await getServiceDesk("support");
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
