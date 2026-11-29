"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2, Trash2, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  fetchPeriodRates,
  savePeriodRate,
  deletePeriodRate,
  carryForwardRates,
} from "@/app/db/actions/fiscal-period-actions";

/**
 * A period's exchange rates: how many KES one unit of each currency is worth
 * for that month. Start from last month's rates, then adjust. A locked
 * period's rates are read-only.
 */
export default function PeriodRatesDialog({ period, open, onOpenChange }) {
  const [rates, setRates] = useState(null);
  const [currency, setCurrency] = useState("USD");
  const [rate, setRate] = useState("");
  const [busy, start] = useTransition();
  const locked = period.status === "locked";
  const periodId = period.id ?? period._id;

  const load = async () => {
    const r = await fetchPeriodRates(periodId);
    setRates(r.success ? r.rates : []);
    if (!r.success) toast.error(r.error);
  };
  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, periodId]);

  const act = (fn) =>
    start(async () => {
      const r = await fn();
      if (!r.success) return toast.error(r.error);
      toast.success(r.message);
      await load();
    });

  const field =
    "rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Exchange rates — {period.periodName}</DialogTitle>
          <DialogDescription>
            KES for one unit of each currency, used for this month.
            {locked ? " This period is locked, so its rates cannot change." : ""}
          </DialogDescription>
        </DialogHeader>

        {rates === null ? (
          <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : rates.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">No rates set for this month yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1.5">Currency</th>
                <th className="py-1.5 text-right">KES per unit</th>
                <th className="py-1.5">Set by</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rates.map((r) => (
                <tr key={r.currency}>
                  <td className="py-1.5 font-mono font-semibold">{r.currency}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {Number(r.rate).toLocaleString("en-KE", { maximumFractionDigits: 6 })}
                  </td>
                  <td className="py-1.5 text-xs text-muted-foreground">
                    {r.setByName}
                    {r.source !== "manual" ? ` · ${r.source}` : ""}
                  </td>
                  <td className="py-1.5 text-right">
                    {!locked && (
                      <button
                        type="button"
                        aria-label={`Remove ${r.currency}`}
                        disabled={busy}
                        onClick={() => act(() => deletePeriodRate(periodId, r.currency))}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {!locked && (
          <div className="space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1">
                <span className="block text-xs text-muted-foreground">Currency</span>
                <input
                  id="rate-currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))}
                  className={`${field} w-24 font-mono uppercase`}
                  list="common-currencies"
                />
                <datalist id="common-currencies">
                  {["USD", "EUR", "GBP", "UGX", "TZS", "ZAR", "AED", "CNY", "INR"].map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
              <label className="flex-1 space-y-1">
                <span className="block text-xs text-muted-foreground">KES per 1 {currency || "unit"}</span>
                <input
                  id="rate-value"
                  inputMode="decimal"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="e.g. 129.45"
                  className={`${field} w-full`}
                />
              </label>
              <Button
                disabled={busy || currency.length !== 3 || !(Number(rate) > 0)}
                onClick={() => act(async () => {
                  const r = await savePeriodRate(periodId, currency, Number(rate));
                  if (r.success) setRate("");
                  return r;
                })}
              >
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save rate
              </Button>
            </div>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => act(() => carryForwardRates(periodId))}>
              <Copy className="mr-1.5 h-3.5 w-3.5" /> Carry forward last month’s rates
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
