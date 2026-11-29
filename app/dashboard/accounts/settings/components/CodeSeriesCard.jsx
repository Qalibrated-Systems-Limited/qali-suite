"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Hash, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CODE_SERIES } from "@/lib/coa-series";
import { renumberChartPg } from "@/app/db/actions/account-actions";

/**
 * Which block each kind of account is numbered in. Switching renumbers the
 * whole chart at once; every code keeps its last three digits, and posted
 * entries keep the code they were posted under.
 */
export default function CodeSeriesCard({ series }) {
  const router = useRouter();
  const [choice, setChoice] = useState(null);
  const [busy, start] = useTransition();

  const confirm = () =>
    start(async () => {
      const r = await renumberChartPg(choice);
      setChoice(null);
      if (!r.success) return toast.error(r.error);
      toast.success(r.message);
      router.refresh();
    });

  return (
    <div className="rounded-lg border bg-card p-4 sm:col-span-2">
      <div className="flex items-start gap-4">
        <div className="rounded-lg bg-sky-500/10 p-3">
          <Hash className="h-5 w-5 text-sky-500" />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="font-semibold">Account code series</h3>
            <p className="text-sm text-muted-foreground">
              New account codes are suggested and checked against this numbering.
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.entries(CODE_SERIES).map(([key, s]) => {
              const on = key === series;
              return (
                <div
                  key={key}
                  className={`rounded-md border p-3 text-sm ${on ? "border-primary bg-primary/5" : "border-border"}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{s.label}</span>
                    {on ? (
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">In use</span>
                    ) : (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => setChoice(key)}>
                        Switch &amp; renumber
                      </Button>
                    )}
                  </div>
                  <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                    {s.summary.split(" · ").map((part) => (
                      <li key={part} className="font-mono">{part}</li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <AlertDialog open={Boolean(choice)} onOpenChange={(o) => !o && setChoice(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Renumber the chart to the {CODE_SERIES[choice]?.label.toLowerCase()} series?</AlertDialogTitle>
            <AlertDialogDescription>
              Every account code moves to its new block and keeps its last three digits — for example
              Inventory 1130 becomes 4130 and Sales 4100 becomes 1100 in the cost code series. Balances
              and posted entries do not change. Export the chart first if you want a copy of the old codes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirm} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Renumber
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
