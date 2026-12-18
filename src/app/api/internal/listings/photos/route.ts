import { NextResponse } from "next/server";
import { verifyListingSyncAuth } from "@/lib/internal-listing-auth";
import { photoBucket } from "@/lib/yacht-photo-store";

export const dynamic = "force-dynamic";

const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const PUBLIC_ORIGIN = "https://grayyachts.com";

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

function sanitizeSlug(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "uploads";
}

function normalizeMime(raw: string | null | undefined): string | null {
  const base = (raw ?? "").split(";")[0]?.trim().toLowerCase();
  if (!base || !MIME_TO_EXT[base]) return null;
  return base === "image/jpg" ? "image/jpeg" : base;
}

export async function POST(request: Request) {
  const auth = await verifyListingSyncAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  const reqUrl = new URL(request.url);
  const contentTypeHeader = (request.headers.get("content-type") ?? "").toLowerCase();

  let slug = sanitizeSlug(
    reqUrl.searchParams.get("slug") ?? request.headers.get("x-listing-slug")
  );
  let mime: string | null = null;
  let bytes: ArrayBuffer;

  try {
    if (contentTypeHeader.includes("multipart/form-data")) {
      const form = await request.formData();
      const formSlug = form.get("slug");
      if (typeof formSlug === "string" && formSlug.trim()) {
        slug = sanitizeSlug(formSlug);
      }
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return NextResponse.json(
          { ok: false, error: "Multipart upload requires a 'file' field." },
          { status: 400 }
        );
      }
      mime = normalizeMime(file.type);
      bytes = await file.arrayBuffer();
    } else {
      mime = normalizeMime(contentTypeHeader);
      bytes = await request.arrayBuffer();
    }
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read upload body." }, { status: 400 });
  }

  if (!mime) {
    return NextResponse.json(
      { ok: false, error: "Unsupported image type. Allowed: jpeg, png, webp, gif, avif." },
      { status: 415 }
    );
  }
  if (bytes.byteLength === 0) {
    return NextResponse.json({ ok: false, error: "Empty image upload." }, { status: 400 });
  }
  if (bytes.byteLength > MAX_PHOTO_BYTES) {
    return NextResponse.json(
      { ok: false, error: "Image exceeds 12 MB limit." },
      { status: 413 }
    );
  }

  const ext = MIME_TO_EXT[mime];
  const unique = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  const r2Key = `listings/${slug}/${Date.now()}-${unique}.${ext}`;

  try {
    const bucket = await photoBucket();
    await bucket.put(r2Key, bytes, { httpMetadata: { contentType: mime } });
  } catch (err) {
    console.error(
      "[internal/listings/photos] R2 put failed:",
      err instanceof Error ? err.message : "unknown error"
    );
    return NextResponse.json({ ok: false, error: "Photo storage unavailable." }, { status: 503 });
  }

  const path = `/api/listings/photos/${r2Key}`;
  return NextResponse.json(
    {
      ok: true,
      r2_key: r2Key,
      path,
      url: `${PUBLIC_ORIGIN}${path}`,
      contentType: mime,
      bytes: bytes.byteLength,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}
