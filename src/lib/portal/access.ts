// Client Portal Phase 1: vessel access and client-safe document rules.
//
// Pure logic, no I/O, so every rule is unit tested. The server data layer
// (./server.ts) loads rows and applies these rules again in code, on top of
// the database RLS policies in supabase/migrations (010, 014 and 015).
//
// Rules:
//   * A user can access a vessel when they are its direct owner
//     (yachts.user_id) or hold an active (not revoked) membership row.
//   * A vessel document is client-safe only when it is in one of the four
//     client folders, client_visible is true, it has no internal marker
//     (broker note, comps, admin link, internal), and it is active.
//   * Signed agreements and the Offers & Closing folder are for the vessel's
//     owners and co-owners only. To anyone else on the vessel they are not
//     found, and nothing hints at them.
//   * Anything else is treated as not found, so ids cannot be probed.

export const CLIENT_FOLDERS = [
  "listing_agreement",
  "marketing_assets",
  "survey_mechanical",
  "offers_closing",
] as const;

export type ClientFolder = (typeof CLIENT_FOLDERS)[number];

export const CLIENT_FOLDER_LABELS: Record<ClientFolder, string> = {
  listing_agreement: "Listing Agreement",
  marketing_assets: "Marketing Assets",
  survey_mechanical: "Survey/Mechanical",
  offers_closing: "Offers & Closing",
};

/** Folders only the vessel's owners and co-owners see. Migration 015 holds the same list, and a test compares them. */
export const OWNER_ONLY_FOLDERS = ["listing_agreement", "offers_closing"] as const satisfies readonly ClientFolder[];

export const VESSEL_ROLES = ["owner", "co_owner", "spouse", "captain"] as const;
export type VesselRole = (typeof VESSEL_ROLES)[number];
/** "member" is a person whose role is missing or not one we know. It grants the least. */
export type PersonRole = VesselRole | "member";

export function isClientFolder(value: unknown): value is ClientFolder {
  return typeof value === "string" && (CLIENT_FOLDERS as readonly string[]).includes(value);
}

export function isVesselRole(value: unknown): value is VesselRole {
  return typeof value === "string" && (VESSEL_ROLES as readonly string[]).includes(value);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Row shape of public.yachts as selected by VESSEL_COLUMNS (live columns). */
export interface VesselRow {
  id: string;
  user_id: string;
  name: string;
  builder: string | null;
  model: string | null;
  year: number | null;
  length_m: number | string | null;
  type: string | null;
  status: string | null;
  location?: string | null;
}

export interface MembershipRow {
  yacht_id: string;
  profile_id: string;
  role: string;
  revoked_at: string | null;
}

export interface VesselDocumentRow {
  id: string;
  yacht_id: string;
  folder: string;
  client_visible: boolean | null;
  internal_kind: string | null;
  status: string | null;
  title: string;
  description: string | null;
  file_name: string;
  file_type: string | null;
  file_size: number | null;
  storage_bucket: string;
  storage_path: string;
  source: string | null;
  created_at: string | null;
}

/** Vessel as returned to a client. Never includes owner ids. */
export interface ClientVessel {
  id: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  year: number | null;
  lengthM: number | null;
  type: string | null;
  status: string | null;
  location: string | null;
  /** Always null: live public.yachts has no photo column, so the page shows its no-photo state. */
  imageUrl: string | null;
  /** The signed-in person's role on this vessel. */
  role: PersonRole;
  access: "owner" | "member";
}

/** Document as returned to a client. Never includes storage location, visibility flags, or internal markers. */
export interface ClientDocument {
  id: string;
  vesselId: string;
  folder: ClientFolder;
  folderLabel: string;
  title: string;
  description: string | null;
  fileName: string;
  fileType: string | null;
  fileSize: number | null;
  source: string | null;
  createdAt: string | null;
  downloadUrl: string;
}

export function isActiveMembership(m: MembershipRow, userId: string): boolean {
  return m.profile_id === userId && (m.revoked_at === null || m.revoked_at === undefined);
}

/**
 * The signed-in user's role on a vessel, or null when they have no access.
 * Direct ownership wins and is reported as "owner".
 */
export function vesselRoleFor(
  userId: string,
  vessel: Pick<VesselRow, "id" | "user_id">,
  memberships: MembershipRow[],
): { role: PersonRole; access: "owner" | "member" } | null {
  if (!userId) return null;
  if (vessel.user_id === userId) return { role: "owner", access: "owner" };
  const m = memberships.find((row) => row.yacht_id === vessel.id && isActiveMembership(row, userId));
  if (!m) return null;
  return { role: isVesselRole(m.role) ? m.role : "member", access: "member" };
}

export function toClientVessel(
  vessel: VesselRow,
  grant: { role: PersonRole; access: "owner" | "member" },
): ClientVessel {
  const length = vessel.length_m === null || vessel.length_m === undefined ? null : Number(vessel.length_m);
  return {
    id: vessel.id,
    name: vessel.name,
    // The client view keeps the name "manufacturer"; the live column is builder.
    manufacturer: vessel.builder ?? null,
    model: vessel.model ?? null,
    year: vessel.year ?? null,
    lengthM: length !== null && Number.isFinite(length) ? length : null,
    type: vessel.type ?? null,
    status: vessel.status ?? null,
    location: vessel.location ?? null,
    imageUrl: null,
    role: grant.role,
    access: grant.access,
  };
}

/** True only for documents a client on the vessel may see. */
export function isClientSafeDocument(
  doc: Pick<VesselDocumentRow, "folder" | "client_visible" | "internal_kind" | "status">,
): boolean {
  return (
    isClientFolder(doc.folder) &&
    doc.client_visible === true &&
    (doc.internal_kind === null || doc.internal_kind === undefined) &&
    doc.status === "active"
  );
}

/** Whether this person may see the vessel's signed agreements and other owner-only documents. */
export function canSeeAgreements(role: PersonRole): boolean {
  return role === "owner" || role === "co_owner";
}

export function isOwnerOnlyFolder(folder: string): boolean {
  return (OWNER_ONLY_FOLDERS as readonly string[]).includes(folder);
}

/**
 * Filed by GrayYachts Sign, or in an owner-only folder. Never decided from a
 * title or file name.
 */
export function isOwnerOnlyDocument(doc: Pick<VesselDocumentRow, "folder" | "source">): boolean {
  return doc.source === "graysign" || isOwnerOnlyFolder(doc.folder);
}

/** Whether a person with this role on the document's vessel may see it. */
export function canSeeDocument(
  doc: Pick<VesselDocumentRow, "folder" | "source" | "client_visible" | "internal_kind" | "status">,
  role: PersonRole,
): boolean {
  return isClientSafeDocument(doc) && (!isOwnerOnlyDocument(doc) || canSeeAgreements(role));
}

export function toClientDocument(doc: VesselDocumentRow): ClientDocument {
  const folder = doc.folder as ClientFolder;
  return {
    id: doc.id,
    vesselId: doc.yacht_id,
    folder,
    folderLabel: CLIENT_FOLDER_LABELS[folder],
    title: doc.title,
    description: doc.description ?? null,
    fileName: doc.file_name,
    fileType: doc.file_type ?? null,
    fileSize: doc.file_size ?? null,
    source: doc.source ?? null,
    createdAt: doc.created_at ?? null,
    downloadUrl: "/api/portal/documents/" + encodeURIComponent(doc.id) + "/download",
  };
}

export interface FolderGroup {
  folder: ClientFolder;
  label: string;
  count: number;
  documents: ClientDocument[];
}

/** Group client-safe documents into the four folders, always returning all four in fixed order. */
export function groupByFolder(docs: ClientDocument[]): FolderGroup[] {
  return CLIENT_FOLDERS.map((folder) => {
    const documents = docs.filter((d) => d.folder === folder);
    return { folder, label: CLIENT_FOLDER_LABELS[folder], count: documents.length, documents };
  });
}

/** A conservative download filename: no paths, quotes, or control characters. */
export function safeDownloadName(name: string | null | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "_").trim();
  return cleaned || "document";
}
