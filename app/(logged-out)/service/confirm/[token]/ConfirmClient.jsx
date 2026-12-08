"use client";

import { useState, useTransition } from "react";
import { CheckCircle2, RotateCcw, Loader2, Star } from "lucide-react";
import { submitClientDecision } from "./actions";

export default function ConfirmClient({ token }) {
  const [name, setName] = useState("");
  const [comment, setComment] = useState("");
  const [rating, setRating] = useState(0);
  const [result, setResult] = useState(null);
  const [busy, start] = useTransition();
  const field = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  const send = (approve) =>
    start(async () => {
      const r = await submitClientDecision(token, { approve, name, comment, rating });
      setResult(r);
    });

  if (result?.success) {
    return (
      <p role="status" className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm text-emerald-800 dark:text-emerald-300">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {result.message}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} className={field} autoComplete="name" />
      </label>
      <div className="space-y-1 text-sm">
        <span className="font-medium">How did we do? (optional)</span>
        <div className="flex gap-1" role="radiogroup" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} of 5`} onClick={() => setRating(n)} className="rounded p-1 hover:bg-muted">
              <Star className={`h-6 w-6 ${n <= rating ? "fill-amber-400 text-amber-400" : "text-muted-foreground"}`} />
            </button>
          ))}
        </div>
      </div>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Comments</span>
        <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} className={field} placeholder="Anything we should know — required if the work is not complete" />
      </label>
      {result?.error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{result.error}</p>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="button" disabled={busy} onClick={() => send(true)} className="inline-flex flex-1 items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} The work is complete
        </button>
        <button type="button" disabled={busy} onClick={() => send(false)} className="inline-flex flex-1 items-center justify-center gap-2 rounded-md border border-red-500/50 px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-500/5 disabled:opacity-60 dark:text-red-400">
          <RotateCcw className="h-4 w-4" /> Not fixed — reopen
        </button>
      </div>
    </div>
  );
}
