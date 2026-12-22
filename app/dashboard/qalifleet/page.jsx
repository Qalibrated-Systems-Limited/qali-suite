import Link from "next/link";
import { getQaliFleetOverview } from "@/app/db/actions/qalifleet-actions";
import { Alert, Badge, Card, DataTable, SectionHeader, Stat, StatGrid } from "@/components/erp-ui";

export const dynamic = "force-dynamic";

// erp-ui is a client module, so its `fmt` helpers cannot run here.
const day = (d) =>
  d ? new Date(d).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" }) : "—";

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export default async function QaliFleetOverviewPage() {
  const o = await getQaliFleetOverview();

  if (!o.setup) {
    return (
      <Alert type="warning">
        No fleet yet: register your trucks, machines and drivers so the phones have something to start from.{" "}
        {o.canManage ? (
          <>
            Do it in <Link href="/dashboard/qalifleet/setup" style={{ textDecoration: "underline", fontWeight: 600 }}>Fleet setup</Link>.
          </>
        ) : (
          "Ask a fleet manager to register the fleet."
        )}
      </Alert>
    );
  }

  const docRows = [...o.expired, ...o.due].map((d) => [
    d.owner,
    d.item,
    d.ref || "—",
    day(d.expires),
    d.state === "expired" ? <Badge variant="red">Expired</Badge> : <Badge variant="amber">Due soon</Badge>,
  ]);

  return (
    <>
      <StatGrid>
        <Stat label="Waiting for approval" value={o.pendingRenewals} sub="document renewals" variant={o.pendingRenewals ? "amber" : undefined} icon="📄" />
        <Stat label="Cash to confirm" value={o.pendingCash} sub="deliveries declared" variant={o.pendingCash ? "amber" : undefined} icon="💵" />
        <Stat label="Documents" value={o.expired.length} sub={`expired · ${o.due.length} due in ${o.alertDays} days`} variant={o.expired.length ? "red" : "green"} icon="🗂️" />
        <Stat label="Records, last 24 h" value={o.events.recent} sub={`last ${when(o.events.lastAt)}`} icon="📱" />
        <Stat label="Phones" value={o.phones} sub={`${o.phonesWaiting} waiting to be set up · ${o.pins} PINs`} icon="🔐" />
        <Stat label="Vehicles" value={o.vehicles} sub={`${o.drivers} with a driver`} icon="🚛" />
      </StatGrid>

      {(o.pendingRenewals > 0 || o.pendingCash > 0) && (
        <Alert type="info">
          {o.pendingRenewals + o.pendingCash} waiting for the office. <Link href="/dashboard/qalifleet/approvals" style={{ textDecoration: "underline", fontWeight: 600 }}>Open approvals</Link>.
        </Alert>
      )}

      <Card style={{ padding: 0, marginBottom: 18 }}>
        <div style={{ padding: "16px 18px 0" }}>
          <SectionHeader title="Documents needing attention" sub={`Expired, or ending within ${o.alertDays} days. A driver renews a document from the phone; you approve it here.`} />
        </div>
        <DataTable headers={["Vehicle", "Document", "Reference", "Ends", ""]} rows={docRows} empty="Every document is in date." />
      </Card>

      <p style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
        Fleet setup version {o.setup.version}, saved by {o.setup.updatedByName} on {when(o.setup.updatedAt)}.
      </p>
    </>
  );
}
