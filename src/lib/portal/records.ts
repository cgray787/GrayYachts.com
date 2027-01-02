// The client's own records in the shape the portal pages show them. Pure logic,
// no I/O. Browser components use this file, so import only types from server
// modules. In every loaded value `null` means "could not load", never "none".
import type { PortalEnvelope } from "@/lib/graysign/server";
import type { ClientDocument, ClientVessel, FolderGroup } from "./access";
import { shortDate, statusLabel, vesselSpec } from "./ui";

export const BROKER_EMAIL = "connor@grayyachts.com";
/** Opens an email to Gray Yachts. Never put client details in the subject. */
export const mailBroker = (subject: string) => `mailto:${BROKER_EMAIL}?subject=${encodeURIComponent(subject)}`;

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function isPhoto(doc: ClientDocument): boolean {
  return PHOTO_TYPES.has(doc.fileType ?? "");
}

/** The boat's photos: client-visible images in its Marketing Assets folder. */
export function vesselPhotos(documents: ClientDocument[]): ClientDocument[] {
  return documents.filter((doc) => doc.folder === "marketing_assets" && isPhoto(doc));
}

/**
 * The boat's picture inside the portal: Gray Yachts' own, then the public
 * listing's, and only then one the client sent.
 */
export function coverPhoto(documents: ClientDocument[], listingPhoto: string | null = null): string | null {
  const photos = vesselPhotos(documents);
  return photos.find((doc) => doc.source !== "client_upload")?.downloadUrl ?? listingPhoto ?? photos[0]?.downloadUrl ?? null;
}

export function allDocuments(folders: FolderGroup[]): ClientDocument[] {
  return folders.flatMap((group) => group.documents).sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Details the boat's record does not have yet, in plain words. */
export function missingDetails(vessel: ClientVessel): string[] {
  const details: [string, unknown][] = [
    ["year", vessel.year],
    ["builder", vessel.manufacturer],
    ["model", vessel.model],
    ["length", vessel.lengthM],
    ["location", vessel.location?.trim()],
  ];
  return details.filter(([, value]) => !value).map(([label]) => label);
}

const BADGE_COLORS: Record<string, string> = {
  in_marina: "bg-blue-400/15 text-blue-400",
  maintenance: "bg-amber-400/15 text-amber-400",
};
const GRADIENTS = [
  "from-slate-700 via-slate-600 to-blue-900",
  "from-blue-900 via-indigo-800 to-slate-700",
  "from-slate-800 via-teal-900 to-slate-700",
];

/** One boat as the Dashboard, My Yachts and boat pages show it. */
export interface YachtCard {
  id: string;
  name: string;
  spec: string;
  /** Null when the record has no status. */
  badge: string | null;
  badgeColor: string;
  gradient: string;
  photoUrl: string | null;
}

export function yachtCard(vessel: ClientVessel, documents: ClientDocument[] | null, index: number, listingPhoto: string | null = null): YachtCard {
  return {
    id: vessel.id,
    name: vessel.name,
    spec: vesselSpec(vessel),
    badge: statusLabel(vessel.status),
    badgeColor: BADGE_COLORS[vessel.status ?? ""] ?? "bg-emerald-400/15 text-emerald-400",
    gradient: GRADIENTS[index % GRADIENTS.length],
    photoUrl: coverPhoto(documents ?? [], listingPhoto),
  };
}

/* ───── Maintenance ───── */

export const MAINTENANCE_CATEGORIES = ["Engine", "Hull & Paint", "Electrical", "Rigging", "Cleaning", "Annual Survey"] as const;

const CATEGORY_LABELS: Record<string, string> = {
  engine: "Engine",
  hull_paint: "Hull & Paint",
  electrical: "Electrical",
  rigging: "Rigging",
  cleaning: "Cleaning",
  annual_survey: "Annual Survey",
};

/** Row of public.maintenance_records (live columns). */
export interface MaintenanceRow {
  id: string;
  yacht_id: string | null;
  service_date: string;
  category: string | null;
  title: string;
  description: string | null;
  technician: string | null;
  cost: number | string | null;
}

export interface MaintenanceRecord {
  id: string;
  vesselId: string | null;
  vesselName: string | null;
  /** Calendar day, YYYY-MM-DD. */
  day: string;
  date: string;
  month: string;
  category: string;
  title: string;
  description: string | null;
  technician: string | null;
  cost: number | null;
  upcoming: boolean;
}

/** Today's calendar day in Seattle, YYYY-MM-DD. */
export function today(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

/** service_date is a plain day with no time, so it is never moved between time zones. */
function dayLabel(day: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

export function toMaintenanceRecord(row: MaintenanceRow, vessels: ClientVessel[], now = new Date()): MaintenanceRecord {
  const day = row.service_date.slice(0, 10);
  const cost = row.cost === null || row.cost === "" ? NaN : Number(row.cost);
  return {
    id: row.id,
    vesselId: row.yacht_id,
    vesselName: vessels.find((v) => v.id === row.yacht_id)?.name ?? null,
    day,
    date: dayLabel(day, { month: "short", day: "numeric", year: "numeric" }),
    month: dayLabel(day, { month: "long", year: "numeric" }),
    category: CATEGORY_LABELS[row.category ?? ""] ?? "Other",
    title: row.title,
    description: row.description,
    technician: row.technician,
    cost: Number.isFinite(cost) ? cost : null,
    upcoming: day >= today(now),
  };
}

export function money(value: number | null): string {
  return value === null ? "Not on file" : value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** This year's work that has already happened: the known costs, and how many records have none. */
export interface Spent {
  /** Null when no cost is known. */
  total: number | null;
  withoutCost: number;
}

export function spentThisYear(records: MaintenanceRecord[], now = new Date()): Spent {
  const year = today(now).slice(0, 4);
  const done = records.filter((r) => !r.upcoming && r.day.startsWith(year));
  const known = done.flatMap((r) => (r.cost === null ? [] : [r.cost]));
  return { total: known.length ? known.reduce((sum, cost) => sum + cost, 0) : null, withoutCost: done.length - known.length };
}

export function nextAppointment(records: MaintenanceRecord[]): string | null {
  const next = records.filter((r) => r.upcoming).sort((a, b) => a.day.localeCompare(b.day))[0];
  return next ? dayLabel(next.day, { month: "short", day: "numeric" }) : null;
}

/* ───── Agreements and activity ───── */

/** Which boat each agreement belongs to, by envelope id. */
export type AgreementBoats = Record<string, string>;

export interface AgreementLine {
  id: string;
  title: string;
  state: "sign" | "signed" | "completed";
  label: string;
  documentIds: string[];
}

export interface ActivityRow {
  id: string;
  yacht_id: string | null;
  action: string;
  created_at: string | null;
}

export interface Activity {
  title: string;
  detail: string;
  dotColor: string;
  href: string | null;
}

/** Newest first, from the activity log, filed documents and agreements. Nothing without a real date. */
export function recentActivity(
  rows: ActivityRow[],
  documents: ClientDocument[],
  envelopes: PortalEnvelope[],
  vessels: ClientVessel[],
  limit = 5,
): Activity[] {
  const nameOf = (id: string | null) => vessels.find((v) => v.id === id)?.name ?? null;
  const items: { at: string | null | undefined; title: string; about: string | null; dotColor: string; href: string | null }[] = [
    ...rows.map((r) => ({
      at: r.created_at,
      title: r.action,
      about: nameOf(r.yacht_id),
      dotColor: "bg-emerald-400",
      href: nameOf(r.yacht_id) ? `/portal/my-yachts/${r.yacht_id}` : null,
    })),
    ...documents.map((d) => ({
      at: d.createdAt,
      title: isPhoto(d) ? "Photo added" : `${d.title} added to Documents`,
      about: nameOf(d.vesselId),
      dotColor: "bg-blue-400",
      href: `/portal/documents?vessel=${d.vesselId}`,
    })),
    ...envelopes.flatMap((e) => [
      { at: e.sentAt, title: `${e.title} sent for signature`, about: null, dotColor: "bg-gold", href: "/portal/contracts" },
      { at: e.status === "completed" ? e.completedAt : null, title: `${e.title} completed`, about: null, dotColor: "bg-emerald-400", href: "/portal/contracts" },
    ]),
  ];
  return items
    .filter((item) => !Number.isNaN(Date.parse(item.at ?? "")))
    .sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!))
    .slice(0, limit)
    .map(({ at, title, about, dotColor, href }) => ({ title, detail: [about, shortDate(at)].filter(Boolean).join(" · "), dotColor, href }));
}
