// Loads the signed-in client's own records for the portal pages. Server only.
// Reads run through the client's session and are checked again in ./server.ts.
// Each part loads on its own; `null` always means "could not load".
import { graySignSession, isGraySignEnabled, splitEnvelopes, type PortalEnvelope } from "@/lib/graysign/server";
import { canSeeAgreements, type ClientDocument, type ClientVessel } from "./access";
import {
  allDocuments,
  toMaintenanceRecord,
  today,
  type ActivityRow,
  type AgreementBoats,
  type AgreementLine,
  type MaintenanceRecord,
  type MaintenanceRow,
} from "./records";
import { LISTING_STATS_COLUMNS, LISTING_STATUS_COLUMNS, LONGEST_RANGE, addDays, type Listing, type ListingStatsRow, type ListingStatusRow } from "./listing";
import { CLIENT_NOTE_STATUSES, MARKETING_METRICS_COLUMNS, MARKETING_NOTES_COLUMNS, MARKETING_SHOWING_COUNTS_COLUMNS, MARKETING_SHOWINGS_COLUMNS, type MarketingMetricsRow, type MarketingNoteRow, type MarketingRows, type MarketingShowingCountRow, type MarketingShowingsRow } from "./marketing";
import { shortDate } from "./ui";
import { COUNTED, listAccessibleVessels, listVesselDocuments, wholeList, type PortalDb, type PortalSession } from "./server";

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
    const result = await session.db
      .from("maintenance_records")
      .select("id, yacht_id, service_date, category, title, description, technician, cost", COUNTED)
      .eq("user_id", session.userId)
      .order("service_date", { ascending: false });
    return wholeList<MaintenanceRow>(result, "maintenance records")
      .filter((row) => row.yacht_id === null || vessels.some((v) => v.id === row.yacht_id))
      .map((row) => toMaintenanceRecord(row, vessels));
  });
}

/**
 * The client's activity log. An entry is free text and could name an agreement
 * or an offer, so only entries on boats where they may see those are kept.
 */
export function loadActivity(session: PortalSession, vessels: ClientVessel[]): Promise<ActivityRow[] | null> {
  return orNull("activity", async () => {
    const result = await session.db
      .from("activity_log")
      .select("id, yacht_id, action, created_at", COUNTED)
      .eq("user_id", session.userId)
      .order("created_at", { ascending: false });
    return wholeList<ActivityRow>(result, "activity").filter((row) => vessels.some((v) => v.id === row.yacht_id && canSeeAgreements(v.role)));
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

export function agreementLines(envelopes: PortalEnvelope[]): AgreementLine[] {
  const { waiting, signed, completed } = splitEnvelopes(envelopes);
  const line = (e: PortalEnvelope, state: AgreementLine["state"], label: string): AgreementLine => ({
    id: e.id,
    title: e.title,
    state,
    label,
    documentIds: state === "completed" ? e.documents.map((d) => d.id) : [],
  });
  return [
    ...waiting.map((e) => line(e, "sign", "Waiting for your signature")),
    ...signed.map((e) => line(e, "signed", "Signed by you. Waiting for the other signatures")),
    ...completed.map((e) => line(e, "completed", ["Completed", shortDate(e.completedAt)].filter(Boolean).join(" "))),
  ];
}

/**
 * Which of these boats each agreement belongs to. The Command Center records it
 * when it builds the profile. Without a record an agreement is never guessed
 * onto a boat; it still shows on the Dashboard and Contracts. Boats whose
 * agreements this person may not see are left out. Null when the links could
 * not be read, as before the Command Center's table exists.
 */
export async function loadAgreementBoats(db: PortalDb, vessels: ClientVessel[]): Promise<AgreementBoats | null> {
  const ids = vessels.filter((v) => canSeeAgreements(v.role)).map((v) => v.id);
  if (ids.length === 0) return {};
  const rows = await orNull("agreement links", async () => {
    const result = await db.from("portal_profile_builds").select("envelope_id, yacht_id", COUNTED).in("yacht_id", ids);
    return wholeList<{ envelope_id: string; yacht_id: string }>(result, "agreement links");
  });
  return rows && Object.fromEntries(rows.filter((row) => ids.includes(row.yacht_id)).map((row) => [row.envelope_id, row.yacht_id]));
}

/** The table's migration has not been applied yet. */
const notCreated = (result: { error: { code?: string } | null }) => result.error?.code === "PGRST205" || result.error?.code === "42P01";

/**
 * How the boat's listing is doing. "off" when Gray Yachts has not turned it on
 * for this boat, or this person may not see offers. Null when it could not load.
 */
export async function loadListing(db: PortalDb, vessel: ClientVessel): Promise<Listing | null | "off"> {
  if (!canSeeAgreements(vessel.role)) return "off";
  return orNull("listing performance", async () => {
    const status = await db.from("portal_listing_status").select(LISTING_STATUS_COLUMNS, COUNTED).eq("yacht_id", vessel.id);
    // Before the tables exist there is nothing to show, which is not a fault.
    if (notCreated(status)) return "off";
    const row = wholeList<ListingStatusRow>(status, "listing status")[0];
    if (!row || row.published !== true) return "off";
    const day = today();
    const stats = await db.from("portal_listing_stats").select(LISTING_STATS_COLUMNS, COUNTED)
      .eq("yacht_id", vessel.id).gte("period_end", addDays(day, -366 - LONGEST_RANGE)).order("period_end", { ascending: false });
    return { status: row, stats: wholeList<ListingStatsRow>(stats, "listing figures"), today: day };
  });
}

/**
 * The boat's monthly marketing figures. "off" when this person is not its owner
 * or co-owner, or before migration 018 is applied. Null when it could not load.
 */
export async function loadMarketing(db: PortalDb, vessel: ClientVessel): Promise<MarketingRows | null | "off"> {
  if (!canSeeAgreements(vessel.role)) return "off";
  return orNull("monthly marketing", async () => {
    const [metrics, showings, showingCounts, notes] = await Promise.all([
      db.from("portal_marketing_monthly_metrics").select(MARKETING_METRICS_COLUMNS, COUNTED).eq("yacht_id", vessel.id),
      db.from("portal_marketing_monthly_showings").select(MARKETING_SHOWINGS_COLUMNS, COUNTED).eq("yacht_id", vessel.id),
      db.from("portal_marketing_monthly_showing_counts").select(MARKETING_SHOWING_COUNTS_COLUMNS, COUNTED).eq("yacht_id", vessel.id),
      db.from("portal_marketing_monthly_notes").select(MARKETING_NOTES_COLUMNS, COUNTED).eq("yacht_id", vessel.id).in("status", [...CLIENT_NOTE_STATUSES]),
    ]);
    if ([metrics, showings, showingCounts, notes].some(notCreated)) return "off";
    return {
      metrics: wholeList<MarketingMetricsRow>(metrics, "monthly marketing figures"),
      showings: wholeList<MarketingShowingsRow>(showings, "monthly showings"),
      showingCounts: wholeList<MarketingShowingCountRow>(showingCounts, "monthly showing counts"),
      notes: wholeList<MarketingNoteRow>(notes, "monthly notes"),
    };
  });
}

export async function loadFirstName(session: PortalSession): Promise<string | null> {
  const row = await orNull("profile", async () => {
    const { data } = await session.db.from("profiles").select("full_name").eq("id", session.userId).maybeSingle();
    return data as { full_name: string | null } | null;
  });
  return row?.full_name?.trim().split(/\s+/)[0] || null;
}
