import { NextRequest, NextResponse } from "next/server";
import { AuthError, getSession, requirePermission } from "@/lib/auth";
import { SECURITY_HEADERS } from "@/lib/security";
import { buildComplianceHealth } from "@/lib/compliance-health";
import { query, queryOne } from "@/lib/db";

export const runtime = "nodejs";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });
}

/** GET — health score, gaps, pending IRN / e-Way. */
export async function GET() {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "dashboard");
    const health = await buildComplianceHealth(session.ownerId);
    return json({ ok: true, health });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "Compliance status failed" }, 500);
  }
}

/** PATCH { autoIrn?: boolean } — preference that registers B2B bills on save. */
export async function PATCH(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
    requirePermission(session, "settings");
    const body = await req.json().catch(() => ({}));
    if (typeof body.autoIrn === "boolean") {
      await query(
        `INSERT INTO owner_gst_api (owner_id, auto_irn, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (owner_id) DO UPDATE SET auto_irn = EXCLUDED.auto_irn, updated_at = NOW()`,
        [session.ownerId, body.autoIrn]
      ).catch(async () => {
        // Column may not exist until migration 011 — soft fail with clear message
        const row = await queryOne(`SELECT owner_id FROM owner_gst_api WHERE owner_id = $1`, [session.ownerId]);
        if (!row) {
          await query(`INSERT INTO owner_gst_api (owner_id) VALUES ($1) ON CONFLICT DO NOTHING`, [session.ownerId]);
        }
        throw new Error("Run migration 011_compliance_prefs.sql, then retry.");
      });
    }
    const health = await buildComplianceHealth(session.ownerId);
    return json({ ok: true, health });
  } catch (e) {
    if (e instanceof AuthError) return json({ ok: false, error: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: e instanceof Error ? e.message : "Save failed" }, 400);
  }
}
