import { getQaliFleetPhones } from "@/app/db/actions/qalifleet-actions";
import PhonesBoard from "./PhonesBoard";

export const dynamic = "force-dynamic";

export default async function QaliFleetPhonesPage() {
  const data = await getQaliFleetPhones();
  return <PhonesBoard {...data} />;
}
