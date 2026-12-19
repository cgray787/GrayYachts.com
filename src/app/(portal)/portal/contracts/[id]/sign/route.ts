import { graySignSession, signRedirect } from "@/lib/graysign/server";

export const dynamic = "force-dynamic";

// POST, not GET: minting a signing link changes state, and a GET could be
// prefetched. The envelope id in the path is checked against the signed-in
// user's own envelopes before anything is minted.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await graySignSession();
  if (!session) return new Response("Not found", { status: 404 });
  return signRedirect(session.api, session.client, (await params).id);
}
