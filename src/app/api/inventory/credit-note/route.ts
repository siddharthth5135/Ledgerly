import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import { creditNoteHtml } from "@/lib/credit-note";
import { renderHtmlPdf, safeFileName } from "@/lib/invoice-pdf";
import { SECURITY_HEADERS } from "@/lib/security";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401, headers: SECURITY_HEADERS });
    requirePermission(session, "products");
    const id = req.nextUrl.searchParams.get("id") || "";
    if (!id) return NextResponse.json({ ok: false, error: "Credit note not found" }, { status: 404, headers: SECURITY_HEADERS });
    const html = await creditNoteHtml(session.ownerId, id);
    const pdf = await renderHtmlPdf(html);
    const number = html.match(/Credit note ([^<]+)/)?.[1] || "credit-note";
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeFileName(number)}.pdf"`,
      },
    });
  } catch (e) {
    if (e instanceof AuthError) return NextResponse.json({ ok: false, error: e.message }, { status: e.status, headers: SECURITY_HEADERS });
    const msg = e instanceof Error ? e.message : "Could not print the credit note";
    return NextResponse.json({ ok: false, error: msg }, { status: 400, headers: SECURITY_HEADERS });
  }
}
