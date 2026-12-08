import { ticketForClient } from "@/app/db/serviceDeskPublic";
import { QaliSuiteIcon } from "@/components/qalisuite-logo";
import ConfirmClient from "./ConfirmClient";

export const metadata = { title: "Confirm the work | QaliSuite" };
export const dynamic = "force-dynamic";

export default async function ConfirmTicketPage({ params }) {
  const { token } = await params;
  const t = await ticketForClient(token).catch(() => null);
  return (
    <div className="flex min-h-screen items-start justify-center bg-background px-4 py-10">
      <div className="w-full max-w-lg space-y-5">
        <div className="flex items-center gap-2">
          <QaliSuiteIcon className="h-8 w-8" />
          <span className="text-sm font-semibold">{t?.companyName || "QaliSuite"} · Service desk</span>
        </div>
        {!t ? (
          <div className="rounded-xl border border-border bg-card p-6">
            <h1 className="text-lg font-semibold">This link is no longer active</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              The ticket has already been confirmed or reopened, or the link has expired. If something is still wrong,
              reply to our email quoting the ticket number.
            </p>
          </div>
        ) : (
          <div className="space-y-4 rounded-xl border border-border bg-card p-6">
            <div>
              <p className="font-mono text-xs text-muted-foreground">{t.number}</p>
              <h1 className="text-lg font-semibold">{t.title}</h1>
              <p className="text-sm text-muted-foreground">
                {[t.customer, t.site, t.asset].filter(Boolean).join(" · ")}
              </p>
            </div>
            <div className="rounded-lg bg-muted/50 p-3 text-sm">
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Work done</p>
              <p className="whitespace-pre-wrap">{t.workDone || "—"}</p>
              {t.technician && <p className="mt-2 text-xs text-muted-foreground">Technician: {t.technician}</p>}
            </div>
            <ConfirmClient token={token} />
          </div>
        )}
      </div>
    </div>
  );
}
