/**
 * Fiscal periods on Postgres.
 *
 * Most of the Mongo service's guards are already in the database — overlapping
 * periods, duplicate codes, dates out of order, and posting into a closed
 * period, which a trigger refuses outright. What is tested here is the part
 * SQL cannot state: that a period with unposted work in it is not finished,
 * and that closing one takes the income statement back to zero.
 *
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const fiscal = await import("@/app/db/actions/fiscal-period-actions");

suite("fiscal periods", () => {
  let admin;
  let companyUuid;
  let mongoCompanyId;
  let revenueAcct;
  let expenseAcct;
  let bankAcct;
  let retainedAcct;
  let entrySeq = 0;

  const asRole = (role) =>
    getTenantContext.mockResolvedValue({
      user: { id: randomUUID(), name: `${role} User`, role },
      companyId: mongoCompanyId,
    });

  /** A posted entry inside the period. Draft, then lines, then post. */
  async function post({ date, lines, leaveDraft = false }) {
    const id = randomUUID();
    entrySeq += 1;
    await admin`
      INSERT INTO journal_entries (id, company_id, entry_number, entry_date,
                                   entry_type, description, status)
      VALUES (${id}, ${companyUuid}, ${"JE-" + entrySeq}, ${date},
              'adjustment', 'Test', 'draft')`;
    let n = 0;
    for (const l of lines) {
      n += 1;
      await admin`
        INSERT INTO journal_lines (company_id, entry_id, account_id, line_number, debit, credit)
        VALUES (${companyUuid}, ${id}, ${l.account}, ${n}, ${l.debit ?? 0}, ${l.credit ?? 0})`;
    }
    if (!leaveDraft) {
      await admin`UPDATE journal_entries SET status='posted', posted_at=now() WHERE id = ${id}`;
    }
    return id;
  }

  const makePeriod = (over = {}) =>
    fiscal.createFiscalPeriod({
      startDate: over.startDate ?? "2026-03-01",
      endDate: over.endDate ?? "2026-03-31",
      ...over,
    });

  /**
   * A period at `future`, N months either side of today.
   *
   * Written through the admin connection rather than an action, because
   * `createFiscalPeriod` has no way to ask for `future` — provisioning is the
   * only thing that creates one, and this is exactly the state those eleven
   * rows per company sit in.
   */
  const makeFuturePeriod = async ({ monthsFromNow }) => {
    const now = new Date();
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthsFromNow, 1),
    );
    const end = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthsFromNow + 1, 0),
    );
    const iso = (d) => d.toISOString().slice(0, 10);
    const year = start.getUTCFullYear();
    const month = start.getUTCMonth() + 1;
    const code = `${year}-${String(month).padStart(2, "0")}`;

    const [row] = await admin`
      INSERT INTO fiscal_periods
        (company_id, period_code, period_name, year, month,
         start_date, end_date, status)
      VALUES (${companyUuid}, ${code}, ${"Period " + code}, ${year}, ${month},
              ${iso(start)}, ${iso(end)}, 'future')
      RETURNING id`;
    return row.id;
  };

  const statusOf = async (periodId) => {
    const [row] =
      await admin`SELECT status FROM fiscal_periods WHERE id = ${periodId}`;
    return row?.status ?? null;
  };

  beforeAll(async () => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });

  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    companyUuid = randomUUID();
    mongoCompanyId = randomUUID().replace(/-/g, "").slice(0, 24);
    revenueAcct = randomUUID();
    expenseAcct = randomUUID();
    bankAcct = randomUUID();
    retainedAcct = randomUUID();
    entrySeq = 0;

    await admin`
      INSERT INTO companies (id, name, slug)
      VALUES (${companyUuid}, 'Pilot', ${"p-" + companyUuid.slice(0, 8)})`;
    await admin`
      INSERT INTO _migration_id_map (collection, old_object_id, new_uuid)
      VALUES ('companies', ${mongoCompanyId}, ${companyUuid})`;
    await admin.begin(async (tx) => {
      await tx`SELECT set_config('app.company_id', ${companyUuid}, true)`;
      await tx`
        INSERT INTO accounts (id, company_id, account_code, account_name, account_type, system_account) VALUES
          (${revenueAcct},  ${companyUuid}, '4000', 'Sales',             'revenue', NULL),
          (${expenseAcct},  ${companyUuid}, '5000', 'Rent',              'expense', NULL),
          (${bankAcct},     ${companyUuid}, '1000', 'Bank',              'asset',   NULL),
          (${retainedAcct}, ${companyUuid}, '3200', 'Retained Earnings', 'equity',  'retained_earnings')`;
    });

    asRole("Admin");
  });

  describe("creating", () => {
    it("derives the code and name from the dates", async () => {
      const r = await makePeriod();
      expect(r.success).toBe(true);
      expect(r.period.periodCode).toBe("2026-03");
      expect(r.period.periodName).toBe("March 2026");
      expect(r.period.status).toBe("open");
    });

    it("refuses a second period for the same month", async () => {
      await makePeriod();
      const again = await makePeriod({ startDate: "2026-03-15", endDate: "2026-03-20" });
      // The unique index on (company, year, month) does this, not the app.
      expect(again.success).toBe(false);
    });

    it("refuses an end date before the start", async () => {
      const r = await makePeriod({ startDate: "2026-03-31", endDate: "2026-03-01" });
      expect(r.success).toBe(false);
    });

    it("builds a whole year, and adds only what is missing on a second run", async () => {
      const first = await fiscal.createYearPeriods(2027);
      expect(first.created).toBe(12);

      const second = await fiscal.createYearPeriods(2027);
      // Not an error, and not twelve duplicates.
      expect(second.success).toBe(true);
      expect(second.created).toBe(0);
      expect(second.message).toMatch(/already has/i);
    });
  });

  describe("closing", () => {
    it("refuses while unposted entries remain", async () => {
      const { period } = await makePeriod();
      await post({
        date: "2026-03-10",
        leaveDraft: true,
        lines: [
          { account: bankAcct, debit: 100 },
          { account: revenueAcct, credit: 100 },
        ],
      });

      const r = await fiscal.closeFiscalPeriod(period.id);
      expect(r.success).toBe(false);
      expect(r.error).toMatch(/unposted journal entry/i);
    });

    it("takes revenue and expenses to retained earnings", async () => {
      const { period } = await makePeriod();
      await post({
        date: "2026-03-10",
        lines: [
          { account: bankAcct, debit: 1000 },
          { account: revenueAcct, credit: 1000 },
        ],
      });
      await post({
        date: "2026-03-12",
        lines: [
          { account: expenseAcct, debit: 400 },
          { account: bankAcct, credit: 400 },
        ],
      });

      const r = await fiscal.closeFiscalPeriod(period.id);
      expect(r.success).toBe(true);
      expect(r.period.status).toBe("closed");

      const lines = await admin`
        SELECT l.account_id, l.debit, l.credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.entry_type = 'closing' AND e.company_id = ${companyUuid}`;

      // Revenue is debited back to zero, expense credited back to zero, and
      // the 600 difference lands in retained earnings.
      const rev = lines.find((l) => l.account_id === revenueAcct);
      const exp = lines.find((l) => l.account_id === expenseAcct);
      const ret = lines.find((l) => l.account_id === retainedAcct);
      expect(Number(rev.debit)).toBe(1000);
      expect(Number(exp.credit)).toBe(400);
      expect(Number(ret.credit)).toBe(600);
    });

    it("posts no closing entry for a period with no trading", async () => {
      const { period } = await makePeriod();
      const r = await fiscal.closeFiscalPeriod(period.id);
      expect(r.success).toBe(true);
      expect(r.closingEntryId).toBeNull();

      const entries = await admin`
        SELECT id FROM journal_entries
         WHERE entry_type = 'closing' AND company_id = ${companyUuid}`;
      expect(entries).toHaveLength(0);
    });

    it("leaves the income statement at zero for the period", async () => {
      const { period } = await makePeriod();
      await post({
        date: "2026-03-10",
        lines: [
          { account: bankAcct, debit: 1000 },
          { account: revenueAcct, credit: 1000 },
        ],
      });
      await fiscal.closeFiscalPeriod(period.id);

      const [row] = await admin`
        SELECT COALESCE(SUM(l.credit - l.debit), 0) AS net
          FROM journal_entries e
          JOIN journal_lines l ON l.entry_id = e.id
         WHERE e.status = 'posted' AND l.account_id = ${revenueAcct}
           AND e.entry_date BETWEEN '2026-03-01' AND '2026-03-31'`;
      // That is what closing a period means.
      expect(Number(row.net)).toBe(0);
    });

    it("will not close a period twice", async () => {
      const { period } = await makePeriod();
      await fiscal.closeFiscalPeriod(period.id);
      const again = await fiscal.closeFiscalPeriod(period.id);
      expect(again.success).toBe(false);
      expect(again.error).toMatch(/closed/i);
    });
  });

  describe("the database refuses what the app should not have to check", () => {
    it("blocks a posting into a closed period", async () => {
      const { period } = await makePeriod();
      await fiscal.closeFiscalPeriod(period.id);

      // trg_resolve_fiscal_period (0001) does this, not the action layer.
      await expect(
        post({
          date: "2026-03-15",
          lines: [
            { account: bankAcct, debit: 50 },
            { account: revenueAcct, credit: 50 },
          ],
        }),
      ).rejects.toThrow();
    });
  });

  describe("reopening and locking", () => {
    it("lets Finance Manager reopen but not an Accountant", async () => {
      const { period } = await makePeriod();
      await fiscal.closeFiscalPeriod(period.id);

      asRole("Accountant");
      const refused = await fiscal.reopenFiscalPeriod(period.id, "correction");
      expect(refused.success).toBe(false);

      asRole("Finance Manager");
      const allowed = await fiscal.reopenFiscalPeriod(period.id, "correction");
      expect(allowed.success).toBe(true);
      expect(allowed.period.status).toBe("open");
    });

    it("locks only a closed period, and never unlocks", async () => {
      const { period } = await makePeriod();

      const tooEarly = await fiscal.lockFiscalPeriod(period.id);
      expect(tooEarly.success).toBe(false);

      await fiscal.closeFiscalPeriod(period.id);
      const locked = await fiscal.lockFiscalPeriod(period.id);
      expect(locked.success).toBe(true);
      expect(locked.period.status).toBe("locked");

      const reopen = await fiscal.reopenFiscalPeriod(period.id, "no");
      expect(reopen.success).toBe(false);
      expect(reopen.error).toMatch(/locked/i);
    });
  });

  describe("statistics and checklist", () => {
    it("counts an open period past its end date as overdue", async () => {
      await fiscal.createFiscalPeriod({
        startDate: "2020-01-01",
        endDate: "2020-01-31",
      });
      const { stats } = await fiscal.fetchFiscalPeriodStats();
      expect(stats.total).toBe(1);
      expect(stats.open).toBe(1);
      // Open, and its end date is long past — the month somebody forgot.
      expect(stats.overdue).toBe(1);
      // 2020 does not contain today, so there is no current period.
      expect(stats.currentPeriod).toBeNull();
    });

    it("names the period containing today, as the dashboard prints it", async () => {
      const today = new Date();
      const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
      const last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));
      await fiscal.createFiscalPeriod({
        startDate: first.toISOString().slice(0, 10),
        endDate: last.toISOString().slice(0, 10),
      });

      const { stats } = await fiscal.fetchFiscalPeriodStats();
      // `name`, not `periodName` — the dashboard renders currentPeriod.name.
      expect(stats.currentPeriod).not.toBeNull();
      expect(typeof stats.currentPeriod.name).toBe("string");
      expect(stats.currentPeriod.status).toBe("open");

      /**
       * EVERY FIELD THE CARD READS, not every field the query happens to
       * return. This test asserted `name` and `status` and passed the whole
       * time the fiscal periods page was throwing, because the page also reads
       * `startDate` and `endDate` — which were not in the object.
       * `new Date(undefined)` is an Invalid Date, date-fns throws RangeError
       * on one, and the server component took the page to the error boundary.
       *
       * So: the dates are asserted, AND asserted to be readable as dates. A
       * field that is present but unparseable fails here rather than on the
       * screen.
       */
      expect(stats.currentPeriod.startDate).toBeTruthy();
      expect(stats.currentPeriod.endDate).toBeTruthy();
      expect(
        Number.isNaN(new Date(stats.currentPeriod.startDate).getTime()),
      ).toBe(false);
      expect(
        Number.isNaN(new Date(stats.currentPeriod.endDate).getTime()),
      ).toBe(false);
      expect(stats.currentPeriod.startDate).toBe(first.toISOString().slice(0, 10));
      expect(stats.currentPeriod.endDate).toBe(last.toISOString().slice(0, 10));
    });

    /**
     * 0106 — a period opens when it begins.
     *
     * Until then nothing moved a period out of `future`: provisioning opens
     * one of twelve, and the only writers of `open` were period creation and
     * a reopen of a CLOSED period. `closePeriod` requires `open`, so a company
     * onboarded in January could not close any month but January, ever.
     */
    it("opens a future period whose start date has arrived", async () => {
      asRole("Admin");
      const started = await makeFuturePeriod({ monthsFromNow: -1 });
      const notYet = await makeFuturePeriod({ monthsFromNow: 6 });

      const result = await fiscal.openArrivedFiscalPeriods();
      expect(result.opened).toBeGreaterThanOrEqual(1);

      expect(await statusOf(started)).toBe("open");
      // A month that genuinely has not started keeps its meaning.
      expect(await statusOf(notYet)).toBe("future");
    });

    it("does not reopen a closed period, and is idempotent", async () => {
      asRole("Admin");
      const started = await makeFuturePeriod({ monthsFromNow: -2 });

      await fiscal.openArrivedFiscalPeriods();
      const closed = await fiscal.closeFiscalPeriod(started);
      expect(closed.success).toBe(true);
      expect(await statusOf(started)).toBe("closed");

      // The predicate matches `future` only, so a second sweep cannot undo a
      // month-end — which is the one way this job could do real damage.
      const again = await fiscal.openArrivedFiscalPeriods();
      expect(again.opened).toBe(0);
      expect(await statusOf(started)).toBe("closed");
    });

    it("lets a manager open next month early, but never a closed one", async () => {
      asRole("Admin");
      const ahead = await makeFuturePeriod({ monthsFromNow: 3 });

      const opened = await fiscal.openFiscalPeriod(ahead);
      expect(opened.success).toBe(true);
      expect(await statusOf(ahead)).toBe("open");

      // Already open is not an error worth hiding, and it is not a no-op
      // either — the caller asked for something that cannot happen.
      const twice = await fiscal.openFiscalPeriod(ahead);
      expect(twice.success).toBe(false);
      expect(twice.error).toMatch(/already open/i);

      // The narrow gate on reopening is the whole point: this must not be a
      // second, wider door into a closed period.
      // A month that has not ended cannot be closed at all.
      const early = await fiscal.closeFiscalPeriod(ahead);
      expect(early.success).toBe(false);
      expect(early.error).toMatch(/has not ended yet/i);
      await admin`UPDATE fiscal_periods SET status = 'closed', closed_at = now() WHERE id = ${ahead}::uuid`;
      const sneak = await fiscal.openFiscalPeriod(ahead);
      expect(sneak.success).toBe(false);
      expect(sneak.error).toMatch(/only a period that has not been opened/i);
      expect(await statusOf(ahead)).toBe("closed");
    });

    it("blocks the checklist on unposted entries", async () => {
      const { period } = await makePeriod();
      await post({
        date: "2026-03-10",
        leaveDraft: true,
        lines: [
          { account: bankAcct, debit: 10 },
          { account: revenueAcct, credit: 10 },
        ],
      });

      const { checklist } = await fiscal.fetchClosingChecklist(period.id);
      const drafts = checklist.find((c) => c.id === "drafts");
      expect(drafts.done).toBe(false);
      expect(drafts.blocking).toBe(true);
      expect(drafts.detail).toMatch(/1 draft entry/);
    });
  });

  // ── Period rules and exchange rates (each_fiscal_period_carries_its_exchange_rates)
  describe("closing in order, rolling months and exchange rates", () => {
    const ym = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

    it("creates a year with months that have not started as future", async () => {
      asRole("Admin");
      const year = new Date().getUTCFullYear() + 1;
      const r = await fiscal.createYearPeriods(year, "month");
      expect(r.success).toBe(true);
      const rows = await admin`SELECT DISTINCT status::text AS s FROM fiscal_periods WHERE company_id = ${companyUuid} AND year = ${year}`;
      expect(rows.map((x) => x.s)).toEqual(["future"]);
    });

    it("closes months in order", async () => {
      asRole("Admin");
      const feb = await makePeriod({ startDate: "2025-02-01", endDate: "2025-02-28" });
      const mar = await makePeriod({ startDate: "2025-03-01", endDate: "2025-03-31" });
      const outOfOrder = await fiscal.closeFiscalPeriod(mar.period.id ?? mar.period._id);
      expect(outOfOrder.success).toBe(false);
      expect(outOfOrder.error).toMatch(/close February 2025 first/i);
      expect((await fiscal.closeFiscalPeriod(feb.period.id ?? feb.period._id)).success).toBe(true);
      expect((await fiscal.closeFiscalPeriod(mar.period.id ?? mar.period._id)).success).toBe(true);
    });

    it("keeps this month and next present", async () => {
      asRole("Admin");
      await fiscal.fetchFiscalPeriods();
      const now = new Date();
      const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      const rows = await admin`SELECT period_code, status::text AS s FROM fiscal_periods WHERE company_id = ${companyUuid} ORDER BY start_date`;
      const byCode = Object.fromEntries(rows.map((r) => [r.period_code, r.s]));
      expect(byCode[ym(now)]).toBe("open");
      expect(byCode[ym(next)]).toBe("future");
      await fiscal.fetchFiscalPeriods(); // idempotent
      const [{ n }] = await admin`SELECT count(*)::int AS n FROM fiscal_periods WHERE company_id = ${companyUuid} AND period_code = ${ym(now)}`;
      expect(n).toBe(1);
    });

    it("sets, carries forward and protects a period's exchange rates", async () => {
      asRole("Admin");
      const jan = await makePeriod({ startDate: "2025-01-01", endDate: "2025-01-31" });
      const feb = await makePeriod({ startDate: "2025-02-01", endDate: "2025-02-28" });
      const janId = jan.period.id ?? jan.period._id;
      const febId = feb.period.id ?? feb.period._id;
      expect((await fiscal.savePeriodRate(janId, "usd", 129.5)).success).toBe(true);
      expect((await fiscal.savePeriodRate(janId, "US", 1)).success).toBe(false);
      expect((await fiscal.savePeriodRate(janId, "EUR", 0)).success).toBe(false);
      expect((await fiscal.carryForwardRates(febId)).success).toBe(true);
      const febRates = await fiscal.fetchPeriodRates(febId);
      expect(febRates.rates).toEqual([expect.objectContaining({ currency: "USD", rate: 129.5, source: "carried forward" })]);

      await admin`UPDATE fiscal_periods SET status = 'locked', closed_at = now(), locked_at = now() WHERE id = ${janId}::uuid`;
      expect((await fiscal.savePeriodRate(janId, "USD", 130)).success).toBe(false);
    });
  });
});
