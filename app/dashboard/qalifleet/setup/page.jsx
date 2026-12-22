import { getQaliFleetSetup } from "@/app/db/actions/qalifleet-actions";
import SetupBoard from "./SetupBoard";

export const dynamic = "force-dynamic";

export default async function QaliFleetSetupPage() {
  const data = await getQaliFleetSetup();
  return <SetupBoard {...data} />;
}
