import { CheckCircle2, Clock, Circle, XCircle, Wallet } from "lucide-react";

/**
 * The three approvals a claim passes — line manager, CFO, Managing Director —
 * with who signed each, and who it is waiting for now.
 */
const when = (d) =>
  d ? new Date(d).toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

export default function ClaimApprovalChain({ chain }) {
  const rejected = chain.status === "rejected";
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <ol className="flex flex-col gap-2 sm:flex-row">
        {chain.steps.map((s, i) => {
          const done = Boolean(s.by && s.at);
          const current = chain.current === s.stage;
          const Icon = done ? CheckCircle2 : rejected && current ? XCircle : current ? Clock : Circle;
          const tone = done
            ? "border-emerald-500/40 bg-emerald-500/5"
            : current
              ? "border-amber-500/50 bg-amber-500/5"
              : "border-border bg-muted/20";
          const iconTone = done ? "text-emerald-600 dark:text-emerald-400" : current ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground";
          return (
            <li key={s.stage} className={`flex-1 rounded-md border px-3 py-2 text-xs ${tone}`}>
              <div className="flex items-center gap-1.5 font-semibold">
                <Icon className={`h-3.5 w-3.5 ${iconTone}`} />
                {i + 1}. {s.label}
              </div>
              <p className="mt-0.5 text-muted-foreground">
                {done ? `${s.by} · ${when(s.at)}` : current ? `Waiting for ${chain.waitingFor}` : "Not yet"}
              </p>
            </li>
          );
        })}
      </ol>
      {chain.status === "submitted" && !chain.canSign && chain.blockedBecause && (
        <p className="mt-2 text-xs text-muted-foreground">{chain.blockedBecause}</p>
      )}
    </div>
  );
}

/** Where the money goes: the claimant's payment details. */
export function ClaimPayeeCard({ payee }) {
  const method = payee.method === "mpesa" ? "M-Pesa" : payee.method === "bank" ? "Bank transfer" : payee.method === "cash" ? "Cash" : null;
  const rows = [
    ["Pay to", payee.name],
    ["Department", payee.department],
    ["Method", method],
    ["M-Pesa number", payee.mpesa],
    ["Bank", [payee.bank, payee.branch].filter(Boolean).join(" · ")],
    ["Account", payee.account],
    ["KRA PIN", payee.kra_pin],
  ].filter(([, v]) => v);
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Wallet className="h-3.5 w-3.5" /> Payee payment details
      </p>
      {rows.length <= 1 ? (
        <p className="text-xs text-muted-foreground">
          No payment details on the employee record. HR can add bank or M-Pesa details on the employee&apos;s profile.
        </p>
      ) : (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 border-b border-border/50 py-1">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="text-right font-medium tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
