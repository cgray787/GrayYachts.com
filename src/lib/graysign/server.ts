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
// recipient only when the email is that recipient's and the recipient is
// linked to this account or to none (sent before the client had one).
//
// The four /portal/* routes and the service sign-in are GraySign's own; see
// docs/graysign-portal.md.

import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createClient } from "@/lib/supabase/server";
import { isPortalUserRemoved } from "@/lib/portal/removed-login";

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
  downloadSignedPdf(client: PortalClient, envelopeId: string, documentId: string): Promise<PdfFile>;
  downloadCertificate(client: PortalClient, envelopeId: string): Promise<PdfFile>;
}

/** A downloaded file, read in full exactly once. */
export interface PdfFile {
  bytes: Uint8Array;
}

export class GraySignError extends Error {
  constructor(public status: number) {
    // Deliberately no response body: it could quote a link or a token.
    super(`GraySign request failed (${status})`);
  }
}

/** The file GraySign sent is larger than MAX_DOWNLOAD_BYTES; nothing of it is served. */
export class GraySignFileTooLargeError extends GraySignError {
  constructor() {
    super(502);
    this.message = "GraySign file exceeds the download size limit";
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

/** Largest file the portal will relay: 30 MiB (GraySign caps uploads at 25 MB). Bounds Worker memory. */
export const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024;

/**
 * Read a response body into one buffer, never holding more than `max` bytes.
 * A declared Content-Length over the cap is refused before any byte is read;
 * an undeclared body is counted while reading and cancelled at the cap. An
 * abort (the deadline) also cancels the read.
 */
async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = res.headers.get("Content-Length");
  if (declared !== null && Number(declared) > max) {
    await res.body?.cancel().catch(() => {});
    throw new GraySignFileTooLargeError();
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        throw new GraySignFileTooLargeError();
      }
      chunks.push(value);
    }
    if (chunks.length === 1) return chunks[0];
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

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
  timeouts: GraySignTimeouts = DEFAULT_TIMEOUTS,
  maxDownloadBytes: number = MAX_DOWNLOAD_BYTES
): GraySignPortalApi | null {
  const base = env.GRAYSIGN_API_URL?.replace(/\/+$/, "");
  const token = env.GRAYSIGN_API_TOKEN;
  if (!base || !token) return null;

  // GET sends the client's id as ?profileId=, POST as { profileId }.
  async function request(method: "GET" | "POST", path: string, client: PortalClient, signal: AbortSignal) {
    const url = new URL(`${base}/api/v1/portal${path}`);
    if (method === "GET") url.searchParams.set("profileId", client.id);
    const res = await (await transport())(url, {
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
   * A PDF download, read in full (up to maxDownloadBytes) inside the download
   * deadline, so the portal never answers 200 with a stream that could be cut
   * off later.
   */
  function download(path: string, client: PortalClient): Promise<PdfFile> {
    return withDeadline(timeouts.download, async (signal) => {
      const res = await request("GET", path, client, signal);
      return { bytes: await readCapped(res, maxDownloadBytes, signal) };
    });
  }
  const seg = encodeURIComponent;

  /**
   * grayyachts-com and graysign-api are Workers on the same Cloudflare
   * account, and a plain fetch from one to the other's custom domain
   * (sign.grayyachts.com) does not arrive: the Command Center hit exactly
   * this (502 "could not be reached", fixed there with a service binding,
   * claude-os cbc7324). So every call goes through the GRAYSIGN_API service
   * binding (wrangler.jsonc) when the Worker has one. A caller-supplied
   * fetch (tests) is always used as given; without the binding (next dev,
   * vitest) the global fetch is used as before.
   */
  async function transport(): Promise<typeof fetch> {
    if (fetchImpl !== fetch) return fetchImpl;
    try {
      const { env } = await getCloudflareContext({ async: true });
      const service = (env as unknown as Record<string, unknown>).GRAYSIGN_API as { fetch?: unknown } | undefined;
      if (service && typeof service.fetch === "function") {
        const bound = service as { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
        return ((input: RequestInfo | URL, init?: RequestInit) => bound.fetch(input, init)) as typeof fetch;
      }
    } catch {
      // Not running on Cloudflare Workers: use the global fetch.
    }
    return fetchImpl;
  }

  return {
    async listEnvelopes(client) {
      const data = await callJson<{ envelopes?: PortalEnvelope[] } | null>("GET", "/envelopes", client);
      // An answer without a list is a failure, never "no contracts".
      if (!Array.isArray(data?.envelopes)) throw new GraySignError(502);
      return data.envelopes;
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
    // Signed by this client, still waiting on someone else. Shown so a
    // document does not vanish between the client's signature and the last one.
    signed: envelopes.filter((e) => OPEN_STATUSES.has(e.status) && e.recipientStatus === "signed"),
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
 * is read in full (once, by the client) before answering, so a 200 always
 * carries the whole file with its Content-Length. A GraySign timeout answers
 * 504 and a file over MAX_DOWNLOAD_BYTES answers 502, with no PDF headers.
 */
export async function downloadForUser(
  api: GraySignPortalApi,
  client: PortalClient,
  envelopeId: string,
  kind: "pdf" | "certificate",
  documentId?: string | null,
  /** Open it in the browser instead of saving it. */
  view = false
) {
  try {
    const envelope = await ownEnvelope(api, client, envelopeId);
    if (!envelope || envelope.status !== "completed") return notFound();

    let upstream: PdfFile;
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
    const { bytes } = upstream; // Already read by the client: not copied again.
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `${view ? "inline" : "attachment"}; filename="${safe}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof GraySignFileTooLargeError) {
      return new Response("This document is too large to download here. Please contact Gray Yachts.", {
        status: 502,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (err instanceof GraySignError && err.status === 504) {
      return new Response("The document is taking too long to load. Please try again.", {
        status: 504,
        headers: { "Cache-Control": "no-store" },
      });
    }
    // "Not found" only when GraySign said so. Any other failure says it failed.
    if (err instanceof GraySignError && (err.status === 404 || err.status === 409)) return notFound();
    return new Response("The document can't be loaded right now. Please try again in a few minutes.", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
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
    if (!user?.email || !user.email_confirmed_at || isPortalUserRemoved(user)) return null;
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
