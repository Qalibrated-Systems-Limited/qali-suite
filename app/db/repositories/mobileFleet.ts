import { sql } from "drizzle-orm";
import type { Tx } from "../client";
import type { FleetEventInput } from "@/lib/mobile/fleet";

/**
 * The fleet records QaliFleet phones share. Migration
 * 20261222T121500_phones_keep_the_fleet_records. TENANT scope throughout:
 * row-level security keeps each company to its own rows.
 */

type Row = Record<string, unknown>;
const rowsOf = (r: unknown) => r as unknown as Row[];
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export interface FleetSetup {
  version: number;
  data: Record<string, unknown>;
  updatedAt: string;
  updatedByName: string;
}

export interface FleetEvent {
  seq: number;
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  userId: string | null;
  userName: string;
  userRole: string;
}

export async function getFleetSetup(tx: Tx): Promise<FleetSetup | null> {
  const [row] = rowsOf(
    await tx.execute(sql`SELECT data, version, updated_at, updated_by_name FROM fleet_mobile_setup LIMIT 1`),
  );
  if (!row) return null;
  return {
    version: Number(row.version),
    data: row.data as Record<string, unknown>,
    updatedAt: iso(row.updated_at),
    updatedByName: String(row.updated_by_name),
  };
}

/** Replaces the company's setup and bumps its version so phones reload it. */
export async function putFleetSetup(
  tx: Tx,
  companyId: string,
  data: Record<string, unknown>,
  actor: { id?: string | null; name?: string | null },
): Promise<FleetSetup> {
  const [row] = rowsOf(
    await tx.execute(sql`
      INSERT INTO fleet_mobile_setup (company_id, data, updated_by_id, updated_by_name)
      VALUES (${companyId}, ${JSON.stringify(data)}::jsonb, ${actor.id ?? null}, ${actor.name || "System"})
      ON CONFLICT (company_id) DO UPDATE
         SET data = EXCLUDED.data,
             version = fleet_mobile_setup.version + 1,
             updated_by_id = EXCLUDED.updated_by_id,
             updated_by_name = EXCLUDED.updated_by_name,
             updated_at = now()
      RETURNING data, version, updated_at, updated_by_name
    `),
  );
  return {
    version: Number(row.version),
    data: row.data as Record<string, unknown>,
    updatedAt: iso(row.updated_at),
    updatedByName: String(row.updated_by_name),
  };
}

/** The company's events after `afterSeq`, oldest first. */
export async function listFleetEvents(tx: Tx, afterSeq: number, limit: number): Promise<FleetEvent[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT seq, id, kind, payload, occurred_at, user_id, user_name, user_role
        FROM fleet_mobile_events
       WHERE seq > ${afterSeq}
       ORDER BY seq
       LIMIT ${limit}
    `),
  );
  return rows.map((r) => ({
    seq: Number(r.seq),
    id: String(r.id),
    kind: String(r.kind),
    payload: r.payload as Record<string, unknown>,
    occurredAt: iso(r.occurred_at),
    userId: r.user_id == null ? null : String(r.user_id),
    userName: String(r.user_name),
    userRole: String(r.user_role),
  }));
}

/**
 * Stores events from one phone, or from the QaliFleet pages in QaliSuite
 * (deviceId null). The person and device come from the session, not the
 * phone. An id already stored is skipped, so resending is harmless.
 * Returns the ids stored now or before.
 */
export async function recordFleetEvents(
  tx: Tx,
  ctx: { companyId: string; userId: string | null; userName: string; role: string; deviceId: string | null },
  events: FleetEventInput[],
): Promise<string[]> {
  const kept: string[] = [];
  for (const e of events) {
    await tx.execute(sql`
      INSERT INTO fleet_mobile_events
        (id, company_id, kind, payload, occurred_at, user_id, user_name, user_role, device_id)
      VALUES (${e.id}, ${ctx.companyId}, ${e.kind}, ${JSON.stringify(e.payload)}::jsonb, ${e.occurredAt},
              ${ctx.userId}, ${ctx.userName}, ${ctx.role}, ${ctx.deviceId})
      ON CONFLICT (company_id, id) DO NOTHING
    `);
    kept.push(e.id);
  }
  return kept;
}

/**
 * The newest events first, for the records page. `before` pages back by seq.
 */
export async function listRecentFleetEvents(
  tx: Tx,
  opts: { limit: number; before?: number | null; kind?: string | null; entryType?: string | null },
): Promise<FleetEvent[]> {
  const before = opts.before ?? null;
  const kind = opts.kind ?? null;
  const entryType = opts.entryType ?? null;
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT seq, id, kind, payload, occurred_at, user_id, user_name, user_role
        FROM fleet_mobile_events
       WHERE (${before}::bigint IS NULL OR seq < ${before}::bigint)
         AND (${kind}::text IS NULL OR kind = ${kind}::text)
         AND (${entryType}::text IS NULL OR payload->>'type' = ${entryType}::text)
       ORDER BY seq DESC
       LIMIT ${opts.limit}
    `),
  );
  return rows.map((r) => ({
    seq: Number(r.seq),
    id: String(r.id),
    kind: String(r.kind),
    payload: r.payload as Record<string, unknown>,
    occurredAt: iso(r.occurred_at),
    userId: r.user_id == null ? null : String(r.user_id),
    userName: String(r.user_name),
    userRole: String(r.user_role),
  }));
}

/** Counts for the QaliFleet overview. */
export async function fleetEventCounts(tx: Tx, since: Date) {
  const [row] = rowsOf(
    await tx.execute(sql`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE occurred_at >= ${since.toISOString()}::timestamptz)::int AS recent,
             max(occurred_at) AS last_at
        FROM fleet_mobile_events
    `),
  );
  return {
    total: Number(row?.total ?? 0),
    recent: Number(row?.recent ?? 0),
    lastAt: row?.last_at ? iso(row.last_at) : null,
  };
}
