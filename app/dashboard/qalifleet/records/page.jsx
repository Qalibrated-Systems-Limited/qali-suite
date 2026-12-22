import { getQaliFleetRecords } from "@/app/db/actions/qalifleet-actions";
import RecordsTable from "./RecordsTable";

export const dynamic = "force-dynamic";

export default async function QaliFleetRecordsPage({ searchParams }) {
  const sp = await searchParams;
  const type = typeof sp?.type === "string" && sp.type ? sp.type : null;
  const before = Number(sp?.before);
  const data = await getQaliFleetRecords({ type, before: Number.isFinite(before) && before > 0 ? before : null });
  return <RecordsTable {...data} type={type} />;
}
