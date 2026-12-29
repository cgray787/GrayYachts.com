// What the portal Home and Your Boat pages show, from real records only.
// Pure logic, no I/O, so every rule is unit tested.
import { splitEnvelopes, type PortalEnvelope } from "@/lib/graysign/server";
import type { ClientDocument, ClientVessel, FolderGroup } from "./access";

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** The boat's photos: client-safe images in its Marketing Assets folder. */
export function vesselPhotos(folders: FolderGroup[]): ClientDocument[] {
  return folders
    .filter((group) => group.folder === "marketing_assets")
    .flatMap((group) => group.documents)
    .filter((doc) => PHOTO_TYPES.has(doc.fileType ?? ""));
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

export type NextStep =
  | { kind: "sign"; envelopeId: string; title: string; more: number }
  | { kind: "details"; missing: string[] }
  | { kind: "unknown" }
  | { kind: "none" };

/**
 * The one thing to do next. `null` means that part could not be loaded: then
 * the answer is "unknown", never "nothing to do".
 */
export function nextStep(envelopes: PortalEnvelope[] | null, vessels: ClientVessel[] | null, selected: ClientVessel | null): NextStep {
  const waiting = splitEnvelopes(envelopes ?? []).waiting;
  if (waiting.length > 0) return { kind: "sign", envelopeId: waiting[0].id, title: waiting[0].title, more: waiting.length - 1 };
  if (envelopes === null || vessels === null) return { kind: "unknown" };
  const missing = selected ? missingDetails(selected) : [];
  return missing.length > 0 ? { kind: "details", missing } : { kind: "none" };
}
