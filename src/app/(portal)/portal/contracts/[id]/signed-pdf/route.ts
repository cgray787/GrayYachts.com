import { downloadForUser, graySignSession } from "@/lib/graysign/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await graySignSession();
  if (!session) return new Response("Not found", { status: 404 });
  const doc = new URL(request.url).searchParams.get("doc");
  return downloadForUser(session.api, session.userId, (await params).id, "pdf", doc);
}
