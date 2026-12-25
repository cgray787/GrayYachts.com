/**
 * Client for the public website's own Postgres, served by PostgREST on the
 * private VPS network.
 *
 * In production the Worker reaches it through the WEBSITE_DB_VPC binding, so
 * the database has no public address. WEBSITE_DB_URL is the local/test
 * override. Both need WEBSITE_DB_JWT, which maps to the narrow `gy_web_public`
 * role: it may read inventory and insert questions and booked calls. On
 * booked_calls it can read back `id` only, so that insert must ask for
 * `?select=id`. It has no direct access to valuation_leads; leads go through
 * two functions (see src/lib/valuation-store.ts).
 *
 * PostgREST serves tables at `/<table>`; there is no `/rest/v1` prefix.
 *
 * Only the public site uses this. The portal, marine-tech and staff pages stay
 * on Supabase (src/lib/supabase/*).
 */

import { getCloudflareContext } from "@opennextjs/cloudflare";

/** The host the VPC service resolves; it means nothing outside the binding. */
export const WEBSITE_DB_VPC_ORIGIN = "http://grayyachts-web-pgrst";

type VpcBinding = { fetch(input: string, init?: RequestInit): Promise<Response> };

/** `jwt` is a credential: never log this object. */
export type WebsiteDbConfig =
  | { kind: "vpc"; vpc: VpcBinding; baseUrl: string; jwt: string }
  | { kind: "url"; baseUrl: string; jwt: string };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isVpcBinding(value: unknown): value is VpcBinding {
  return Boolean(value) && typeof (value as { fetch?: unknown }).fetch === "function";
}

/** Null unless both halves (a way in and a JWT) are present. Never throws. */
export async function getWebsiteDbConfig(): Promise<WebsiteDbConfig | null> {
  try {
    // Not `{ async: true }`: outside a Worker that starts wrangler's platform
    // proxy, which would slow down or hang stores that only need Supabase. In
    // the Worker the context is always already set.
    const env = (await getCloudflareContext()).env as unknown as Record<string, unknown> | undefined;
    const vpc = env?.WEBSITE_DB_VPC;
    const jwt = text(env?.WEBSITE_DB_JWT);
    if (isVpcBinding(vpc) && jwt) {
      return { kind: "vpc", vpc, baseUrl: WEBSITE_DB_VPC_ORIGIN, jwt };
    }
  } catch {
    // Outside the Cloudflare context (local dev / tests).
  }

  const baseUrl = text(process.env.WEBSITE_DB_URL).replace(/\/+$/, "");
  const jwt = text(process.env.WEBSITE_DB_JWT);
  return baseUrl && jwt ? { kind: "url", baseUrl, jwt } : null;
}

export async function isWebsiteDbConfigured(): Promise<boolean> {
  return (await getWebsiteDbConfig()) !== null;
}

/**
 * `path` starts with a slash, e.g. `/gy_inventory?select=id`. Rejects like
 * fetch does, but never with an error that contains the JWT.
 */
export async function websiteDbFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const config = await getWebsiteDbConfig();
  if (!config) throw new Error("Website DB is not configured");

  const headers = new Headers(init.headers);
  try {
    headers.set("Authorization", `Bearer ${config.jwt}`);
  } catch {
    // The runtime's own error quotes the rejected header value, i.e. the JWT.
    throw new Error("WEBSITE_DB_JWT is not a valid header value");
  }

  const url = `${config.baseUrl}${path}`;
  try {
    return config.kind === "vpc"
      ? await config.vpc.fetch(url, { ...init, headers })
      : await fetch(url, { ...init, headers });
  } catch (err) {
    if (String(err).includes(config.jwt)) throw new Error("Website DB request failed");
    throw err;
  }
}
