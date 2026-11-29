"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Download, Upload, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { exportChartCsvPg, importChartCsvPg } from "@/app/db/actions/account-actions";

/**
 * The chart as a CSV file, and back. Export, edit in a spreadsheet, import:
 * rows are matched by account code — an existing code is updated, a new code
 * is created, nothing is deleted, and one bad row stops the whole import.
 */
export default function ChartImportExport() {
  const router = useRouter();
  const fileRef = useRef(null);
  const [busy, start] = useTransition();
  const [problems, setProblems] = useState(null);

  const download = () =>
    start(async () => {
      const r = await exportChartCsvPg();
      if (!r.success) return toast.error(r.error);
      const blob = new Blob(["﻿" + r.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `chart-of-accounts-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });

  const upload = (file) =>
    start(async () => {
      if (!file) return;
      if (file.size > 2_000_000) return toast.error("That file is over 2 MB — a chart of accounts is far smaller.");
      const r = await importChartCsvPg(await file.text());
      if (fileRef.current) fileRef.current.value = "";
      if (!r.success) {
        if (r.problems?.length) setProblems(r.problems);
        else toast.error(r.error);
        return;
      }
      toast.success(r.message);
      router.refresh();
    });

  return (
    <>
      <Button size="sm" variant="outline" onClick={download} disabled={busy}>
        <Download className="mr-1.5 h-3.5 w-3.5" /> Export CSV
      </Button>
      <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}
        Import CSV
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        aria-label="Chart of accounts CSV"
        onChange={(e) => upload(e.target.files?.[0])}
      />
      <Dialog open={Boolean(problems)} onOpenChange={(o) => !o && setProblems(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nothing was imported</DialogTitle>
            <DialogDescription>
              Fix these rows in the file and import it again. Columns: account_code, account_name,
              account_type, sub_type, parent_code, description.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
            {(problems || []).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
