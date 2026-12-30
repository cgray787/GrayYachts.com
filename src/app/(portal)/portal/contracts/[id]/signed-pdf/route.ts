import { downloadForUser, graySignSession } from "@/lib/graysign/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await graySignSession();
  if (!session) return new Response("Not found", { status: 404 });
  const query = new URL(request.url).searchParams;
  return downloadForUser(session.api, session.client, (await params).id, "pdf", query.get("doc"), query.get("view") === "1");
}
