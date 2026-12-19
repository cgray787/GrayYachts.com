// Server-only client for GraySign, Gray Yachts' in-house e-signature service.
// Never import this from a "use client" file: it reads the API token.
//
// Off switch: with GRAYSIGN_API_URL or GRAYSIGN_API_TOKEN unset, getGraySign()
// returns null and the portal shows nothing new.
//
// Scoping rule: every call takes the signed-in client's auth user id and
// verified auth email, both read from supabase.auth.getUser() on the server.
// An id or email from a URL, a request body or the editable profiles table is
// never used to decide whose envelopes are returned. GraySign matches a
// recipient only when both the id and the email are that recipient's.
//
// The four /portal/* routes and the service sign-in are GraySign's own; see
// docs/graysign-portal.md.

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

/** The signed-in client: auth user id and verified auth email, from supabase.auth.getUser() only. */
export interface PortalClient {
  id: string;
  email: string;
}

/** What the portal needs from GraySign. */
export interface GraySignPortalApi {
  listEnvelopes(client: PortalClient): Promise<PortalEnvelope[]>;
  /** Returns GraySign's own signing page URL with the one-time token in the fragment. */
  createSigningLink(client: PortalClient, envelopeId: string): Promise<string>;
  downloadSignedPdf(client: PortalClient, envelopeId: string, documentId: string): Promise<Response>;
  downloadCertificate(client: PortalClient, envelopeId: string): Promise<Response>;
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

/** Deadlines in ms. Each one covers the whole exchange: headers and the full body. */
export interface GraySignTimeouts {
  /** JSON calls: the envelope list and the signing link. */
  json: number;
  /** PDF downloads: the signed document and the certificate. */
  download: number;
}

export const DEFAULT_TIMEOUTS: GraySignTimeouts = { json: 10_000, download: 60_000 };

/**
 * Run `work` under one deadline. When it passes, the request is aborted and
 * the promise rejects with GraySignError(504), even if `work` ignores the
 * signal (a stalled body read). The timer is always cleared.
 */
async function withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first so the 504 wins the race over the abort error.
      reject(new GraySignError(504));
      controller.abort();
    }, ms);
  });
  const running = work(controller.signal);
  running.catch(() => {}); // Its late abort error after a timeout is not unhandled.
  try {
    return await Promise.race([running, expired]);
  } finally {
    clearTimeout(timer);
  }
}

export function getGraySign(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
  timeouts: GraySignTimeouts = DEFAULT_TIMEOUTS
): GraySignPortalApi | null {
  const base = env.GRAYSIGN_API_URL?.replace(/\/+$/, "");
  const token = env.GRAYSIGN_API_TOKEN;
  if (!base || !token) return null;

  // GET sends the client's id as ?profileId=, POST as { profileId }.
  async function request(method: "GET" | "POST", path: string, client: PortalClient, signal: AbortSignal) {
    const url = new URL(`${base}/api/v1/portal${path}`);
    if (method === "GET") url.searchParams.set("profileId", client.id);
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-GraySign-Acting-User-Id": client.id,
        "X-GraySign-Acting-User-Email": client.email,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      body: method === "POST" ? JSON.stringify({ profileId: client.id }) : undefined,
      cache: "no-store",
      signal,
    });
    if (!res.ok) throw new GraySignError(res.status);
    return res;
  }

  /** A JSON call: headers and the parsed body inside the json deadline. */
  function callJson<T>(method: "GET" | "POST", path: string, client: PortalClient): Promise<T> {
    return withDeadline(timeouts.json, async (signal) => {
      const res = await request(method, path, client, signal);
      return (await res.json()) as T;
    });
  }

  /**
   * A PDF download, read in full inside the download deadline. The caller gets
   * a complete in-memory Response with its real Content-Length, never a stream
   * that could be cut off after the portal has answered 200.
   */
  function download(path: string, client: PortalClient): Promise<Response> {
    return withDeadline(timeouts.download, async (signal) => {
      const res = await request("GET", path, client, signal);
      const bytes = await res.arrayBuffer();
      return new Response(bytes, {
        headers: {
          "Content-Type": res.headers.get("Content-Type") ?? "application/pdf",
          "Content-Length": String(bytes.byteLength),
        },
      });
    });
  }
  const seg = encodeURIComponent;

  return {
    async listEnvelopes(client) {
      const data = await callJson<{ envelopes?: PortalEnvelope[] }>("GET", "/envelopes", client);
      return data.envelopes ?? [];
    },
    async createSigningLink(client, envelopeId) {
      return (await callJson<{ url: string }>("POST", `/envelopes/${seg(envelopeId)}/signing-link`, client)).url;
    },
    downloadSignedPdf(client, envelopeId, documentId) {
      return download(`/envelopes/${seg(envelopeId)}/documents/${seg(documentId)}/executed`, client);
    },
    downloadCertificate(client, envelopeId) {
      return download(`/envelopes/${seg(envelopeId)}/certificate`, client);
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
async function ownEnvelope(api: GraySignPortalApi, client: PortalClient, envelopeId: string) {
  return (await api.listEnvelopes(client)).find((e) => e.id === envelopeId);
}

/** https, or plain http to this machine only (a local GraySign during development). */
function isSafeLink(link: URL) {
  const local = link.hostname === "localhost" || link.hostname === "127.0.0.1";
  return link.protocol === "https:" || (link.protocol === "http:" && local);
}

/** Mint a signing link for the user and redirect to GraySign's signing page. */
export async function signRedirect(api: GraySignPortalApi, client: PortalClient, envelopeId: string) {
  try {
    const envelope = await ownEnvelope(api, client, envelopeId);
    if (!envelope || !splitEnvelopes([envelope]).waiting.length) return notFound();

    const link = new URL(await api.createSigningLink(client, envelopeId));
    // The token must travel in the fragment only: a query string would reach
    // servers, access logs and Referer headers.
    if (!isSafeLink(link) || link.search || link.hash.length < 2) {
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

/**
 * Serve the signed PDF (kind "pdf") or the certificate of completion. The file
 * is read in full before answering, so a 200 always carries the whole file
 * with its Content-Length; a GraySign timeout answers 504 instead.
 */
export async function downloadForUser(
  api: GraySignPortalApi,
  client: PortalClient,
  envelopeId: string,
  kind: "pdf" | "certificate",
  documentId?: string | null
) {
  try {
    const envelope = await ownEnvelope(api, client, envelopeId);
    if (!envelope || envelope.status !== "completed") return notFound();

    let upstream: Response;
    let filename: string;
    if (kind === "certificate") {
      upstream = await api.downloadCertificate(client, envelopeId);
      filename = `${envelope.title} - certificate`;
    } else {
      // A document id from the URL only selects among this envelope's own documents.
      const doc = documentId
        ? envelope.documents.find((d) => d.id === documentId)
        : envelope.documents[0];
      if (!doc) return notFound();
      upstream = await api.downloadSignedPdf(client, envelopeId, doc.id);
      filename = `${doc.name.replace(/\.pdf$/i, "")} - signed`;
    }
    const safe = filename.replace(/[^\w .()-]+/g, "_").slice(0, 120);
    // Already in memory for the real client; this also buffers a mock's stream.
    const bytes = await upstream.arrayBuffer();
    return new Response(bytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `attachment; filename="${safe}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof GraySignError && err.status === 504) {
      return new Response("The document is taking too long to load. Please try again.", {
        status: 504,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return notFound();
  }
}

/* ───── Session glue ───── */

/**
 * The integration plus the signed-in client, or null when off, signed out, or
 * the account has no confirmed email (GraySign matches on the email as well).
 */
export async function graySignSession(): Promise<{ api: GraySignPortalApi; client: PortalClient } | null> {
  const api = getGraySign();
  if (!api) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    const user = data.user;
    if (!user?.email || !user.email_confirmed_at) return null;
    return { api, client: { id: user.id, email: user.email } };
  } catch {
    return null;
  }
}

/** For the dashboard card. 0 when off, signed out, or GraySign is unreachable. */
export async function countWaitingForSignature(): Promise<number> {
  const session = await graySignSession();
  if (!session) return 0;
  try {
    return splitEnvelopes(await session.api.listEnvelopes(session.client)).waiting.length;
  } catch {
    return 0;
  }
}
