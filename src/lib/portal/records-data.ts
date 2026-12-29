// Loads the signed-in client's own records for the portal pages. Server only.
// Reads run through the client's session and are checked again in ./server.ts.
// Each part loads on its own; `null` always means "could not load".
import { graySignSession, isGraySignEnabled, type PortalEnvelope } from "@/lib/graysign/server";
import type { ClientDocument, ClientVessel } from "./access";
import {
  allDocuments,
  toMaintenanceRecord,
  type ActivityRow,
  type AgreementBoats,
  type MaintenanceRecord,
  type MaintenanceRow,
} from "./records";
import { listAccessibleVessels, listVesselDocuments, type PortalDb, type PortalSession } from "./server";

async function orNull<T>(what: string, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    console.error("[portal] could not load:", what, error instanceof Error ? error.name : "unknown");
    return null;
  }
}

export function loadVessels(session: PortalSession): Promise<ClientVessel[] | null> {
  return orNull("vessels", () => listAccessibleVessels(session.db, session.userId));
}

export function loadDocuments(session: PortalSession, vesselId: string): Promise<ClientDocument[] | null> {
  return orNull("documents", async () => {
    const result = await listVesselDocuments(session.db, session.userId, vesselId);
    return result && result !== "invalid_folder" ? allDocuments(result.folders) : [];
  });
}

/** The client's own maintenance records, on boats they can still open. */
export function loadMaintenance(session: PortalSession, vessels: ClientVessel[]): Promise<MaintenanceRecord[] | null> {
  return orNull("maintenance", async () => {
    const { data, error } = await session.db
      .from("maintenance_records")
      .select("id, yacht_id, service_date, category, title, description, technician, cost")
      .eq("user_id", session.userId)
      .order("service_date", { ascending: false });
    if (error) throw new Error("query failed");
    return ((data ?? []) as MaintenanceRow[])
      .filter((row) => row.yacht_id === null || vessels.some((v) => v.id === row.yacht_id))
      .map((row) => toMaintenanceRecord(row, vessels));
  });
}

export function loadActivity(session: PortalSession): Promise<ActivityRow[] | null> {
  return orNull("activity", async () => {
    const { data, error } = await session.db
      .from("activity_log")
      .select("id, yacht_id, action, created_at")
      .eq("user_id", session.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error("query failed");
    return ((data ?? []) as ActivityRow[]).slice(0, 5);
  });
}

/** The client's agreements, read live from GrayYachts Sign. "off" when it is not connected. */
export async function loadAgreements(): Promise<PortalEnvelope[] | null | "off"> {
  if (!isGraySignEnabled()) return "off";
  return orNull("agreements", async () => {
    const session = await graySignSession();
    if (!session) throw new Error("no confirmed session");
    return session.api.listEnvelopes(session.client);
  });
}

/**
 * Which of these boats each agreement belongs to. The Command Center records it
 * when it builds the profile. Without a record an agreement is never guessed
 * onto a boat; it still shows on the Dashboard and Contracts.
 */
export async function loadAgreementBoats(db: PortalDb, vessels: ClientVessel[]): Promise<AgreementBoats> {
  const ids = vessels.map((v) => v.id);
  if (ids.length === 0) return {};
  const rows = await orNull("agreement links", async () => {
    const { data, error } = await db.from("portal_profile_builds").select("envelope_id, yacht_id").in("yacht_id", ids);
    if (error) throw new Error("query failed");
    return (data ?? []) as { envelope_id: string; yacht_id: string }[];
  });
  return Object.fromEntries((rows ?? []).filter((row) => ids.includes(row.yacht_id)).map((row) => [row.envelope_id, row.yacht_id]));
}

export async function loadFirstName(session: PortalSession): Promise<string | null> {
  const row = await orNull("profile", async () => {
    const { data } = await session.db.from("profiles").select("full_name").eq("id", session.userId).maybeSingle();
    return data as { full_name: string | null } | null;
  });
  return row?.full_name?.trim().split(/\s+/)[0] || null;
}
