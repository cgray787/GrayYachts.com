// "People with access" for one vessel (Phase 1 UI).
//
// Clients can only read their own membership row under RLS, so the member list
// is read server-side with the service role AFTER the caller's own access to
// the vessel has been verified with their session. Only client-safe fields are
// returned: display name, role, and whether the row is the caller. No emails,
// phone numbers, or profile ids.

import { isVesselRole, type PersonRole } from "./access";
import { getAccessibleVessel, type PortalDb } from "./server";

export interface VesselPerson {
  name: string;
  role: PersonRole;
  isYou: boolean;
}

export const ROLE_LABELS: Record<PersonRole, string> = {
  owner: "Owner",
  co_owner: "Co-owner",
  spouse: "Spouse",
  captain: "Captain",
  member: "Member",
};

const ROLE_ORDER: Record<PersonRole, number> = { owner: 0, co_owner: 1, spouse: 2, captain: 3, member: 4 };

interface MemberProfileRow {
  yacht_id: string;
  profile_id: string;
  role: string;
  revoked_at: string | null;
}

export function displayName(fullName: string | null | undefined): string {
  const name = (fullName ?? "").trim().replace(/\s+/g, " ");
  return name || "Portal member";
}

/** Build the client-safe people list: the vessel's direct owner plus active members. */
export function buildPeople(
  vesselId: string,
  ownerId: string,
  members: MemberProfileRow[],
  names: Map<string, string | null>,
  callerId: string,
): VesselPerson[] {
  const people = new Map<string, VesselPerson>();
  people.set(ownerId, { name: displayName(names.get(ownerId)), role: "owner", isYou: ownerId === callerId });
  for (const m of members) {
    if (m.yacht_id !== vesselId || m.revoked_at) continue;
    if (m.profile_id === ownerId) continue; // owner already listed
    const role: PersonRole = isVesselRole(m.role) ? m.role : "member";
    people.set(m.profile_id, { name: displayName(names.get(m.profile_id)), role, isYou: m.profile_id === callerId });
  }
  return [...people.values()].sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.name.localeCompare(b.name),
  );
}

type QueryError = { message?: string; code?: string } | null | undefined;

/** Log a failed people lookup (quoted values removed) before the route answers with its error. */
function logQueryFailure(what: string, error: QueryError) {
  const message = (error?.message ?? "").replace(/'[^']*'/g, "'?'").slice(0, 200);
  console.error("[portal] query failed:", what, error?.code ?? "unknown", message);
}

export interface MembersAdminDb {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/**
 * People with access to a vessel, or null when the caller cannot access it.
 * db is the caller's session client (RLS applies); admin is service role.
 */
export async function listVesselPeople(
  db: PortalDb,
  admin: MembersAdminDb,
  userId: string,
  vesselId: string,
): Promise<VesselPerson[] | null> {
  const vessel = await getAccessibleVessel(db, userId, vesselId);
  if (!vessel) return null;

  const owner = await admin.from("yachts").select("id, user_id").eq("id", vessel.id).maybeSingle();
  if (owner.error) {
    logQueryFailure("vessel owner", owner.error);
    throw new Error("owner lookup failed");
  }
  const ownerId: string | undefined = owner.data?.user_id;
  if (!ownerId) return null;

  const mem = await admin
    .from("portal_vessel_members")
    .select("yacht_id, profile_id, role, revoked_at")
    .eq("yacht_id", vessel.id)
    .is("revoked_at", null);
  if (mem.error) {
    logQueryFailure("vessel members", mem.error);
    throw new Error("members lookup failed");
  }
  const members = (mem.data ?? []) as MemberProfileRow[];

  const ids = [...new Set([ownerId, ...members.map((m) => m.profile_id)])];
  const prof = await admin.from("profiles").select("id, full_name").in("id", ids);
  if (prof.error) {
    logQueryFailure("member profiles", prof.error);
    throw new Error("profiles lookup failed");
  }
  const names = new Map<string, string | null>(
    ((prof.data ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name]),
  );
  return buildPeople(vessel.id, ownerId, members, names, userId);
}
