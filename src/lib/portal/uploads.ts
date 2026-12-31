// What a client may send in from the portal, and where it goes. Pure logic.
import { canSeeAgreements, isOwnerOnlyFolder, safeDownloadName, type ClientFolder, type PersonRole } from "./access";

export const UPLOAD_KINDS = {
  photos: { label: "Photos", folder: "marketing_assets", photosOnly: true },
  service: { label: "Service records", folder: "survey_mechanical", photosOnly: false },
  survey: { label: "Survey", folder: "survey_mechanical", photosOnly: false },
  registration: { label: "Registration or title", folder: "offers_closing", photosOnly: false },
} as const satisfies Record<string, { label: string; folder: ClientFolder; photosOnly: boolean }>;

export type UploadKind = keyof typeof UPLOAD_KINDS;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Files clients can have on one boat at a time. */
export const MAX_CLIENT_FILES = 200;
export const UPLOAD_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif";

export function isUploadKind(value: unknown): value is UploadKind {
  return typeof value === "string" && Object.hasOwn(UPLOAD_KINDS, value);
}

/** The kinds this person may send. Registration and title go in a folder only owners see. */
export function uploadKindsFor(role: PersonRole): UploadKind[] {
  if (role === "member") return [];
  return (Object.keys(UPLOAD_KINDS) as UploadKind[]).filter((k) => canSeeAgreements(role) || !isOwnerOnlyFolder(UPLOAD_KINDS[k].folder));
}

/** The file's real type from its first bytes. Its name and claimed type are never trusted. */
export function sniffType(bytes: Uint8Array): { type: string; ext: string } | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 5) === "%PDF-") return { type: "application/pdf", ext: "pdf" };
  if (starts(0xff, 0xd8, 0xff)) return { type: "image/jpeg", ext: "jpg" };
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: "image/png", ext: "png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { type: "image/webp", ext: "webp" };
  if (ascii(4, 8) === "ftyp" && ["heic", "heix", "hevc", "mif1", "msf1", "heim", "heis"].includes(ascii(8, 12))) return { type: "image/heic", ext: "heic" };
  return null;
}

/** The client's own file name, made safe, with the ending that matches the real type. */
export function uploadName(raw: string, ext: string): string {
  const base = safeDownloadName(raw).replace(/\.[a-z0-9]{1,5}$/i, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return (base && base !== "document" ? base : "Upload") + "." + ext;
}

export const UPLOAD_ERRORS: Record<string, string> = {
  too_big: "That file is over 20 MB. Please send a smaller one.",
  empty: "That file is empty.",
  wrong_type: "Please send a PDF or a photo.",
  photos_only: "Please send photos here. Choose another kind for a PDF.",
  not_allowed: "You can't send this kind of file for this boat.",
  full: "This boat has reached its file limit. Please email Gray Yachts.",
  too_many: "That's a lot of files at once. Please try again in an hour.",
};
export const uploadErrorText = (code: string | undefined) => UPLOAD_ERRORS[code ?? ""] ?? "That didn't go through. Please try again.";
