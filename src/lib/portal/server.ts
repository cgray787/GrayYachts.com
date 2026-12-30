// Client Portal Phase 1 server data layer. Server-only.
//
// Reads run through the signed-in user's own Supabase session, so the RLS
// policies from 010_portal_phase1_foundation.sql apply. Every result is then
// re-checked in code (./access.ts) so a policy mistake alone cannot leak a
// vessel, a broker-only document, or another vessel's files.
//
// The only service-role use is reading the private storage object AFTER the
// user's access and the document's client visibility have been verified.

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isPortalUserRemoved } from "./removed-login";
import {
  canSeeAgreements,
  canSeeDocument,
  groupByFolder,
  isClientFolder,
  isOwnerOnlyFolder,
  isUuid,
  toClientDocument,
  toClientVessel,
  vesselRoleFor,
  type ClientDocument,
  type ClientFolder,
  type ClientVessel,
  type FolderGroup,
  type MembershipRow,
  type VesselDocumentRow,
  type VesselRow,
} from "./access";

// Live public.yachts has "builder" (not "manufacturer") and no photo column
// such as "image_url". Selecting a missing column makes PostgREST reject the
// whole query, which broke every vessel lookup for signed-in clients.
export const VESSEL_COLUMNS =
  "id, user_id, name, builder, model, year, length_m, type, status, location";
export const DOCUMENT_COLUMNS =
  "id, yacht_id, folder, client_visible, internal_kind, status, title, description, file_name, file_type, file_size, storage_bucket, storage_path, source, created_at";

type QueryError = { message?: string; code?: string } | null;

/** Minimal structural type so tests can supply an in-memory fake. */
export interface PortalDb {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export class PortalDataError extends Error {
  constructor(public code: string | undefined, message: string) {
    super(message);
  }
}

/** Error message with quoted values removed, so row data never reaches the logs. */
function safeMessage(message: string | undefined): string {
  return (message ?? "").replace(/'[^']*'/g, "'?'").slice(0, 200);
}

function fail(error: QueryError, what: string): never {
  // Always log a failed query, so an outage shows in the logs instead of
  // looking like an empty list.
  console.error("[portal] query failed:", what, error?.code ?? "unknown", safeMessage(error?.message));
  throw new PortalDataError(error?.code, "Portal query failed: " + what);
}

/** Pass to select() on every list, then read the result with wholeList(). */
export const COUNTED = { count: "exact" } as const;

/** Every matching row. A list the server cut short is a failure, never the whole list. */
export function wholeList<T>(result: { data: unknown; error: QueryError; count?: number | null }, what: string): T[] {
  if (result.error) fail(result.error, what);
  const rows = (result.data ?? []) as T[];
  if (rows.length !== result.count) fail({ code: "incomplete", message: `${rows.length} of ${result.count ?? "unknown"} rows` }, what);
  return rows;
}

async function loadMemberships(db: PortalDb, userId: string): Promise<MembershipRow[]> {
  const result = await db
    .from("portal_vessel_members")
    .select("yacht_id, profile_id, role, revoked_at", COUNTED)
    .eq("profile_id", userId)
    .is("revoked_at", null);
  return wholeList<MembershipRow>(result, "memberships");
}

async function loadVessel(db: PortalDb, vesselId: string): Promise<VesselRow | null> {
  const { data, error } = await db.from("yachts").select(VESSEL_COLUMNS).eq("id", vesselId).maybeSingle();
  if (error) fail(error, "vessel");
  return (data ?? null) as VesselRow | null;
}

/** All vessels the user owns directly or is an active member of. */
export async function listAccessibleVessels(db: PortalDb, userId: string): Promise<ClientVessel[]> {
  if (!userId) return [];
  const memberships = await loadMemberships(db, userId);

  const owned = await db.from("yachts").select(VESSEL_COLUMNS, COUNTED).eq("user_id", userId).order("name");

  const byId = new Map<string, VesselRow>();
  for (const v of wholeList<VesselRow>(owned, "owned vessels")) byId.set(v.id, v);

  const memberIds = [...new Set(memberships.map((m) => m.yacht_id))].filter((id) => !byId.has(id));
  if (memberIds.length > 0) {
    const shared = await db.from("yachts").select(VESSEL_COLUMNS, COUNTED).in("id", memberIds);
    for (const v of wholeList<VesselRow>(shared, "member vessels")) byId.set(v.id, v);
  }

  const result: ClientVessel[] = [];
  for (const vessel of byId.values()) {
    const grant = vesselRoleFor(userId, vessel, memberships);
    if (grant) result.push(toClientVessel(vessel, grant));
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

/** The vessel if the user may access it, otherwise null (callers answer 404). */
export async function getAccessibleVessel(
  db: PortalDb,
  userId: string,
  vesselId: string,
): Promise<ClientVessel | null> {
  if (!userId || !isUuid(vesselId)) return null;
  const vessel = await loadVessel(db, vesselId);
  if (!vessel) return null;
  const memberships = vessel.user_id === userId ? [] : await loadMemberships(db, userId);
  const grant = vesselRoleFor(userId, vessel, memberships);
  return grant ? toClientVessel(vessel, grant) : null;
}

export interface VesselDocumentsResult {
  vessel: ClientVessel;
  folders: FolderGroup[];
}

/**
 * Client-safe documents for one vessel, grouped into the four folders. People
 * who may not see owner-only folders never get them, not even empty.
 * Returns null when the vessel is not accessible to the user.
 * Returns "invalid_folder" when a folder filter outside the four is requested.
 */
export async function listVesselDocuments(
  db: PortalDb,
  userId: string,
  vesselId: string,
  folder?: string | null,
): Promise<VesselDocumentsResult | null | "invalid_folder"> {
  if (folder !== undefined && folder !== null && folder !== "" && !isClientFolder(folder)) {
    return "invalid_folder";
  }
  const vessel = await getAccessibleVessel(db, userId, vesselId);
  if (!vessel) return null;

  let query = db
    .from("portal_vessel_documents")
    .select(DOCUMENT_COLUMNS, COUNTED)
    .eq("yacht_id", vessel.id)
    .eq("client_visible", true)
    .eq("status", "active")
    .is("internal_kind", null);
  if (folder && isClientFolder(folder)) query = query.eq("folder", folder);
  const rows = wholeList<VesselDocumentRow>(await query.order("created_at", { ascending: false }), "vessel documents");

  const safe = rows
    .filter((d) => d.yacht_id === vessel.id && canSeeDocument(d, vessel.role))
    .map(toClientDocument);
  const folders = groupByFolder(safe)
    .filter((g) => !folder || g.folder === folder)
    .filter((g) => !isOwnerOnlyFolder(g.folder) || canSeeAgreements(vessel.role));
  return { vessel, folders };
}

export interface DownloadableDocument {
  document: ClientDocument;
  bucket: string;
  path: string;
}

/**
 * Resolve a document for download. Returns null unless the document exists,
 * is one this user may see, and belongs to a vessel the user can access.
 */
export async function getDownloadableDocument(
  db: PortalDb,
  userId: string,
  documentId: string,
): Promise<DownloadableDocument | null> {
  if (!userId || !isUuid(documentId)) return null;
  const { data, error } = await db
    .from("portal_vessel_documents")
    .select(DOCUMENT_COLUMNS)
    .eq("id", documentId)
    .maybeSingle();
  if (error) fail(error, "document");
  const doc = (data ?? null) as VesselDocumentRow | null;
  if (!doc) return null;
  const vessel = await getAccessibleVessel(db, userId, doc.yacht_id);
  if (!vessel || !canSeeDocument(doc, vessel.role)) return null;
  return { document: toClientDocument(doc), bucket: doc.storage_bucket, path: doc.storage_path };
}

/**
 * Read a private storage object server-side, after authorization. Null only
 * when the file itself is missing. Any other storage failure throws.
 */
export async function readStoredFile(bucket: string, path: string): Promise<Blob | null> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error) {
    const { statusCode, message } = error as { statusCode?: string; message?: string };
    // A missing bucket also answers 404, but that is a fault, not a missing file.
    if ((statusCode === "404" || statusCode === "NoSuchKey") && !/bucket/i.test(message ?? "")) return null;
    fail({ code: statusCode, message }, "stored file");
  }
  if (!data) fail(null, "stored file");
  return data as Blob;
}

export interface PortalSession {
  userId: string;
  db: PortalDb;
}

/** Signed-in portal user from the session cookie, verified by Supabase Auth. */
export async function portalSession(): Promise<PortalSession | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || isPortalUserRemoved(user)) return null;
    return { userId: user.id, db: supabase as unknown as PortalDb };
  } catch {
    return null;
  }
}

export type { ClientDocument, ClientFolder };
