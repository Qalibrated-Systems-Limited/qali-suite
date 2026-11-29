/**
 * Chart of accounts: one code and one name per account, codes in the
 * company's series, renumbering between series, and CSV export/import by code
 * (each_company_numbers_its_accounts_in_one_series).
 *
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { translateCode, codeProblem } from "@/lib/coa-series";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const acc = await import("@/app/db/actions/account-actions");

describe("code series (pure)", () => {
  it("moves a code to the same place in its new block", () => {
    expect(translateCode("1130", "asset", "inventory", "standard", "cost_code")).toBe("4130");
    expect(translateCode("1210", "asset", "fixed_asset", "standard", "cost_code")).toBe("5210");
    expect(translateCode("4100", "revenue", "sales", "standard", "cost_code")).toBe("1100");
    expect(translateCode("5100", "expense", "cogs", "standard", "cost_code")).toBe("2100");
    expect(translateCode("6300", "expense", "admin", "standard", "cost_code")).toBe("3300");
    expect(translateCode("2110", "liability", "payable", "standard", "cost_code")).toBe("6110");
    expect(translateCode("4130", "asset", "inventory", "cost_code", "standard")).toBe("1130");
    expect(translateCode("9000", "asset", null, "standard", "cost_code")).toBeNull();
  });
  it("names the block a code belongs in", () => {
    expect(codeProblem("cost_code", "3120", "expense", "admin")).toBeNull();
    expect(codeProblem("cost_code", "6120", "expense", "admin")).toMatch(/Expenses codes run from 3000 to 3999/);
    expect(codeProblem("cost_code", "4110", "asset", "inventory")).toBeNull();
    expect(codeProblem("standard", "4110", "asset", "inventory")).toMatch(/Assets codes run from 1000/);
  });
});

suite("chart of accounts rules", () => {
  let admin;
  let co;
  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    const mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Co', ${"c-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    getTenantContext.mockResolvedValue({ user: { id: randomUUID(), name: "Fin", role: "Admin" }, companyId: mongo });
  });
  const form = (o) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.append(k, v);
    return fd;
  };
  const create = (code, name, type = "expense", subType = "admin") =>
    acc.createAccountPg(null, form({ accountCode: code, accountName: name, accountType: type, subType }));

  it("refuses a code or a name already in the chart", async () => {
    expect((await create("6300", "Office costs")).success).toBe(true);
    expect((await create("6300", "Stationery")).error).toMatch(/Code 6300 is already used by "Office costs"/);
    expect((await create("6310", "  office COSTS ")).error).toMatch(/already exists as 6300/);
  });

  it("keeps new codes in the company's series", async () => {
    expect((await create("3120", "Fuel")).error).toMatch(/Expenses codes run from 6000/);
    await admin`INSERT INTO company_settings (company_id, account_code_series) VALUES (${co}, 'cost_code')`;
    expect((await create("6120", "Fuel")).error).toMatch(/Expenses codes run from 3000/);
    expect((await create("3120", "Fuel")).success).toBe(true);
    expect((await create("4110", "Stock", "asset", "inventory")).success).toBe(true);
  });

  it("renumbers the whole chart and keeps parents and postings", async () => {
    expect((await acc.syncChartOfAccountsPg()).success).toBe(true);
    const r = await acc.renumberChartPg("cost_code");
    expect(r.success, r.error).toBe(true);
    const rows = await admin`SELECT account_code, account_type::text AS t, sub_type, path::text AS path FROM accounts WHERE company_id = ${co}`;
    const inv = rows.find((x) => x.sub_type === "inventory");
    expect(inv.account_code.startsWith("4")).toBe(true);
    for (const x of rows.filter((x) => x.t === "revenue")) expect(x.account_code[0]).toBe("1");
    for (const x of rows.filter((x) => x.t === "liability")) expect(x.account_code[0]).toBe("6");
    expect(rows.every((x) => x.path && x.path.endsWith(x.account_code))).toBe(true);
    // A sync afterwards adds nothing in the old numbering.
    expect((await acc.syncChartOfAccountsPg()).created).toBe(0);
    expect(await acc.getCodeSeriesPg()).toBe("cost_code");
    // And back.
    expect((await acc.renumberChartPg("standard")).success).toBe(true);
    const [back] = await admin`SELECT account_code FROM accounts WHERE company_id = ${co} AND sub_type = 'inventory' ORDER BY account_code LIMIT 1`;
    expect(back.account_code.startsWith("1")).toBe(true);
  });

  it("syncs the standard chart around an account that already has one of its names", async () => {
    expect((await create("1300", "Inventory", "asset", "current_asset")).success).toBe(true);
    const r = await acc.syncChartOfAccountsPg();
    expect(r.success, r.error).toBe(true);
    expect(r.created).toBeGreaterThan(50);
    const [{ n }] = await admin`SELECT count(*)::int AS n FROM accounts WHERE company_id = ${co} AND lower(account_name) = 'inventory'`;
    expect(n).toBe(1);
  });

  it("exports the chart and imports it back by code", async () => {
    await create("6000", "Operating expenses", "expense", "header");
    const out = await acc.exportChartCsvPg();
    expect(out.csv.split("\r\n")[0]).toBe("account_code,account_name,account_type,sub_type,parent_code,can_post,is_active,system_account,description");
    const csv = [
      "account_code,account_name,account_type,sub_type,parent_code,description",
      '6000,"Operating expenses, all",expense,header,,',
      "6100,Fuel,expense,transport,6000,Vehicles",
      "6110,Tyres,expense,transport,6100,",
    ].join("\n");
    const r = await acc.importChartCsvPg(csv);
    expect(r, JSON.stringify(r)).toMatchObject({ success: true, created: 2, updated: 1 });
    const rows = await admin`SELECT a.account_code, a.account_name, a.can_post, p.account_code AS parent FROM accounts a LEFT JOIN accounts p ON p.id = a.parent_id WHERE a.company_id = ${co} ORDER BY 1`;
    expect(rows.map((x) => [x.account_code, x.account_name, x.parent, x.can_post])).toEqual([
      ["6000", "Operating expenses, all", null, false],
      ["6100", "Fuel", "6000", false],
      ["6110", "Tyres", "6100", true],
    ]);
  });

  it("imports nothing when any row is wrong", async () => {
    const bad = await acc.importChartCsvPg(
      ["account_code,account_name,account_type", "6200,Rent,expense", "4300,Rent,revenue", "1500,Truck,expense"].join("\n"),
    );
    expect(bad.success).toBe(false);
    expect(bad.problems.join(" ")).toMatch(/Line 3: "Rent" is also on line 2/);
    const bad2 = await acc.importChartCsvPg(["account_code,account_name,account_type", "6200,Rent,expense", "1500,Truck,expense"].join("\n"));
    expect(bad2.problems.join(" ")).toMatch(/Line 3: 1500 — Expenses codes run from 6000/);
    const [{ n }] = await admin`SELECT count(*)::int AS n FROM accounts WHERE company_id = ${co}`;
    expect(n).toBe(0);
  });
});
