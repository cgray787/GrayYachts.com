import { listAccessibleVessels, portalSession } from "@/lib/portal/server";
import { json, routeError, unauthorized } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// GET /api/portal/vessels
// Vessels the signed-in user owns directly or is an active member of
// (co-owner, spouse, captain). Revoked memberships are excluded.
export async function GET() {
  const session = await portalSession();
  if (!session) return unauthorized();
  try {
    const vessels = await listAccessibleVessels(session.db, session.userId);
    return json({ vessels });
  } catch (error) {
    return routeError(error);
  }
}
