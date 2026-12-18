import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { verifyListingSyncAuth } from "@/lib/internal-listing-auth";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,120}$/;

type RevalidateBody = {
  slug?: string;
  slugs?: string[];
};

export async function POST(request: Request) {
  const auth = await verifyListingSyncAuth(request, { allowRevalidateHeader: true });
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  let body: RevalidateBody = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text) as RevalidateBody;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const paths = new Set<string>(["/fleet"]);
  const candidates: string[] = [];
  if (typeof body.slug === "string") candidates.push(body.slug);
  if (Array.isArray(body.slugs)) {
    for (const s of body.slugs) {
      if (typeof s === "string") candidates.push(s);
    }
  }

  for (const raw of candidates) {
    const clean = raw.trim().toLowerCase();
    if (!clean) continue;
    if (!SLUG_RE.test(clean)) {
      return NextResponse.json({ ok: false, error: "Invalid listing slug." }, { status: 400 });
    }
    paths.add(`/fleet/${clean}`);
  }

  for (const path of paths) {
    revalidatePath(path);
  }

  return NextResponse.json(
    { ok: true, revalidated: Array.from(paths) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
