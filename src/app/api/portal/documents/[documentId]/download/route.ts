import { getDownloadableDocument, portalSession, readStoredFile } from "@/lib/portal/server";
import { safeDownloadName } from "@/lib/portal/access";
import { notFound, routeError, unauthorized } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// GET /api/portal/documents/:documentId/download
// Streams a client-safe vessel document after checking that the signed-in
// user can access its vessel. Missing, broker-only, hidden, archived, and
// other-vessel documents all answer 404.
export async function GET(_request: Request, { params }: { params: Promise<{ documentId: string }> }) {
  const session = await portalSession();
  if (!session) return unauthorized();
  const { documentId } = await params;
  try {
    const found = await getDownloadableDocument(session.db, session.userId, documentId);
    if (!found) return notFound();
    const file = await readStoredFile(found.bucket, found.path);
    if (!file) return notFound();
    const name = safeDownloadName(found.document.fileName);
    return new Response(file, {
      status: 200,
      headers: {
        "Content-Type": found.document.fileType || "application/octet-stream",
        "Content-Disposition": "attachment; filename=\"" + name.replace(/[^\x20-\x7e]/g, "_") + "\"; filename*=UTF-8''" + encodeURIComponent(name),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return routeError(error);
  }
}
