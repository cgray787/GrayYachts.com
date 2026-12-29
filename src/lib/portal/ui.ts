// Client-side view model helpers for the Phase 1 seller documents page.
// Pure functions so the UI rules are unit tested without a DOM.

import type { ClientFolder, ClientVessel, FolderGroup, PersonRole } from "./access";

export const ROLE_LABELS: Record<PersonRole, string> = {
  owner: "Owner",
  co_owner: "Co-owner",
  spouse: "Spouse",
  captain: "Captain",
  member: "Member",
};

export function roleLabel(role: string | null | undefined): string {
  return (ROLE_LABELS as Record<string, string>)[role ?? ""] ?? "Member";
}

const TYPE_LABELS: Record<string, string> = {
  motor_yacht: "Motor Yacht",
  sailing_yacht: "Sailing Yacht",
  catamaran: "Catamaran",
  sportfisher: "Sportfisher",
  trawler: "Trawler",
  other: "Yacht",
};

const STATUS_LABELS: Record<string, string> = {
  for_sale: "Listed for sale",
  sold: "Sold",
  active: "Active",
  in_marina: "In marina",
  maintenance: "Maintenance",
};

export function vesselSpec(v: Pick<ClientVessel, "year" | "manufacturer" | "model" | "type" | "lengthM">): string {
  const parts: string[] = [];
  const make = [v.year ? String(v.year) : "", v.manufacturer ?? "", v.model ?? ""].filter(Boolean).join(" ");
  if (make) parts.push(make);
  else if (v.type) parts.push(TYPE_LABELS[v.type] ?? "Yacht");
  if (v.lengthM) parts.push(Math.round(v.lengthM * 3.28084) + " ft");
  return parts.join(" · ");
}

export function statusLabel(status: string | null | undefined): string | null {
  if (!status) return null;
  return STATUS_LABELS[status] ?? null;
}

export function peopleLabel(count: number): string {
  return count === 1 ? "1 person has access" : count + " people have access";
}

export function fileSizeLabel(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

export function fileKindLabel(fileType: string | null | undefined, fileName: string): string {
  const ext = fileName.includes(".") ? fileName.split(".").pop()!.toUpperCase() : "";
  if (fileType === "application/pdf") return "PDF";
  if (fileType?.startsWith("image/")) return "Image";
  if (fileType?.includes("zip")) return "ZIP";
  return ext || "File";
}

export function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
}

export function countDocuments(folders: FolderGroup[]): number {
  return folders.reduce((n, f) => n + f.documents.length, 0);
}

export function countLabel(count: number): string {
  return count === 1 ? "1 document" : count + " documents";
}

/** Pick the vessel to show: the requested one if accessible, else the first. */
export function pickVessel(vessels: ClientVessel[], requested: string | null | undefined): ClientVessel | null {
  if (vessels.length === 0) return null;
  return vessels.find((v) => v.id === requested) ?? vessels[0];
}

export type { ClientFolder };
