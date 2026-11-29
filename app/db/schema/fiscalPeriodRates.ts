import { pgTable, uuid, text, numeric, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { companies } from "./companies";
import { fiscalPeriods } from "./fiscalPeriods";

/** A period's exchange rates. See each_fiscal_period_carries_its_exchange_rates. */
export const fiscalPeriodExchangeRates = pgTable(
  "fiscal_period_exchange_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    periodId: uuid("period_id").notNull().references(() => fiscalPeriods.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(),
    rate: numeric("rate", { precision: 19, scale: 6 }).notNull(),
    source: text("source").notNull().default("manual"),
    setByName: text("set_by_name").notNull().default("System"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("fiscal_period_exchange_rates_period_currency_uq").on(t.periodId, t.currency), index("fiscal_period_exchange_rates_company_idx").on(t.companyId, t.currency)],
);
