// Server-only client for GraySign, Gray Yachts' in-house e-signature service.
// Never import this from a "use client" file: it reads the API token.
//
// Off switch: with GRAYSIGN_API_URL or GRAYSIGN_API_TOKEN unset, getGraySign()
// returns null and the portal shows nothing new.
//
// Scoping rule: every call takes the signed-in client's auth user id, read from
// supabase.auth.getUser() on the server. An id or email from a URL or request
// body is never used to decide whose envelopes are returned.
//
// The /portal/* endpoints below are a PROPOSED shape; see docs/graysign-portal.md.

import { createClient } from "@/lib/supabase/server";

export interface PortalEnvelope {
  id: string;
  title: string;
  /** GraySign envelope status, e.g. "sent", "partially_signed", "completed". */
  status: string;
  senderName?: string;
  sentAt?: string;
  completedAt?: string;
  /** This client's own recipient status: pending | invited | viewed | signed | declined. */
  recipientStatus: string;
  certificateAvailable: boolean;
  documents: { id: string; name: string }[];
}

/** What the portal needs from GraySign. `profileId` is always the auth user id. */
export interface GraySignPortalApi {
  listEnvelopes(profileId: string): Promise<PortalEnvelope[]>;
  /** Returns GraySign's own signing page URL with the one-time token in the fragment. */
  createSigningLink(profileId: string, envelopeId: string): Promise<string>;
  downloadSignedPdf(profileId: string, envelopeId: string, documentId: string): Promise<Response>;
  downloadCertificate(profileId: string, envelopeId: string): Promise<Response>;
}

export class GraySignError extends Error {
  constructor(public status: number) {
    // Deliberately no response body: it could quote a link or a token.
    super(`GraySign request failed (${status})`);
  }
}

type Env = Record<string, string | undefined>;

export function isGraySignEnabled(env: Env = process.env): boolean {
  return Boolean(env.GRAYSIGN_API_URL && env.GRAYSIGN_API_TOKEN);
}

export function getGraySign(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch
): GraySignPortalApi | null {
  const base = env.GRAYSIGN_API_URL?.replace(/\/+$/, "");
  const token = env.GRAYSIGN_API_TOKEN;
  if (!base || !token) return null;

  async function call(method: string, path: string, profileId: string, body?: unknown) {
    const url = new URL(`${base}/api/v1/portal${path}`);
    if (method === "GET") url.searchParams.set("profileId", profileId);
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new GraySignError(res.status);
    return res;
  }
  const seg = encodeURIComponent;

  return {
    async listEnvelopes(profileId) {
      const res = await call("GET", "/envelopes", profileId);
      const data = (await res.json()) as { envelopes?: PortalEnvelope[] };
      return data.envelopes ?? [];
    },
    async createSigningLink(profileId, envelopeId) {
      const res = await call("POST", `/envelopes/${seg(envelopeId)}/signing-link`, profileId, {
        profileId,
      });
      return ((await res.json()) as { url: string }).url;
    },
    downloadSignedPdf(profileId, envelopeId, documentId) {
      return call("GET", `/envelopes/${seg(envelopeId)}/documents/${seg(documentId)}/executed`, profileId);
    },
    downloadCertificate(profileId, envelopeId) {
      return call("GET", `/envelopes/${seg(envelopeId)}/certificate`, profileId);
    },
  };
}

/* ───── Portal logic (takes the api so tests can pass a mock) ───── */

const OPEN_STATUSES = new Set(["sent", "delivered", "viewed", "partially_signed"]);

export function splitEnvelopes(envelopes: PortalEnvelope[]) {
  return {
    waiting: envelopes.filter(
      (e) => OPEN_STATUSES.has(e.status) && (e.recipientStatus === "invited" || e.recipientStatus === "viewed")
    ),
    completed: envelopes.filter((e) => e.status === "completed"),
  };
}

const notFound = () => new Response("Not found", { status: 404 });

/** The user's own envelope, or undefined. This is the ownership check. */
async function ownEnvelope(api: GraySignPortalApi, userId: string, envelopeId: string) {
  return (await api.listEnvelopes(userId)).find((e) => e.id === envelopeId);
}

/** Mint a signing link for the user and redirect to GraySign's signing page. */
export async function signRedirect(api: GraySignPortalApi, userId: string, envelopeId: string) {
  try {
    const envelope = await ownEnvelope(api, userId, envelopeId);
    if (!envelope || !splitEnvelopes([envelope]).waiting.length) return notFound();

    const link = new URL(await api.createSigningLink(userId, envelopeId));
    // The token must travel in the fragment only: a query string would reach
    // servers, access logs and Referer headers.
    if (link.protocol !== "https:" || link.search || link.hash.length < 2) {
      return new Response("Signing is unavailable right now.", { status: 502 });
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: link.toString(),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    return new Response("Signing is unavailable right now.", { status: 502 });
  }
}

/** Stream the signed PDF (kind "pdf") or the certificate of completion. */
export async function downloadForUser(
  api: GraySignPortalApi,
  userId: string,
  envelopeId: string,
  kind: "pdf" | "certificate",
  documentId?: string | null
) {
  try {
    const envelope = await ownEnvelope(api, userId, envelopeId);
    if (!envelope || envelope.status !== "completed") return notFound();

    let upstream: Response;
    let filename: string;
    if (kind === "certificate") {
      upstream = await api.downloadCertificate(userId, envelopeId);
      filename = `${envelope.title} - certificate`;
    } else {
      // A document id from the URL only selects among this envelope's own documents.
      const doc = documentId
        ? envelope.documents.find((d) => d.id === documentId)
        : envelope.documents[0];
      if (!doc) return notFound();
      upstream = await api.downloadSignedPdf(userId, envelopeId, doc.id);
      filename = `${doc.name.replace(/\.pdf$/i, "")} - signed`;
    }
    const safe = filename.replace(/[^\w .()-]+/g, "_").slice(0, 120);
    return new Response(upstream.body, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${safe}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
}

/* ───── Session glue ───── */

/** The integration plus the signed-in user's id, or null when off or signed out. */
export async function graySignSession(): Promise<{ api: GraySignPortalApi; userId: string } | null> {
  const api = getGraySign();
  if (!api) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return data.user ? { api, userId: data.user.id } : null;
  } catch {
    return null;
  }
}

/** For the dashboard card. 0 when off, signed out, or GraySign is unreachable. */
export async function countWaitingForSignature(): Promise<number> {
  const session = await graySignSession();
  if (!session) return 0;
  try {
    return splitEnvelopes(await session.api.listEnvelopes(session.userId)).waiting.length;
  } catch {
    return 0;
  }
}
