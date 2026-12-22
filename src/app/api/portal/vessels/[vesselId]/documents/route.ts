import { listVesselDocuments, portalSession } from "@/lib/portal/server";
import { badRequest, json, notFound, routeError, unauthorized } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// GET /api/portal/vessels/:vesselId/documents[?folder=<client folder>]
// Client-safe documents only, grouped into the four client folders.
// A vessel the user cannot access answers 404, the same as a missing vessel.
export async function GET(request: Request, { params }: { params: Promise<{ vesselId: string }> }) {
  const session = await portalSession();
  if (!session) return unauthorized();
  const { vesselId } = await params;
  const folder = new URL(request.url).searchParams.get("folder");
  try {
    const result = await listVesselDocuments(session.db, session.userId, vesselId, folder);
    if (result === "invalid_folder") return badRequest("invalid_folder");
    if (!result) return notFound();
    return json(result);
  } catch (error) {
    return routeError(error);
  }
}
