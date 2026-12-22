import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { Page } from "@/components/erp-ui";
import { canManageQaliFleet } from "@/lib/mobile/fleet";
import QaliFleetNav from "./QaliFleetNav";

export const metadata = {
  title: "QaliFleet | QaliSuite",
  description: "The QaliFleet phones: drivers' records, approvals, phones and the fleet setup.",
};

// The QaliFleet module: the office side of the QaliFleet phone app. Each page
// checks its own roles (app/db/actions/qalifleet-actions.ts); the tabs here
// only hide what a person cannot open.
export default async function QaliFleetLayout({ children }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return (
    <div style={{ padding: "clamp(16px, 2.4vw, 26px)" }}>
      <Page>
        <div style={{ marginBottom: 6 }}>
          <h1 style={{ fontSize: 22, fontWeight: 800, margin: 0, color: "var(--foreground)" }}>QaliFleet</h1>
          <p style={{ fontSize: 13, color: "var(--muted-foreground)", margin: "4px 0 0" }}>
            What drivers and operators record on the QaliFleet phones, and what the phones start from.
          </p>
        </div>
        <QaliFleetNav canManage={canManageQaliFleet(String(session.user.role ?? ""))} />
        {children}
      </Page>
    </div>
  );
}
