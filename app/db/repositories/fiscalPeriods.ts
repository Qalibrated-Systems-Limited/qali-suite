import { sql } from "drizzle-orm";
import type { Tx } from "../client";
import { createJournalEntry } from "./journal";

/**
 * Fiscal periods — the calendar the ledger closes against.
 *
 * MOST OF THE MONGO SERVICE'S GUARDS ARE ALREADY IN THE DATABASE, and are
 * better there:
 *
 *   overlapping periods      `fiscal_periods_company_year_month_uq`
 *   duplicate period codes   `fiscal_periods_company_code_uq`
 *   end before start         `fiscal_periods_date_order`
 *   posting into a closed
 *   or locked period         trigger `trg_resolve_fiscal_period` (0001, 0030),
 *                            which refuses the INSERT rather than trusting the
 *                            application to check first
 *
 * What is left here is the part SQL cannot state: that a period with unposted
 * work in it is not finished, and that closing one moves the year's profit to
 * retained earnings.
 */

export interface FiscalPeriodRow {
  id: string;
  year: number;
  month: number;
  periodName: string;
  periodCode: string;
  startDate: string;
  endDate: string;
  status: string;
  closedAt: Date | null;
  lockedAt: Date | null;
}

function shape(r: Record<string, unknown>): FiscalPeriodRow {
  return {
    id: String(r.id),
    year: Number(r.year),
    month: Number(r.month),
    periodName: String(r.period_name),
    periodCode: String(r.period_code),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    status: String(r.status),
    closedAt: (r.closed_at as Date) ?? null,
    lockedAt: (r.locked_at as Date) ?? null,
  };
}

export async function listPeriods(
  tx: Tx,
  opts: { year?: number; status?: string; limit?: number } = {},
) {
  const where = [sql`TRUE`];
  if (opts.year) where.push(sql`year = ${opts.year}`);
  if (opts.status && opts.status !== "all") {
    where.push(sql`status = ${opts.status}::fiscal_period_status`);
  }

  const rows = (await tx.execute(sql`
    SELECT * FROM fiscal_periods
     WHERE ${sql.join(where, sql` AND `)}
     ORDER BY year DESC, month DESC
     LIMIT ${Math.min(opts.limit ?? 100, 500)}
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map(shape);
}

export async function getPeriod(tx: Tx, periodId: string) {
  const [row] = (await tx.execute(sql`
    SELECT * FROM fiscal_periods WHERE id = ${periodId}::uuid
  `)) as unknown as Array<Record<string, unknown>>;
  return row ? shape(row) : null;
}

/** The period containing today, which is what "current" means to a ledger. */
export async function getCurrentPeriod(tx: Tx) {
  const [row] = (await tx.execute(sql`
    SELECT * FROM fiscal_periods
     WHERE CURRENT_DATE BETWEEN start_date AND end_date
     LIMIT 1
  `)) as unknown as Array<Record<string, unknown>>;
  return row ? shape(row) : null;
}

/** The tiles above the fiscal periods page. */
export async function getPeriodStats(tx: Tx) {
  const [row] = (await tx.execute(sql`
    SELECT count(*)::int                                        AS total,
           count(*) FILTER (WHERE status = 'open')::int         AS open,
           count(*) FILTER (WHERE status = 'closed')::int       AS closed,
           count(*) FILTER (WHERE status = 'locked')::int       AS locked,
           count(*) FILTER (WHERE status = 'future')::int       AS future,
           count(*) FILTER (
             WHERE status = 'open' AND end_date < CURRENT_DATE
           )::int                                               AS overdue
      FROM fiscal_periods
  `)) as unknown as Array<Record<string, unknown>>;

  // The accountant dashboard prints `currentPeriod.name`, so the field is
  // `name` and not `periodName` — the Mongo shape, kept.
  const current = await getCurrentPeriod(tx);

  return {
    total: Number(row.total),
    open: Number(row.open),
    closed: Number(row.closed),
    locked: Number(row.locked),
    future: Number(row.future),
    // Open but past its end date — the month somebody forgot to close.
    overdue: Number(row.overdue),
    /**
     * THE DATES ARE HERE BECAUSE A CALLER PRINTS THEM.
     *
     * This returned `{ id, name, status }` and the fiscal periods page did
     * `format(new Date(currentPeriod.startDate), "MMM d")` — on a field that
     * was never in the object. `new Date(undefined)` is an Invalid Date and
     * date-fns throws `RangeError: Invalid time value` on one, uncaught, in a
     * server component. The whole page became "Oops! Something went wrong".
     *
     * It only broke for companies that HAVE a period covering today: without
     * one, `currentPeriod` is null and the page takes its "No Active Period"
     * branch and renders. So the page worked until a tenant had a current
     * period, which is to say it worked until it mattered.
     *
     * The test asserted `typeof stats.currentPeriod.name === "string"` and the
     * status, and passed throughout — a shape test proves the query, not that
     * the caller can read what came back.
     */
    currentPeriod: current
      ? {
          id: current.id,
          name: current.periodName,
          status: current.status,
          startDate: current.startDate,
          endDate: current.endDate,
        }
      : null,
  };
}

/**
 * What a period holds, derived rather than stored.
 *
 * The Mongo period document carried `statistics` and `closingBalances` fields
 * written at close time, which is a cache of the ledger that can disagree with
 * it. Counted here on demand instead.
 */
export async function getPeriodSummary(tx: Tx, periodId: string) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");

  const [row] = (await tx.execute(sql`
    SELECT
      -- DISTINCT because the join multiplies by lines: a two-line entry
      -- would otherwise report as two entries, and the close guard would
      -- tell the user there are twice as many drafts as there are.
      count(DISTINCT e.id) FILTER (WHERE e.status = 'posted')::int AS posted,
      count(DISTINCT e.id) FILTER (WHERE e.status = 'draft')::int  AS drafts,
      COALESCE(SUM(l.debit), 0)::numeric(19,4)          AS total_debit,
      COALESCE(SUM(l.credit), 0)::numeric(19,4)         AS total_credit,
      COALESCE(SUM(l.credit - l.debit) FILTER (
        WHERE a.account_type = 'revenue' AND e.status = 'posted'
      ), 0)::numeric(19,4)                              AS revenue,
      COALESCE(SUM(l.debit - l.credit) FILTER (
        WHERE a.account_type = 'expense' AND e.status = 'posted'
      ), 0)::numeric(19,4)                              AS expenses
      FROM journal_entries e
      LEFT JOIN journal_lines l ON l.entry_id = e.id
      LEFT JOIN accounts a ON a.id = l.account_id
     WHERE e.entry_date BETWEEN ${period.startDate}::date AND ${period.endDate}::date
  `)) as unknown as Array<Record<string, unknown>>;

  const revenue = Number(row.revenue);
  const expenses = Number(row.expenses);
  return {
    period,
    postedEntries: Number(row.posted),
    draftEntries: Number(row.drafts),
    totalDebit: String(row.total_debit),
    totalCredit: String(row.total_credit),
    revenue,
    expenses,
    netResult: revenue - expenses,
  };
}

/** What still stands between this period and being closed. */
export async function getClosingChecklist(tx: Tx, periodId: string) {
  const summary = await getPeriodSummary(tx, periodId);
  return [
    {
      id: "status",
      label: "Period is open",
      done: summary.period.status === "open",
      blocking: true,
    },
    {
      id: "drafts",
      label: "No unposted journal entries",
      done: summary.draftEntries === 0,
      blocking: true,
      detail:
        summary.draftEntries > 0
          ? `${summary.draftEntries} draft ${summary.draftEntries === 1 ? "entry" : "entries"}`
          : undefined,
    },
    {
      id: "balanced",
      label: "Debits equal credits",
      done: Number(summary.totalDebit) === Number(summary.totalCredit),
      blocking: false,
    },
  ];
}

/**
 * Creates one period.
 *
 * `periodCode` and `periodName` are derived from the dates rather than typed,
 * so the two cannot disagree — and the unique index on (company, code) then
 * means the same month cannot be created twice under two different names.
 */
export async function createPeriod(
  tx: Tx,
  input: {
    companyId: string;
    startDate: string;
    endDate: string;
    periodType?: "month" | "quarter";
    status?: "open" | "future";
  },
) {
  const start = new Date(input.startDate);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + 1;
  const quarter = Math.ceil(month / 3);
  const isQuarter = input.periodType === "quarter";

  const periodCode = isQuarter
    ? `${year}-Q${quarter}`
    : `${year}-${String(month).padStart(2, "0")}`;
  const periodName = isQuarter
    ? `Q${quarter} ${year}`
    : `${start.toLocaleString("en", { month: "long", timeZone: "UTC" })} ${year}`;

  const [row] = (await tx.execute(sql`
    INSERT INTO fiscal_periods
      (company_id, year, month, period_name, period_code,
       start_date, end_date, status)
    VALUES (${input.companyId}::uuid, ${year}, ${month}, ${periodName},
            ${periodCode}, ${input.startDate}::date, ${input.endDate}::date,
            ${input.status ?? "open"}::fiscal_period_status)
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;

  return shape(row);
}

/**
 * Twelve months, or four quarters, in one go.
 *
 * ON CONFLICT DO NOTHING so running it twice for the same year adds what is
 * missing rather than failing on the first month that already exists — the
 * Mongo version aborted halfway and left a part-built year behind.
 */
export async function createYearPeriods(
  tx: Tx,
  companyId: string,
  year: number,
  periodType: "month" | "quarter" = "month",
) {
  const created: FiscalPeriodRow[] = [];
  const spans =
    periodType === "quarter"
      ? [0, 3, 6, 9].map((m) => ({ start: m, end: m + 2 }))
      : Array.from({ length: 12 }, (_, m) => ({ start: m, end: m }));

  for (const s of spans) {
    const startDate = new Date(Date.UTC(year, s.start, 1));
    const endDate = new Date(Date.UTC(year, s.end + 1, 0));
    const month = s.start + 1;
    const quarter = Math.ceil(month / 3);
    const code =
      periodType === "quarter"
        ? `${year}-Q${quarter}`
        : `${year}-${String(month).padStart(2, "0")}`;
    const name =
      periodType === "quarter"
        ? `Q${quarter} ${year}`
        : `${startDate.toLocaleString("en", { month: "long", timeZone: "UTC" })} ${year}`;

    const rows = (await tx.execute(sql`
      INSERT INTO fiscal_periods
        (company_id, year, month, period_name, period_code,
         start_date, end_date, status)
      VALUES (${companyId}::uuid, ${year}, ${month}, ${name}, ${code},
              ${startDate.toISOString().slice(0, 10)}::date,
              ${endDate.toISOString().slice(0, 10)}::date,
              -- A month that has not begun is FUTURE; it opens by itself
              -- the day it starts (openArrivedPeriods, nightly).
              (CASE WHEN ${startDate.toISOString().slice(0, 10)}::date > CURRENT_DATE
                    THEN 'future' ELSE 'open' END)::fiscal_period_status)
      ON CONFLICT DO NOTHING
      RETURNING *
    `)) as unknown as Array<Record<string, unknown>>;

    if (rows.length) created.push(shape(rows[0]));
  }

  return created;
}

/** Renames or re-dates a period. A closed one is not editable. */
export async function updatePeriod(
  tx: Tx,
  periodId: string,
  input: { periodName?: string | null; startDate?: string | null; endDate?: string | null },
) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status !== "open" && period.status !== "future") {
    throw new Error(
      `This period is ${period.status}. Reopen it before editing.`,
    );
  }

  const [row] = (await tx.execute(sql`
    UPDATE fiscal_periods
       SET period_name = COALESCE(${input.periodName ?? null}, period_name),
           start_date  = COALESCE(${input.startDate ?? null}::date, start_date),
           end_date    = COALESCE(${input.endDate ?? null}::date, end_date),
           updated_at  = now()
     WHERE id = ${periodId}::uuid
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;

  return shape(row);
}

/**
 * Opens a period that has not been opened yet.
 *
 * THE ONLY TRANSITION THE CALENDAR IS ALLOWED TO MAKE, and the only one a
 * person can make without a reason attached. `future` -> `open` adds nothing
 * to the books; it is an admission that a month has started. Every other move
 * — close, reopen, lock — changes what the ledger will accept, which is why
 * each of those carries an actor and, for two of them, a reason.
 *
 * Refuses anything that is not `future`, so this can never be the back door
 * that reopens a closed or locked period. `reopenPeriod` is that door and it
 * is gated more narrowly on purpose.
 */
export async function openPeriod(
  tx: Tx,
  periodId: string,
  actor: { id?: string | null } = {},
) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status === "open") {
    throw new Error("This period is already open.");
  }
  if (period.status !== "future") {
    throw new Error(
      `This period is ${period.status}. Only a period that has not been opened yet can be opened.`,
    );
  }

  const [row] = (await tx.execute(sql`
    UPDATE fiscal_periods
       SET status = 'open', updated_at = now()
     WHERE id = ${periodId}::uuid
       AND status = 'future'
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;

  void actor;
  return shape(row);
}

/**
 * Opens every period whose start date has arrived.
 *
 * The standing half of 0106 — the migration ran this predicate once as a
 * back-fill, and /api/cron/open-fiscal-periods runs it nightly. `future` means
 * "has not begun"; once the calendar reaches a period there is nothing future
 * about it, and leaving it there is what made every month but the first
 * unclosable.
 *
 * ── TAKES AN EXECUTOR, NOT A `Tx`, AND THAT IS THE POINT ───────────────────
 *
 * The cron has no session and must sweep every tenant, so it passes
 * `privilegedDb()`; a tenant-scoped caller passes its `tx` and sweeps its own
 * company under RLS. Both reach the SAME STATEMENT. Written the other way —
 * a tenant version here and a cross-tenant copy in the route — the predicate
 * would exist twice, and the next person to change one would not know about
 * the other. There are already two copies of it (this and migration 0106) and
 * that is one more than is comfortable.
 *
 * Idempotent by construction: a second run matches nothing, because the first
 * moved those rows out of `future`. Periods somebody opened early are already
 * `open` and are not matched; closed and locked ones are not matched either,
 * which is what stops this quietly undoing a month-end.
 */
export async function openArrivedPeriods(db: Pick<Tx, "execute">) {
  const rows = (await db.execute(sql`
    UPDATE fiscal_periods
       SET status = 'open', updated_at = now()
     WHERE status = 'future'
       AND start_date <= CURRENT_DATE
    RETURNING id, company_id, period_code
  `)) as unknown as Array<{
    id: string;
    company_id: string;
    period_code: string;
  }>;

  const byCompany: Record<string, string[]> = {};
  for (const r of rows) {
    (byCompany[String(r.company_id)] ||= []).push(String(r.period_code));
  }

  return {
    opened: rows.length,
    companies: Object.keys(byCompany).length,
    periodCodes: rows.map((r) => String(r.period_code)),
    byCompany,
  };
}

/**
 * Closes a period, and posts the result of the year to retained earnings.
 *
 * TWO THINGS HAVE TO BE TRUE and only one of them is expressible in SQL. The
 * database already refuses to POST into a closed period; what it cannot know
 * is that a period with drafts still in it is not finished. An unposted entry
 * after the close would have nowhere to go.
 *
 * The closing entry moves revenue and expenses to retained earnings so the
 * income statement starts the next period at zero, which is what closing a
 * period means. It carries entry_type 'closing', so it can be told apart from
 * trading activity in any report.
 */
export async function closePeriod(
  tx: Tx,
  periodId: string,
  actor: { id?: string | null; name?: string | null },
) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status !== "open") {
    throw new Error(`Cannot close a period that is ${period.status}.`);
  }
  // A month is closed once it is over, and in order: never one that is still
  // running, nor one while an earlier month is still open.
  const [timing] = (await tx.execute(sql`
    SELECT (end_date >= CURRENT_DATE) AS running,
           to_char(end_date, 'DD Mon YYYY') AS ends,
           (SELECT period_name FROM fiscal_periods e
             WHERE e.company_id = p.company_id AND e.end_date < p.start_date AND e.status = 'open'
             ORDER BY e.start_date LIMIT 1) AS earlier_open
      FROM fiscal_periods p WHERE p.id = ${periodId}::uuid
  `)) as unknown as Array<{ running: boolean; ends: string; earlier_open: string | null }>;
  if (timing?.running) {
    throw new Error(`${period.periodName} has not ended yet (it ends ${timing.ends}). Close it once the month is over.`);
  }
  if (timing?.earlier_open) {
    throw new Error(`Close ${timing.earlier_open} first: periods are closed in order.`);
  }

  const summary = await getPeriodSummary(tx, periodId);
  if (summary.draftEntries > 0) {
    throw new Error(
      `Cannot close: ${summary.draftEntries} unposted journal ` +
        `${summary.draftEntries === 1 ? "entry" : "entries"} in this period. ` +
        `Post or delete them first.`,
    );
  }

  // Only when there is something to close. A period with no trading needs no
  // entry, and posting a zero one would be noise in the ledger.
  let closingEntryId: string | null = null;
  if (summary.revenue !== 0 || summary.expenses !== 0) {
    const [retained] = (await tx.execute(sql`
      SELECT id FROM accounts WHERE system_account = 'retained_earnings'
    `)) as unknown as Array<{ id: string }>;
    if (!retained) {
      throw new Error(
        "The chart of accounts has no Retained Earnings account, so this " +
          "period cannot be closed.",
      );
    }

    const balances = (await tx.execute(sql`
      SELECT a.id,
             a.account_type,
             SUM(l.credit - l.debit)::numeric(19,4) AS net
        FROM journal_entries e
        JOIN journal_lines l ON l.entry_id = e.id
        JOIN accounts a ON a.id = l.account_id
       WHERE e.status = 'posted'
         AND a.account_type IN ('revenue', 'expense')
         AND e.entry_date BETWEEN ${period.startDate}::date AND ${period.endDate}::date
       GROUP BY a.id, a.account_type
      HAVING SUM(l.credit - l.debit) <> 0
    `)) as unknown as Array<Record<string, unknown>>;

    if (balances.length) {
      // Each account is taken back to zero: whatever its net is, post the
      // opposite. Retained earnings absorbs the difference, which is the
      // period's profit or loss.
      const lines = balances.map((b) => {
        const net = Number(b.net);
        return net > 0
          ? { accountId: String(b.id), debit: net.toFixed(4), description: "Period close" }
          : { accountId: String(b.id), credit: Math.abs(net).toFixed(4), description: "Period close" };
      });

      const result = summary.revenue - summary.expenses;
      lines.push(
        result >= 0
          ? {
              accountId: retained.id,
              credit: result.toFixed(4),
              description: `Result for ${period.periodName}`,
            }
          : {
              accountId: retained.id,
              debit: Math.abs(result).toFixed(4),
              description: `Result for ${period.periodName}`,
            },
      );

      const entry = await createJournalEntry(tx, {
        companyId: (await companyOf(tx, periodId)) as string,
        entryDate: period.endDate,
        entryType: "closing",
        description: `Closing entry — ${period.periodName}`,
        reference: period.periodCode,
        lines,
        createdById: actor.id ?? null,
        postImmediately: true,
      });
      closingEntryId = entry?.id ?? null;
    }
  }

  const [row] = (await tx.execute(sql`
    UPDATE fiscal_periods
       SET status = 'closed', closed_at = now(),
           closed_by_id = ${actor.id ?? null}, updated_at = now()
     WHERE id = ${periodId}::uuid
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;

  return { period: shape(row), closingEntryId };
}

async function companyOf(tx: Tx, periodId: string) {
  const [row] = (await tx.execute(sql`
    SELECT company_id FROM fiscal_periods WHERE id = ${periodId}::uuid
  `)) as unknown as Array<{ company_id: string }>;
  return row?.company_id;
}

/**
 * Reopens a closed period.
 *
 * The closing entry is NOT deleted — it is history, and a period may be closed
 * and reopened more than once. Closing again posts another, which is why the
 * balances query above measures the period rather than assuming it starts
 * empty. A locked period cannot be reopened; that is what locking is for.
 */
export async function reopenPeriod(
  tx: Tx,
  periodId: string,
  actor: { id?: string | null },
) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status === "locked") {
    throw new Error("This period is locked and cannot be reopened.");
  }
  if (period.status !== "closed") {
    throw new Error(`Only a closed period can be reopened; this one is ${period.status}.`);
  }

  const [row] = (await tx.execute(sql`
    UPDATE fiscal_periods
       SET status = 'open', closed_at = NULL, closed_by_id = NULL,
           updated_at = now()
     WHERE id = ${periodId}::uuid
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;
  void actor;
  return shape(row);
}

/** Locks a closed period permanently. There is no unlock. */
export async function lockPeriod(
  tx: Tx,
  periodId: string,
  actor: { id?: string | null },
) {
  const period = await getPeriod(tx, periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status !== "closed") {
    throw new Error("Close the period before locking it.");
  }

  const [row] = (await tx.execute(sql`
    UPDATE fiscal_periods
       SET status = 'locked', locked_at = now(),
           locked_by_id = ${actor.id ?? null}, updated_at = now()
     WHERE id = ${periodId}::uuid
    RETURNING *
  `)) as unknown as Array<Record<string, unknown>>;
  return shape(row);
}


// ── Rolling monthly periods (fiscal periods are kept up to date) ─────────────

/**
 * Make sure every company has this month and the next as periods, so posting
 * never finds a missing month. Idempotent. Runs nightly with the opening sweep
 * (/api/cron/open-fiscal-periods) and when the periods page loads.
 *
 * Takes an executor so the cron can run it on the privileged connection for
 * every company, and a tenant transaction can run it for its own.
 */
export async function ensureRollingMonths(db: Pick<Tx, "execute">, companyId: string | null = null) {
  const rows = (await db.execute(sql`
    WITH months AS (
      SELECT date_trunc('month', CURRENT_DATE)::date + make_interval(months => n) AS start_date
        FROM generate_series(0, 1) AS n
    )
    INSERT INTO fiscal_periods (company_id, year, month, period_name, period_code, start_date, end_date, status)
    SELECT c.id,
           extract(year FROM m.start_date)::int,
           extract(month FROM m.start_date)::int,
           trim(to_char(m.start_date, 'FMMonth')) || ' ' || to_char(m.start_date, 'YYYY'),
           to_char(m.start_date, 'YYYY-MM'),
           m.start_date::date,
           (m.start_date + interval '1 month - 1 day')::date,
           (CASE WHEN m.start_date::date > CURRENT_DATE THEN 'future' ELSE 'open' END)::fiscal_period_status
      FROM companies c CROSS JOIN months m
     WHERE (${companyId}::uuid IS NULL OR c.id = ${companyId}::uuid)
       -- Only companies that keep monthly periods (quarterly ones are left alone).
       AND NOT EXISTS (SELECT 1 FROM fiscal_periods q WHERE q.company_id = c.id AND q.period_code LIKE '%-Q%')
    ON CONFLICT DO NOTHING
    RETURNING id
  `)) as unknown as Array<{ id: string }>;
  return { created: rows.length };
}

// ── Exchange rates for a period ──────────────────────────────────────────────

export interface PeriodRate {
  currency: string;
  rate: number;
  source: string;
  setByName: string;
  updatedAt: string;
}

/** The rates set for a period: units of the company's base currency per 1 unit. */
export async function listPeriodRates(tx: Tx, periodId: string): Promise<PeriodRate[]> {
  const rows = (await tx.execute(sql`
    SELECT currency, rate::float8 AS rate, source, set_by_name AS "setByName", updated_at AS "updatedAt"
      FROM fiscal_period_exchange_rates WHERE period_id = ${periodId}::uuid ORDER BY currency
  `)) as unknown as Array<Omit<PeriodRate, "updatedAt"> & { updatedAt: unknown }>;
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt) }));
}

export async function setPeriodRate(
  tx: Tx,
  input: { companyId: string; periodId: string; currency: string; rate: number; source?: string; byName: string },
) {
  const period = await getPeriod(tx, input.periodId);
  if (!period) throw new Error("Fiscal period not found");
  if (period.status === "locked") throw new Error(`${period.periodName} is locked; its rates cannot change.`);
  await tx.execute(sql`
    INSERT INTO fiscal_period_exchange_rates (company_id, period_id, currency, rate, source, set_by_name)
    VALUES (${input.companyId}::uuid, ${input.periodId}::uuid, ${input.currency}, ${input.rate}, ${input.source ?? "manual"}, ${input.byName})
    ON CONFLICT (period_id, currency) DO UPDATE
      SET rate = EXCLUDED.rate, source = EXCLUDED.source, set_by_name = EXCLUDED.set_by_name, updated_at = now()
  `);
}

export async function removePeriodRate(tx: Tx, periodId: string, currency: string) {
  const period = await getPeriod(tx, periodId);
  if (period?.status === "locked") throw new Error(`${period.periodName} is locked; its rates cannot change.`);
  await tx.execute(sql`DELETE FROM fiscal_period_exchange_rates WHERE period_id = ${periodId}::uuid AND currency = ${currency}`);
}

/** Start a period with the previous period's rates, where it has none yet. */
export async function copyPreviousRates(tx: Tx, companyId: string, periodId: string, byName: string) {
  const rows = (await tx.execute(sql`
    INSERT INTO fiscal_period_exchange_rates (company_id, period_id, currency, rate, source, set_by_name)
    SELECT ${companyId}::uuid, ${periodId}::uuid, r.currency, r.rate, 'carried forward', ${byName}
      FROM fiscal_period_exchange_rates r
     WHERE r.period_id = (
       SELECT prev.id FROM fiscal_periods prev, fiscal_periods cur
        WHERE cur.id = ${periodId}::uuid AND prev.company_id = cur.company_id AND prev.end_date < cur.start_date
          AND EXISTS (SELECT 1 FROM fiscal_period_exchange_rates x WHERE x.period_id = prev.id)
        ORDER BY prev.start_date DESC LIMIT 1)
    ON CONFLICT (period_id, currency) DO NOTHING
    RETURNING currency
  `)) as unknown as Array<{ currency: string }>;
  return rows.length;
}

/** The rate to use on a date: the period it falls in, else the latest earlier one. */
export async function rateOn(tx: Tx, date: string, currency: string): Promise<number | null> {
  const [r] = (await tx.execute(sql`
    SELECT x.rate::float8 AS rate
      FROM fiscal_period_exchange_rates x JOIN fiscal_periods p ON p.id = x.period_id
     WHERE x.currency = ${currency} AND p.start_date <= ${date}::date
     ORDER BY p.start_date DESC LIMIT 1
  `)) as unknown as Array<{ rate: number }>;
  return r ? r.rate : null;
}
