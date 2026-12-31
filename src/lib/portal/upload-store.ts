// Saves a file a client sends in. Server only. The caller's access is checked
// through their own session first; only then does the service role store it.
import { createAdminClient } from "@/lib/supabase/admin";
import { toClientDocument, type ClientDocument, type VesselDocumentRow } from "./access";
import { DOCUMENT_COLUMNS, getAccessibleVessel, PortalDataError, type PortalSession } from "./server";
import { isUploadKind, MAX_CLIENT_FILES, MAX_UPLOAD_BYTES, sniffType, UPLOAD_KINDS, uploadKindsFor, uploadName } from "./uploads";

const BUCKET = "portal-vessel-documents";

export type UploadResult = { document: ClientDocument; already?: true } | { error: string } | null;

/** Null when the boat is not this person's. */
export async function saveClientUpload(
  session: PortalSession,
  vesselId: string,
  input: { kind: string | null; name: string; read: () => Promise<Uint8Array | "too_big"> },
): Promise<UploadResult> {
  const vessel = await getAccessibleVessel(session.db, session.userId, vesselId);
  if (!vessel) return null;
  if (!isUploadKind(input.kind) || !uploadKindsFor(vessel.role).includes(input.kind)) return { error: "not_allowed" };
  const kind = UPLOAD_KINDS[input.kind];

  const bytes = await input.read();
  if (bytes === "too_big" || bytes.length > MAX_UPLOAD_BYTES) return { error: "too_big" };
  if (bytes.length === 0) return { error: "empty" };
  const real = sniffType(bytes);
  if (!real) return { error: "wrong_type" };
  if (kind.photosOnly && !real.type.startsWith("image/")) return { error: "photos_only" };

  const admin = createAdminClient();
  const fail = (what: string, error: { code?: string } | null): never => {
    console.error("[portal] upload failed:", what, error?.code ?? "unknown");
    throw new PortalDataError(error?.code, "Portal upload failed: " + what);
  };
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");

  // The same file sent twice (a double tap, a retry) is kept once.
  const same = await admin.from("portal_vessel_documents").select(DOCUMENT_COLUMNS)
    .eq("yacht_id", vessel.id).eq("folder", kind.folder).eq("source", "client_upload").eq("status", "active").eq("sha256", sha256).limit(1);
  if (same.error) fail("duplicate check", same.error);
  if (same.data?.[0]) return { document: toClientDocument(same.data[0] as unknown as VesselDocumentRow), already: true };

  const held = await admin.from("portal_vessel_documents").select("id", { count: "exact", head: true })
    .eq("yacht_id", vessel.id).eq("source", "client_upload").eq("status", "active");
  if (held.error || held.count === null) fail("count", held.error);
  if ((held.count ?? 0) >= MAX_CLIENT_FILES) return { error: "full" };

  const path = `${vessel.id}/client/${crypto.randomUUID()}.${real.ext}`;
  const stored = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: real.type, upsert: false });
  if (stored.error) fail("file", null);
  const fileName = uploadName(input.name, real.ext);
  const saved = await admin.from("portal_vessel_documents").insert({
    yacht_id: vessel.id,
    folder: kind.folder,
    client_visible: true,
    title: fileName.slice(0, -(real.ext.length + 1)),
    description: kind.label,
    file_name: fileName,
    file_type: real.type,
    file_size: bytes.length,
    storage_bucket: BUCKET,
    storage_path: path,
    sha256,
    source: "client_upload",
    uploaded_by: session.userId,
  }).select(DOCUMENT_COLUMNS).single();
  if (saved.error || !saved.data) {
    // No record means nobody could find the file again, so do not keep it.
    await admin.storage.from(BUCKET).remove([path]).catch(() => null);
    fail("record", saved.error);
  }
  return { document: toClientDocument(saved.data as unknown as VesselDocumentRow) };
}
