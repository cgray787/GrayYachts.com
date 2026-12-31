import { listVesselDocuments, portalSession } from "@/lib/portal/server";
import { badRequest, json, notFound, routeError, unauthorized } from "@/lib/portal/http";
import { saveClientUpload } from "@/lib/portal/upload-store";
import { MAX_UPLOAD_BYTES } from "@/lib/portal/uploads";
import { isSameSitePost } from "@/lib/portal/password-setup";
import { PORTAL_UPLOAD_LIMIT, rateLimited } from "@/lib/rate-limit";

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

/** The body, or "too_big" as soon as it passes the limit, whatever size was claimed. */
async function readBody(request: Request): Promise<Uint8Array | "too_big"> {
  if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES) return "too_big";
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_UPLOAD_BYTES) {
      await reader.cancel().catch(() => null);
      return "too_big";
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

function fileNameOf(request: Request): string {
  try {
    return decodeURIComponent(request.headers.get("x-file-name") ?? "").slice(0, 300);
  } catch {
    return "";
  }
}

// POST /api/portal/vessels/:vesselId/documents
// One file as the raw body, with x-upload-kind and x-file-name. The custom
// headers and the origin check keep other sites from sending as the client.
export async function POST(request: Request, { params }: { params: Promise<{ vesselId: string }> }) {
  if (!isSameSitePost(request)) return json({ error: "forbidden" }, 403);
  const session = await portalSession();
  if (!session) return unauthorized();
  const { vesselId } = await params;
  try {
    if ((await rateLimited("user:" + session.userId, PORTAL_UPLOAD_LIMIT)).limited) return json({ error: "too_many" }, 429);
    const result = await saveClientUpload(session, vesselId, {
      kind: request.headers.get("x-upload-kind"),
      name: fileNameOf(request),
      read: () => readBody(request),
    });
    if (!result) return notFound();
    if ("error" in result) return json({ error: result.error }, result.error === "too_big" ? 413 : result.error === "not_allowed" ? 403 : 400);
    return json(result, result.already ? 200 : 201);
  } catch (error) {
    return routeError(error);
  }
}
