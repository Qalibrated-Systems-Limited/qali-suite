"use server";

import { revalidatePath } from "next/cache";
import { userMessage } from "../errors";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { withAuthorizedTenant } from "../tenant";
import { FINANCE_WRITE_ROLES } from "@/lib/utils/role-gates";
import * as accountsRepo from "../repositories/accounts";
import { codeProblem, translateCode, suggestCodes, rangeFor, nextCodeInRange, SERIES_NAMES } from "@/lib/coa-series";

/**
 * The chart of accounts on Postgres.
 *
 * Reads are scoped by the tenant policy; writes are gated on
 * FINANCE_WRITE_ROLES, which is who may shape the ledger. The rules about what
 * an account may become live in the repository, next to the data they protect.
 */

export type ActionResult =
  | { success: true; accountId?: string; message?: string }
  | { success: false; error: string; fieldErrors?: Record<string, string[]> };

const ACCOUNT_TYPES = ["asset", "liability", "equity", "revenue", "expense"] as const;

const accountSchema = z.object({
  accountCode: z.string().min(1, "Account code is required"),
  accountName: z.string().min(2, "Account name is required"),
  accountType: z.enum(ACCOUNT_TYPES),
  subType: z.string().optional().nullable(),
  parentId: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  canPost: z.coerce.boolean().optional(),
});

function fail(err: unknown): ActionResult {
  const message = err instanceof Error ? err.message : String(err);
  if (
    message.includes("not found") ||
    message.includes("must be") ||
    message.includes("must match") ||
    message.includes("posted line") ||
    message.includes("permission") ||
    message.includes("already")
  ) {
    return { success: false, error: message };
  }
  console.error("[account-action]", err);
  return { success: false, error: "Something went wrong. Please try again." };
}

function parse(formData: FormData) {
  return accountSchema.safeParse({
    accountCode: formData.get("accountCode"),
    accountName: formData.get("accountName"),
    accountType: formData.get("accountType"),
    subType: formData.get("subType") || null,
    // accountForm posts `parentAccount`, NOT `parentId` — and deliberately:
    // its own comment records that the name was changed to match the Mongoose
    // schema path, because `parentId` "the model has no path for, so Mongoose
    // dropped it on save and the parent never persisted". The Postgres action
    // then read `parentId` again, so the parent stopped persisting again.
    // Both names are accepted so neither side can break the other.
    parentId:
      formData.get("parentAccount") || formData.get("parentId") || null,
    description: formData.get("description") || null,
    canPost: formData.get("canPost") ?? undefined,
  });
}

export async function createAccountPg(
  _prevState: unknown,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parse(formData);
  if (!parsed.success) {
    return {
      success: false,
      error: "Validation failed",
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    };
  }

  try {
    return await withAuthorizedTenant(
      [...FINANCE_WRITE_ROLES],
      async (tx, { companyId }) => {
        const series = await accountsRepo.getCodeSeries(tx, companyId);
        const off = codeProblem(series, parsed.data.accountCode, parsed.data.accountType, parsed.data.subType);
        if (off) return { success: false as const, error: off, fieldErrors: { accountCode: [off] } };
        const created = await accountsRepo.createAccount(tx, {
          companyId,
          ...parsed.data,
          parentId: parsed.data.parentId || null,
        });
        revalidatePath("/dashboard/accounts");
        return {
          success: true as const,
          accountId: created.id,
          message: `${created.accountCode} ${created.accountName} created`,
        };
      },
    );
  } catch (err) {
    return fail(err);
  }
}

/**
 * The expense-account combobox's inline "create".
 *
 * POSTGRES since 0060. It called `quickCreateExpenseAccount` in
 * app/mongodb/actions/account-actions.js, which writes to the MONGO Account
 * collection — and the chart of accounts has been Postgres since 0001. So
 * creating an account from the expense form, a project budget, a claim
 * settlement or a checkout dialog put it in a store no picker reads: the user
 * created an account, the combobox did not list it, and nothing said why.
 *
 * The code range rules come from lib/coa-codes.js, which is shared, so the
 * numbering is unchanged: cost-of-sales subtypes book to 5xxx and every other
 * expense to 6xxx, and a blank code takes the next free one in range.
 *
 * The RETURN SHAPE is the combobox's — `{ success, account: { _id,
 * accountCode, accountName } }` — so the component does not change.
 */
export async function quickCreateExpenseAccountPg(formData: FormData) {
  const accountCode = String(formData.get("accountCode") ?? "").trim();
  const accountName = String(formData.get("accountName") ?? "").trim();
  const subType = String(formData.get("subType") ?? "operating_expense");
  const values = { accountCode, accountName, subType };

  if (accountCode && !/^[0-9]+$/.test(accountCode)) {
    return { success: false as const, error: "Account code must be numeric", values };
  }
  if (!accountName) {
    return { success: false as const, error: "Account name is required", values };
  }

  try {
    return await withAuthorizedTenant(
      [...FINANCE_WRITE_ROLES],
      async (tx, { companyId }) => {
        const series = await accountsRepo.getCodeSeries(tx, companyId);
        const range = rangeFor(series, "expense", subType) as [number, number];
        let finalCode = accountCode;
        if (!finalCode) {
          const existing = await accountsRepo.listAccounts(tx, {
            activeOnly: false,
          });
          finalCode = nextCodeInRange(
            existing.map((a) => a.accountCode),
            range,
          );
          if (!finalCode) {
            return {
              success: false as const,
              error: "No free codes left in this range — enter one manually.",
              values,
            };
          }
        } else {
          const off = codeProblem(series, finalCode, "expense", subType);
          if (off) return { success: false as const, error: off, values };
        }

        // Uniqueness is a unique index, not a SELECT-then-INSERT: two people
        // adding "Site Fuel" at once both passed the Mongo check.
        const created = await accountsRepo.createAccount(tx, {
          companyId,
          accountCode: finalCode,
          accountName,
          accountType: "expense",
          subType,
          // canPost and isActive both default to true on the column, which is
          // what the Mongo path set them to by hand.
        });

        revalidatePath("/dashboard/accounts");
        return {
          success: true as const,
          account: {
            _id: created.id,
            id: created.id,
            accountCode: created.accountCode,
            accountName: created.accountName,
          },
        };
      },
    );
  } catch (err) {
    return { success: false as const, error: userMessage(err), values };
  }
}

export async function updateAccountPg(
  accountId: string,
  _prevState: unknown,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = parse(formData);
  if (!parsed.success) {
    return {
      success: false,
      error: "Validation failed",
      fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
    };
  }

  try {
    return await withAuthorizedTenant([...FINANCE_WRITE_ROLES], async (tx, { companyId }) => {
      const current = await accountsRepo.getAccount(tx, accountId);
      const codeOrTypeChanged =
        current &&
        (String(current.accountCode) !== parsed.data.accountCode.toUpperCase() ||
          String(current.accountType) !== parsed.data.accountType);
      if (codeOrTypeChanged) {
        const series = await accountsRepo.getCodeSeries(tx, companyId);
        const off = codeProblem(series, parsed.data.accountCode, parsed.data.accountType, parsed.data.subType);
        if (off) return { success: false as const, error: off, fieldErrors: { accountCode: [off] } };
      }
      await accountsRepo.updateAccount(tx, accountId, {
        accountName: parsed.data.accountName,
        subType: parsed.data.subType,
        description: parsed.data.description,
        accountType: parsed.data.accountType,
        accountCode: parsed.data.accountCode,
      });
      revalidatePath("/dashboard/accounts");
      revalidatePath(`/dashboard/accounts/${accountId}`);
      return { success: true as const, accountId, message: "Account updated" };
    });
  } catch (err) {
    return fail(err);
  }
}

export async function deactivateAccountPg(accountId: string): Promise<ActionResult> {
  try {
    return await withAuthorizedTenant([...FINANCE_WRITE_ROLES], async (tx) => {
      await accountsRepo.deactivateAccount(tx, accountId);
      revalidatePath("/dashboard/accounts");
      return { success: true as const, accountId, message: "Account deactivated" };
    });
  } catch (err) {
    return fail(err);
  }
}

export async function activateAccountPg(accountId: string): Promise<ActionResult> {
  try {
    return await withAuthorizedTenant([...FINANCE_WRITE_ROLES], async (tx) => {
      await accountsRepo.activateAccount(tx, accountId);
      revalidatePath("/dashboard/accounts");
      return { success: true as const, accountId, message: "Account activated" };
    });
  } catch (err) {
    return fail(err);
  }
}

/**
 * What the old "recalculate balance" button did.
 *
 * There is nothing to recalculate: the balance is a view over the journal
 * lines (§4.4), so it is already whatever the entries say. This returns the
 * current figure so the button can report it rather than pretending to repair
 * something.
 */
export async function refreshAccountBalancePg(
  accountId: string,
): Promise<ActionResult> {
  try {
    return await withAuthorizedTenant([], async (tx) => {
      const account = await accountsRepo.getAccount(tx, accountId);
      if (!account) return { success: false as const, error: "Account not found" };
      revalidatePath("/dashboard/accounts");
      return {
        success: true as const,
        accountId,
        message: `Balance is ${account.cachedBalance.toFixed(2)} — derived from the ledger, always current`,
      };
    });
  } catch (err) {
    return fail(err);
  }
}

// ── Reads ────────────────────────────────────────────────────────────────────

export async function getAccountStatsPg() {
  return withAuthorizedTenant([], (tx) => accountsRepo.getAccountStats(tx));
}

export async function getAccountByIdPg(accountId: string) {
  return withAuthorizedTenant([], (tx) => accountsRepo.getAccount(tx, accountId));
}

export async function getAccountLedgerPg(
  accountId: string,
  opts: { limit?: number; startDate?: string; endDate?: string } = {},
) {
  return withAuthorizedTenant([], async (tx) => {
    const account = await accountsRepo.getAccount(tx, accountId);
    if (!account) return null;
    const entries = await accountsRepo.getAccountLedger(tx, accountId, opts);
    return { account, entries };
  });
}

export async function getAccountHierarchyPg() {
  return withAuthorizedTenant([], (tx) => accountsRepo.getAccountHierarchy(tx));
}

/**
 * What the create form needs before it can be filled in: the accounts that may
 * be a parent, and the next free code in each range.
 *
 * BOTH WERE READ FROM MONGO, on a collection nothing has written since 0035,
 * and the failure was silent in two different ways. `headerAccounts` came back
 * empty, and `accountForm.jsx:307` renders the parent picker only
 * `{headerAccounts.length > 0 && ...}` — so the field was not disabled or
 * blank, it did not EXIST, and no account created through this page could be
 * given a parent. `nextCodes` came back `{}`, so the code auto-fill silently
 * did nothing and every code was typed by hand.
 *
 * `subType: "header"` was the Mongo filter. The Postgres schema says the same
 * thing structurally — `can_post = false` is what makes an account a header
 * (accounts.ts:55) — so this asks the column that the ledger itself obeys
 * rather than a string beside it.
 */
export async function getAccountFormOptionsPg() {
  return withAuthorizedTenant([], async (tx, { companyId }) => {
    const rows = await accountsRepo.listAccounts(tx, { activeOnly: true });
    const series = await accountsRepo.getCodeSeries(tx, companyId);

    return {
      headerAccounts: rows
        .filter((a) => !a.canPost)
        .map((a) => ({
          _id: a.id,
          accountCode: a.accountCode,
          accountName: a.accountName,
          accountType: a.accountType,
        })),
      // Every code, not just the headers' — a range's next free code has to
      // step over the postable accounts in it too.
      nextCodes: suggestCodes(rows.map((a) => a.accountCode), series),
      series,
    };
  });
}

// ── Settings: keeping an existing chart up to date ──────────────────────────

/**
 * Which of the two overpayment accounts this company has.
 *
 * A read, and it has to be one. `AccountSetupCard` called
 * `ensureAdvanceAccountsExist()` from a mount effect to find out — an action
 * that creates the accounts as a side effect — so loading the settings page
 * wrote to the chart of accounts every time, and the "Checking account setup…"
 * label described a write.
 */
export async function getAdvanceAccountStatusPg() {
  try {
    return await withAuthorizedTenant([], (tx) =>
      accountsRepo.getAdvanceAccountStatus(tx),
    );
  } catch {
    return { complete: false, accounts: [] };
  }
}

/**
 * Create any standard account this company is missing, wire the hierarchy and
 * backfill the system handles.
 *
 * THE MONGO ORIGINAL WROTE TO A STORE NOTHING READS. `syncChartOfAccounts`
 * created MONGO `Account` documents while every account screen has read
 * Postgres since §9C: the button reported "Sync complete — created 12
 * accounts" and the chart of accounts page showed exactly what it had before.
 */
export async function syncChartOfAccountsPg(): Promise<
  ActionResult & { created?: number; tagged?: number; accounts?: unknown[] }
> {
  try {
    const { getStandardChartOfAccounts } = await import("@/lib/chart-of-accounts");
    const definitions = getStandardChartOfAccounts();

    const result = await withAuthorizedTenant(
      [...FINANCE_WRITE_ROLES],
      async (tx, { user, companyId }) =>
        accountsRepo.syncStandardChart(
          tx,
          companyId,
          inSeries(definitions, await accountsRepo.getCodeSeries(tx, companyId)),
          { id: user.id },
        ),
    );

    revalidatePath("/dashboard/accounts");
    revalidatePath("/dashboard/accounts/settings");

    const parts: string[] = [];
    if (result.created.length)
      parts.push(
        `created ${result.created.length} account${result.created.length === 1 ? "" : "s"}`,
      );
    if (result.tagged)
      parts.push(`tagged ${result.tagged} system account${result.tagged === 1 ? "" : "s"}`);
    if (result.rewired)
      parts.push(`repaired ${result.rewired} parent link${result.rewired === 1 ? "" : "s"}`);

    return {
      success: true,
      created: result.created.length,
      tagged: result.tagged,
      accounts: result.created,
      message: parts.length
        ? `Sync complete — ${parts.join(", ")}`
        : "All accounts are up to date",
    };
  } catch (error) {
    return { success: false, error: userMessage(error, "Failed to sync the chart of accounts") };
  }
}

/**
 * The two overpayment accounts, on their own.
 *
 * A strict subset of the sync above — both 1170 and 2190 are in the standard
 * chart, so syncing creates them along with everything else. It stays a
 * separate action because the settings card is a separate, narrower promise,
 * and running the whole sync from it would create accounts the person pressing
 * "Setup Now" did not ask for.
 */
export async function ensureAdvanceAccountsExistPg(): Promise<
  ActionResult & { results?: unknown[] }
> {
  try {
    const { getStandardChartOfAccounts } = await import("@/lib/chart-of-accounts");
    const wanted = new Set(["supplier_advance", "customer_advance"]);
    const definitions = getStandardChartOfAccounts();

    // The two accounts, plus the parents they hang from — without those the
    // pair would be created as roots and the chart would gain two orphans.
    const targets = definitions.filter((a) => wanted.has(a.systemAccount ?? ""));
    const parentCodes = new Set(targets.map((a) => a.parentCode).filter(Boolean));
    const subset = definitions.filter(
      (a) => wanted.has(a.systemAccount ?? "") || parentCodes.has(a.accountCode),
    );

    const result = await withAuthorizedTenant(
      [...FINANCE_WRITE_ROLES],
      async (tx, { user, companyId }) =>
        accountsRepo.syncStandardChart(
          tx,
          companyId,
          inSeries(subset, await accountsRepo.getCodeSeries(tx, companyId)),
          { id: user.id },
        ),
    );

    revalidatePath("/dashboard/accounts");
    revalidatePath("/dashboard/banking");
    revalidatePath("/dashboard/accounts/settings");

    return {
      success: true,
      message: result.created.length
        ? `Created ${result.created.map((c) => c.accountName).join(" and ")}`
        : "Both advance accounts were already in place",
      results: result.created,
    };
  } catch (error) {
    return {
      success: false,
      error: userMessage(error, "Failed to set up the advance accounts"),
    };
  }
}

/**
 * Accounts grouped by type, for `/api/accounts/by-type`.
 *
 * POSTGRES since 0102. The route read the MONGO `Account` collection, which
 * nothing has written to since the chart of accounts moved — so a picker built
 * from it offered accounts that no longer exist and omitted every account
 * created since. The type values are identical in both stores (`lib/utils.js`
 * `accountTypes` and the `account_type` enum are the same five strings), so
 * the response shape is unchanged.
 *
 * An unknown type is DROPPED rather than passed to the query. It reaches the
 * enum as a cast otherwise, and `'assets'::account_type` is a 22P02 — a
 * caller's typo returned as our 500.
 */
type AccountType = (typeof ACCOUNT_TYPES)[number];

export async function getAccountsByTypePg(types: string[]) {
  // ACCOUNT_TYPES is already declared at the top of this file for the create
  // schema; the predicate narrows to it so `listAccounts` gets the enum member
  // it expects rather than a bare string cast.
  const wanted = types
    .map((t) => t.trim())
    .filter((t): t is AccountType =>
      (ACCOUNT_TYPES as readonly string[]).includes(t),
    );

  return withAuthorizedTenant([], async (tx) => {
    const grouped: Record<
      string,
      Array<{
        _id: string;
        accountCode: string;
        accountName: string;
        accountType: string;
      }>
    > = {};

    for (const accountType of wanted) {
      const rows = await accountsRepo.listAccounts(tx, {
        activeOnly: true,
        accountType,
      });
      grouped[accountType] = rows.map((a) => ({
        // `_id`, because the pickers reading this route were written against
        // the Mongo shape and this port does not get to change them too.
        _id: String(a.id),
        accountCode: a.accountCode,
        accountName: a.accountName,
        accountType: a.accountType,
      }));
    }

    return grouped;
  });
}

// ── Code series, renumbering, export and import ─────────────────────────────

type ChartDefinition = {
  accountCode: string;
  accountName: string;
  accountType: string;
  subType?: string | null;
  parentCode?: string | null;
  canPost?: boolean;
  systemAccount?: string | null;
  description?: string | null;
};

/** The standard chart's codes moved into a company's series. */
function inSeries<T extends ChartDefinition>(definitions: T[], series: string): T[] {
  if (series === "standard") return definitions;
  const byCode = new Map(definitions.map((d) => [d.accountCode, d]));
  const move = (d: ChartDefinition) =>
    translateCode(d.accountCode, d.accountType, d.subType ?? null, "standard", series) ?? d.accountCode;
  return definitions.map((d) => {
    const parent = d.parentCode ? byCode.get(d.parentCode) : null;
    return { ...d, accountCode: move(d), parentCode: parent ? move(parent) : d.parentCode };
  });
}

export async function getCodeSeriesPg() {
  return withAuthorizedTenant([], (tx, { companyId }) => accountsRepo.getCodeSeries(tx, companyId));
}

/**
 * Moves the chart to another series. Every code keeps its last three digits
 * (1130 Inventory → 4130 in the cost code series); posted entries keep the
 * code they were posted under.
 */
export async function renumberChartPg(toSeries: string): Promise<ActionResult> {
  if (!SERIES_NAMES.includes(toSeries)) return { success: false, error: "Unknown code series" };
  try {
    const r = await withAuthorizedTenant([...FINANCE_WRITE_ROLES], (tx, { companyId }) =>
      accountsRepo.renumberChart(tx, companyId, toSeries, translateCode),
    );
    revalidatePath("/dashboard/accounts");
    revalidatePath("/dashboard/accounts/settings");
    return {
      success: true,
      message:
        r.from === r.to
          ? "The chart already uses this series"
          : `Chart renumbered — ${r.moved} account code${r.moved === 1 ? "" : "s"} changed`,
    };
  } catch (err) {
    return fail(err);
  }
}

const CSV_COLUMNS = [
  "account_code",
  "account_name",
  "account_type",
  "sub_type",
  "parent_code",
  "can_post",
  "is_active",
  "system_account",
  "description",
] as const;

function csvCell(v: unknown) {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The chart as CSV, one row per account, parents by code. */
export async function exportChartCsvPg(): Promise<{ success: true; csv: string } | { success: false; error: string }> {
  try {
    const rows = await withAuthorizedTenant([], (tx) => accountsRepo.chartRows(tx));
    const lines = [CSV_COLUMNS.join(",")];
    for (const r of rows) lines.push(CSV_COLUMNS.map((c) => csvCell(r[c])).join(","));
    return { success: true, csv: lines.join("\r\n") + "\r\n" };
  } catch (err) {
    return { success: false, error: userMessage(err) };
  }
}

/** RFC 4180-ish: quoted fields, doubled quotes, commas and newlines inside quotes. */
function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) out.push(row);
  return out;
}

/**
 * Imports a chart CSV, matched by account code. A code already in the chart
 * updates that account's name, sub type, description and parent; a new code
 * creates the account. Nothing is deleted. All rows or none: one bad row
 * (wrong block, duplicate name, unknown parent) stops the import with every
 * problem listed by line.
 */
export async function importChartCsvPg(
  csvText: string,
): Promise<{ success: true; message: string; created: number; updated: number } | { success: false; error: string; problems?: string[] }> {
  const rows = parseCsv(String(csvText ?? ""));
  if (rows.length < 2) return { success: false, error: "The file has no rows under its header." };
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (name: string) => header.indexOf(name);
  for (const need of ["account_code", "account_name", "account_type"]) {
    if (col(need) < 0) return { success: false, error: `The header needs a ${need} column.` };
  }
  const get = (r: string[], name: string) => (col(name) >= 0 ? (r[col(name)] ?? "").trim() : "");
  const records = rows.slice(1).map((r, i) => ({
    line: i + 2,
    code: get(r, "account_code").toUpperCase(),
    name: get(r, "account_name"),
    type: get(r, "account_type").toLowerCase(),
    subType: get(r, "sub_type") || null,
    parentCode: get(r, "parent_code").toUpperCase() || null,
    description: get(r, "description") || null,
  }));

  const problems: string[] = [];
  const seenCodes = new Map<string, number>();
  const seenNames = new Map<string, number>();
  for (const r of records) {
    if (!r.code) problems.push(`Line ${r.line}: no account code.`);
    if (!r.name) problems.push(`Line ${r.line}: no account name.`);
    if (!["asset", "liability", "equity", "revenue", "expense"].includes(r.type))
      problems.push(`Line ${r.line}: account type "${r.type}" is not asset, liability, equity, revenue or expense.`);
    const prevCode = seenCodes.get(r.code);
    if (r.code && prevCode) problems.push(`Line ${r.line}: code ${r.code} is also on line ${prevCode}.`);
    seenCodes.set(r.code, r.line);
    const key = r.name.toLowerCase();
    const prevName = seenNames.get(key);
    if (r.name && prevName) problems.push(`Line ${r.line}: "${r.name}" is also on line ${prevName}.`);
    seenNames.set(key, r.line);
  }
  if (problems.length) return { success: false, error: "Nothing was imported.", problems: problems.slice(0, 30) };

  try {
    return await withAuthorizedTenant([...FINANCE_WRITE_ROLES], async (tx, { companyId, user }) => {
      const series = await accountsRepo.getCodeSeries(tx, companyId);
      const existing = await accountsRepo.listAccounts(tx, { activeOnly: false });
      const byCode = new Map(existing.map((a) => [a.accountCode, a]));
      const issues: string[] = [];
      let created = 0;
      let updated = 0;

      // Parents first: a row whose parent is created by this file needs that
      // parent in place before it.
      const pending = [...records];
      const order: typeof records = [];
      const known = new Set(existing.map((a) => a.accountCode));
      for (let pass = 0; pending.length && pass < 25; pass++) {
        for (let i = pending.length - 1; i >= 0; i--) {
          const r = pending[i];
          if (!r.parentCode || known.has(r.parentCode) || !seenCodes.has(r.parentCode)) {
            order.push(r);
            known.add(r.code);
            pending.splice(i, 1);
          }
        }
      }
      for (const r of pending) issues.push(`Line ${r.line}: parent ${r.parentCode} loops back to itself.`);
      order.sort((a, b) => (a.parentCode ? 1 : 0) - (b.parentCode ? 1 : 0));

      for (const r of order) {
        const have = byCode.get(r.code);
        const parent = r.parentCode ? byCode.get(r.parentCode) : null;
        if (r.parentCode && !parent) {
          issues.push(`Line ${r.line}: parent ${r.parentCode} is not in the chart or the file.`);
          continue;
        }
        if (have) {
          if (have.accountType !== r.type) {
            issues.push(`Line ${r.line}: ${r.code} is a ${have.accountType} account; the file says ${r.type}.`);
            continue;
          }
          const dup = await accountsRepo.duplicateProblem(
            tx,
            { accountName: have.accountName.trim().toLowerCase() === r.name.toLowerCase() ? null : r.name },
            have.id,
          );
          if (dup) { issues.push(`Line ${r.line}: ${dup}`); continue; }
          await tx.execute(sql`
            UPDATE accounts
               SET account_name = ${r.name},
                   sub_type = COALESCE(${r.subType}, sub_type),
                   description = COALESCE(${r.description}, description),
                   parent_id = COALESCE(${parent?.id ?? null}::uuid, parent_id),
                   updated_at = now()
             WHERE id = ${have.id}::uuid
          `);
          updated++;
        } else {
          const off = codeProblem(series, r.code, r.type, r.subType);
          if (off) { issues.push(`Line ${r.line}: ${r.code} — ${off}`); continue; }
          if (parent && parent.canPost) {
            // A parent is a header: nothing posts to "Current Assets" itself.
            const [{ n }] = (await tx.execute(sql`
              SELECT COUNT(*)::int AS n FROM journal_lines WHERE account_id = ${parent.id}::uuid
            `)) as unknown as Array<{ n: number }>;
            if (Number(n) > 0) {
              issues.push(`Line ${r.line}: parent ${parent.accountCode} has postings, so it cannot become a header.`);
              continue;
            }
            await tx.execute(sql`UPDATE accounts SET can_post = false, sub_type = 'header' WHERE id = ${parent.id}::uuid`);
            parent.canPost = false;
            parent.subType = "header";
          }
          if (parent && parent.accountType !== r.type) {
            issues.push(`Line ${r.line}: parent ${parent.accountCode} is a ${parent.accountType} account; this row is ${r.type}.`);
            continue;
          }
          try {
            const made = await accountsRepo.createAccount(tx, {
              companyId,
              accountCode: r.code,
              accountName: r.name,
              accountType: r.type as "asset",
              subType: r.subType,
              parentId: parent?.id ?? null,
              description: r.description,
              createdById: user.id,
            });
            byCode.set(made.accountCode, made);
            created++;
          } catch (e) {
            issues.push(`Line ${r.line}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }

      if (issues.length) {
        // Undo everything this import did: all rows or none.
        throw Object.assign(new Error("IMPORT_REFUSED"), { issues });
      }
      await accountsRepo.repairPaths(tx, companyId);
      revalidatePath("/dashboard/accounts");
      return {
        success: true as const,
        created,
        updated,
        message: `Imported — ${created} created, ${updated} updated`,
      };
    });
  } catch (err) {
    const issues = (err as { issues?: string[] })?.issues;
    if (issues) return { success: false, error: "Nothing was imported.", problems: issues.slice(0, 30) };
    return { success: false, error: userMessage(err) };
  }
}

/**
 * Each account's parent (header) account, for pickers that list parents
 * first. Keyed by the child's id; accounts at the top have no entry.
 */
export async function getAccountParentsPg(): Promise<Record<string, { id: string; code: string; name: string }>> {
  try {
    const rows = (await withAuthorizedTenant([], (tx) =>
      tx.execute(sql`
        SELECT a.id::text AS id, p.id::text AS pid, p.account_code AS code, p.account_name AS name
          FROM accounts a JOIN accounts p ON p.id = a.parent_id
      `),
    )) as unknown as Array<{ id: string; pid: string; code: string; name: string }>;
    return Object.fromEntries(rows.map((r) => [r.id, { id: r.pid, code: r.code, name: r.name }]));
  } catch {
    return {};
  }
}
