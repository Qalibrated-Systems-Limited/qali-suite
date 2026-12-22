import { getQaliFleetApprovals } from "@/app/db/actions/qalifleet-actions";
import ApprovalsBoard from "./ApprovalsBoard";

export const dynamic = "force-dynamic";

export default async function QaliFleetApprovalsPage() {
  const data = await getQaliFleetApprovals();
  return <ApprovalsBoard {...data} />;
}
