import { createAdminClient } from "@/lib/supabase/admin";
import { listVesselPeople } from "@/lib/portal/members";
import { portalSession } from "@/lib/portal/server";
import { json, notFound, routeError, unauthorized } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// GET /api/portal/vessels/:vesselId/members
// Active people with access to the vessel (display name + role only).
// A vessel the caller cannot access answers 404.
export async function GET(_request: Request, { params }: { params: Promise<{ vesselId: string }> }) {
  const session = await portalSession();
  if (!session) return unauthorized();
  const { vesselId } = await params;
  try {
    let admin;
    try {
      admin = createAdminClient();
    } catch {
      return json({ error: "portal_unavailable" }, 503);
    }
    const people = await listVesselPeople(session.db, admin, session.userId, vesselId);
    if (!people) return notFound();
    return json({ people });
  } catch (error) {
    return routeError(error);
  }
}
