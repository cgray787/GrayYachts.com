import { NextResponse } from "next/server";
import { photoBucket } from "@/lib/yacht-photo-store";
import { BACKUP_PREFIX, REFUSED_PREFIX } from "@/lib/valuation-backup";

export const dynamic = "force-dynamic";

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

function inferImageContentType(key: string, stored?: string): string | null {
  const cleanStored = stored?.split(";")[0]?.trim().toLowerCase();
  if (cleanStored && cleanStored.startsWith("image/")) {
    return cleanStored;
  }
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIME[ext] ?? null;
}

function validatePhotoKey(segments: string[]): string | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  const cleaned: string[] = [];
  for (const seg of segments) {
    const s = seg.trim();
    if (!s || s === "." || s === ".." || s.includes("/") || s.includes("\\") || /[\x00-\x1f]/.test(s)) {
      return null;
    }
    cleaned.push(s);
  }
  const key = cleaned.join("/");
  const lowerKey = key.toLowerCase();
  // Never allow public reads from private inquiry records, lead backups or
  // view-count metrics stored in the same R2 bucket.
  if (lowerKey.startsWith("inquiries/") || lowerKey.startsWith("metrics/")) return null;
  if ([BACKUP_PREFIX, REFUSED_PREFIX].some((prefix) => `${lowerKey}/`.startsWith(prefix))) return null;
  return key;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ key: string[] }> }
) {
  const { key: segments } = await context.params;
  const r2Key = validatePhotoKey(segments);
  if (!r2Key) {
    return NextResponse.json({ ok: false, error: "Invalid photo key." }, { status: 400 });
  }

  try {
    const bucket = await photoBucket();
    const obj = await bucket.get(r2Key);
    if (!obj) {
      return NextResponse.json({ ok: false, error: "Photo not found." }, { status: 404 });
    }

    const contentType = inferImageContentType(r2Key, obj.httpMetadata?.contentType);
    if (!contentType) {
      return NextResponse.json({ ok: false, error: "Unsupported media type." }, { status: 415 });
    }

    const bytes = await obj.arrayBuffer();
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error(
      "[listings/photos] R2 fetch failed:",
      err instanceof Error ? err.message : "unknown error"
    );
    return NextResponse.json({ ok: false, error: "Photo storage unavailable." }, { status: 503 });
  }
}
