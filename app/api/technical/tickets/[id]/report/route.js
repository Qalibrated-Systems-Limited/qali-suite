import { NextResponse } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { auth } from "@/auth";
import { safeErrorMessage } from "@/lib/safe-error";
import { getServiceTicket } from "@/app/db/actions/service-desk-actions";
import { withAuthorizedTenant } from "@/app/db/tenant";
import { getCompanyForDocuments } from "@/app/db/platform";
import { ServiceTicketReportPDF } from "@/lib/pdf/documents/ServiceTicketReportPDF";

/** The compiled ticket report, for review, the client and the invoice. */
export async function GET(req, { params }) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const r = await getServiceTicket(id);
    if (!r.success) return NextResponse.json({ error: r.error }, { status: 404 });
    const companyId = await withAuthorizedTenant([], async (_tx, ctx) => ctx.companyId);
    const company = await getCompanyForDocuments(String(companyId));
    const buffer = await renderToBuffer(
      ServiceTicketReportPDF({ company, ticket: r.ticket, comments: r.comments, links: r.links, history: r.history, quoteNumber: r.quoteNumber, invoiceNumber: r.invoiceNumber }),
    );
    const download = new URL(req.url).searchParams.get("download");
    return new NextResponse(buffer, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${r.ticket.ticket_number}-report.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error, "Could not produce the report") }, { status: 500 });
  }
}
