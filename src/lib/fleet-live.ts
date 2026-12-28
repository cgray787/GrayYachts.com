import { cache } from "react";
import { createClient } from "@supabase/supabase-js";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { isHiddenSlug, vessels as staticVessels, type GalleryPhoto, type Vessel } from "@/lib/fleet";
import { isWebsiteDbConfigured, websiteDbFetch } from "@/lib/website-db";

export type GyInventoryStatus = "active" | "pending" | "sold" | "draft";

export interface GyInventoryRow {
  id: string;
  slug: string;
  fb_lead_id?: string | null;
  title?: string | null;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  vessel_name?: string | null;
  length_ft?: number | null;
  location?: string | null;
  price_usd?: number | null;
  engines?: string | null;
  description?: string | null;
  status: GyInventoryStatus;
  auto_publish_web: boolean;
  web_published_at?: string | null;
  first_listed_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface GyInventoryPhotoRow {
  id: string;
  inventory_id: string;
  r2_key?: string | null;
  url?: string | null;
  sort_order?: number | null;
  is_hero?: boolean | null;
  created_at?: string | null;
}

const FALLBACK_HERO_IMAGE = "/icon.png";

/** Total budget for one live fleet load: config lookup plus both queries. */
export const LIVE_FLEET_TIMEOUT_MS = 2500;

export function formatPriceUsd(priceUsd: number | null | undefined): string {
  if (typeof priceUsd !== "number" || !Number.isFinite(priceUsd) || priceUsd <= 0) {
    return "Price on Application";
  }
  return `$${Math.round(priceUsd).toLocaleString("en-US")}`;
}

export function formatLengthFt(lengthFt: number | null | undefined): string {
  if (typeof lengthFt !== "number" || !Number.isFinite(lengthFt) || lengthFt <= 0) {
    return "TBD";
  }
  const rounded = Math.round(lengthFt * 10) / 10;
  return `${rounded}'`;
}

export function resolveInventoryPhotoUrl(
  photo: Pick<GyInventoryPhotoRow, "url" | "r2_key">
): string | null {
  const url = photo.url?.trim();
  if (url && (/^https?:\/\//i.test(url) || url.startsWith("/"))) {
    return url;
  }
  const key = photo.r2_key?.trim().replace(/^\/+/, "");
  if (key && !key.includes("..") && !key.startsWith("inquiries/")) {
    return `/api/listings/photos/${key}`;
  }
  return null;
}

function combineMakeModel(make?: string | null, model?: string | null): string {
  const m = (make ?? "").trim();
  const mod = (model ?? "").trim();
  if (m && mod) {
    if (m.toLowerCase().includes(mod.toLowerCase())) return m;
    return `${m} ${mod}`;
  }
  return m || mod;
}

function sortPhotos(photos: GyInventoryPhotoRow[]): GyInventoryPhotoRow[] {
  return [...photos].sort((a, b) => {
    const heroDiff = Number(Boolean(b.is_hero)) - Number(Boolean(a.is_hero));
    if (heroDiff !== 0) return heroDiff;
    const orderDiff = (a.sort_order ?? 0) - (b.sort_order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return (a.created_at ?? "").localeCompare(b.created_at ?? "");
  });
}

/**
 * Maps a published gy_inventory row + its sorted photos into the Vessel shape
 * consumed by /fleet and /fleet/[slug]. When a static Vessel shares the same
 * slug, mutable fields (price, status, description, engines, new photos) are
 * overridden while preserving rich static fields (PDF brochure href, 3D tour,
 * walkthrough video, static gallery fallback).
 */
export function mapInventoryRowToVessel(
  row: GyInventoryRow,
  photos: GyInventoryPhotoRow[],
  staticMatch?: Vessel
): Vessel {
  const sorted = sortPhotos(photos);
  const resolvedUrls = sorted
    .map((p) => resolveInventoryPhotoUrl(p))
    .filter((u): u is string => Boolean(u));

  const makeModel = combineMakeModel(row.make, row.model);
  const cleanVesselName = row.vessel_name?.trim() || "";
  const cleanTitle = row.title?.trim() || "";
  const cleanLocation = row.location?.trim() || "";
  const cleanDescription = row.description?.trim() || undefined;
  const cleanEngines = row.engines?.trim() || undefined;

  if (staticMatch) {
    const hasPrice =
      typeof row.price_usd === "number" && Number.isFinite(row.price_usd) && row.price_usd > 0;
    const hasLength =
      typeof row.length_ft === "number" && Number.isFinite(row.length_ft) && row.length_ft > 0;

    const name = cleanVesselName || staticMatch.name;
    const gallery: GalleryPhoto[] =
      resolvedUrls.length > 0
        ? resolvedUrls.map((src, idx) => ({
            src,
            caption: idx === 0 ? name : `${name} — Photo ${idx + 1}`,
          }))
        : staticMatch.gallery;

    const badge =
      row.status === "pending"
        ? "SALE PENDING"
        : staticMatch.badge;

    return {
      ...staticMatch,
      name,
      slug: staticMatch.slug ?? row.slug,
      year: row.year && row.year > 1900 ? row.year : staticMatch.year,
      make: makeModel || staticMatch.make,
      length: hasLength ? formatLengthFt(row.length_ft) : staticMatch.length,
      location: cleanLocation || staticMatch.location,
      price: hasPrice ? formatPriceUsd(row.price_usd) : staticMatch.price,
      image: resolvedUrls[0] ?? staticMatch.image,
      gallery,
      badge,
      description: cleanDescription ?? staticMatch.description,
      engines: cleanEngines ?? staticMatch.engines,
      status: row.status,
    };
  }

  const name =
    cleanVesselName ||
    cleanTitle ||
    [row.year ? String(row.year) : "", makeModel].filter(Boolean).join(" ") ||
    row.slug;

  const gallery: GalleryPhoto[] = resolvedUrls.map((src, idx) => ({
    src,
    caption: idx === 0 ? name : `${name} — Photo ${idx + 1}`,
  }));

  return {
    name,
    slug: row.slug,
    year: row.year && row.year > 1900 ? row.year : new Date().getFullYear(),
    make: makeModel || "Yacht",
    length: formatLengthFt(row.length_ft),
    location: cleanLocation || "Pacific Northwest",
    price: formatPriceUsd(row.price_usd),
    image: resolvedUrls[0] ?? FALLBACK_HERO_IMAGE,
    gallery,
    badge: row.status === "pending" ? "SALE PENDING" : "NEW LISTING",
    description: cleanDescription,
    engines: cleanEngines,
    status: row.status,
  };
}

/**
 * Merges published gy_inventory rows with the static FLEET array by slug.
 * - Filters to auto_publish_web = true and status in ('active', 'pending').
 * - Brand-new Command Center listings appear first (newest published first).
 * - Static listings keep their existing order, with matching live rows
 *   overriding mutable fields while preserving PDFs, videos, and 3D tours.
 */
export function mergeFleet(
  baseVessels: Vessel[],
  liveRows: GyInventoryRow[],
  livePhotos: GyInventoryPhotoRow[]
): Vessel[] {
  const published = liveRows.filter(
    (r) =>
      Boolean(r.slug?.trim()) &&
      !isHiddenSlug(r.slug) &&
      r.auto_publish_web === true &&
      (r.status === "active" || r.status === "pending")
  );

  if (published.length === 0) return [...baseVessels];

  const photosByInventory = new Map<string, GyInventoryPhotoRow[]>();
  for (const photo of livePhotos) {
    const list = photosByInventory.get(photo.inventory_id) ?? [];
    list.push(photo);
    photosByInventory.set(photo.inventory_id, list);
  }

  const staticBySlug = new Map<string, Vessel>();
  for (const v of baseVessels) {
    if (v.slug) staticBySlug.set(v.slug.toLowerCase(), v);
  }

  const liveBySlug = new Map<string, GyInventoryRow>();
  const newRows: GyInventoryRow[] = [];

  for (const row of published) {
    const key = row.slug.trim().toLowerCase();
    liveBySlug.set(key, row);
    if (!staticBySlug.has(key)) {
      newRows.push(row);
    }
  }

  newRows.sort((a, b) => {
    const aTime = a.web_published_at || a.created_at || "";
    const bTime = b.web_published_at || b.created_at || "";
    return bTime.localeCompare(aTime);
  });

  const mappedNew = newRows.map((row) =>
    mapInventoryRowToVessel(row, photosByInventory.get(row.id) ?? [])
  );

  const mergedStatic = baseVessels.map((v) => {
    const key = v.slug?.toLowerCase();
    const match = key ? liveBySlug.get(key) : undefined;
    if (!match) return v;
    return mapInventoryRowToVessel(match, photosByInventory.get(match.id) ?? [], v);
  });

  return [...mappedNew, ...mergedStatic];
}

async function resolveSupabaseAdminConfig(): Promise<{ url: string; key: string } | null> {
  let url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  let key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key) {
    try {
      const { env } = await getCloudflareContext({ async: true });
      const record = env as unknown as Record<string, unknown>;
      if (!url && typeof record?.NEXT_PUBLIC_SUPABASE_URL === "string") {
        url = record.NEXT_PUBLIC_SUPABASE_URL.trim();
      }
      if (!key && typeof record?.SUPABASE_SERVICE_ROLE_KEY === "string") {
        key = record.SUPABASE_SERVICE_ROLE_KEY.trim();
      }
    } catch {
      // Outside Cloudflare context (local dev / tests)
    }
  }

  if (!url || !key) return null;
  return { url, key };
}

const INVENTORY_COLUMNS =
  "id, slug, fb_lead_id, title, year, make, model, vessel_name, length_ft, location, price_usd, engines, description, status, auto_publish_web, web_published_at, first_listed_at, created_at, updated_at";
const PHOTO_COLUMNS = "id, inventory_id, r2_key, url, sort_order, is_hero, created_at";

type QueryResult = { data: unknown[] | null; error: { message: string } | null };

/** The two fleet queries, against whichever database is configured. */
interface FleetSource {
  inventory(): Promise<QueryResult>;
  photos(inventoryIds: string[]): Promise<QueryResult>;
}

/** Reports every failure as `error`, as supabase-js does, instead of throwing. */
async function queryWebsiteDb(
  table: string,
  params: Record<string, string>,
  signal: AbortSignal
): Promise<QueryResult> {
  try {
    const res = await websiteDbFetch(`/${table}?${new URLSearchParams(params)}`, { signal });
    if (!res.ok) return { data: null, error: { message: `HTTP ${res.status}` } };
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return { data: null, error: { message: "unexpected response shape" } };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : "unknown error" } };
  }
}

function websiteDbSource(signal: AbortSignal): FleetSource {
  return {
    inventory: () =>
      queryWebsiteDb(
        "gy_inventory",
        {
          select: INVENTORY_COLUMNS.replace(/\s/g, ""),
          auto_publish_web: "eq.true",
          status: "in.(active,pending)",
          order: "web_published_at.desc.nullslast",
        },
        signal
      ),
    photos: (inventoryIds) =>
      queryWebsiteDb(
        "gy_inventory_photos",
        {
          select: PHOTO_COLUMNS.replace(/\s/g, ""),
          inventory_id: `in.(${inventoryIds.join(",")})`,
          order: "is_hero.desc,sort_order.asc",
        },
        signal
      ),
  };
}

function supabaseSource(cfg: { url: string; key: string }, signal: AbortSignal): FleetSource {
  const supabase = createClient(cfg.url, cfg.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    async inventory() {
      const { data, error } = await supabase
        .from("gy_inventory")
        .select(INVENTORY_COLUMNS)
        .eq("auto_publish_web", true)
        .in("status", ["active", "pending"])
        .order("web_published_at", { ascending: false, nullsFirst: false })
        .abortSignal(signal);
      return { data, error };
    },
    async photos(inventoryIds) {
      const { data, error } = await supabase
        .from("gy_inventory_photos")
        .select(PHOTO_COLUMNS)
        .in("inventory_id", inventoryIds)
        .order("is_hero", { ascending: false })
        .order("sort_order", { ascending: true })
        .abortSignal(signal);
      return { data, error };
    },
  };
}

/** Website DB when configured, otherwise the legacy Supabase project. */
async function resolveFleetSource(signal: AbortSignal): Promise<FleetSource | null> {
  if (await isWebsiteDbConfigured()) return websiteDbSource(signal);
  const cfg = await resolveSupabaseAdminConfig();
  return cfg ? supabaseSource(cfg, signal) : null;
}

async function loadLiveFleet(signal: AbortSignal): Promise<Vessel[]> {
  try {
    const source = await resolveFleetSource(signal);
    if (!source || signal.aborted) return [...staticVessels];

    const { data: rows, error: rowsError } = await source.inventory();

    // Past the deadline the caller already has the static fleet and the reason is logged.
    if (signal.aborted) return [...staticVessels];

    if (rowsError || !rows) {
      if (rowsError) {
        console.warn("[fleet-live] gy_inventory query failed; using static fleet:", rowsError.message);
      }
      return [...staticVessels];
    }

    const inventoryRows = rows as GyInventoryRow[];
    if (inventoryRows.length === 0) return [...staticVessels];

    const ids = inventoryRows.map((r) => r.id);
    const { data: photos, error: photosError } = await source.photos(ids);

    if (signal.aborted) return [...staticVessels];

    if (photosError) {
      console.warn("[fleet-live] gy_inventory_photos query failed; continuing without live photos:", photosError.message);
    }

    return mergeFleet(staticVessels, inventoryRows, (photos ?? []) as GyInventoryPhotoRow[]);
  } catch (err) {
    console.warn(
      "[fleet-live] unexpected error loading live fleet; falling back to static fleet:",
      err instanceof Error ? err.message : "unknown error"
    );
    return [...staticVessels];
  }
}

/**
 * Loads the live fleet (gy_inventory + gy_inventory_photos) from the Website DB,
 * or from Supabase when that is not configured, and merges it with the static
 * FLEET array. Always fail-soft: if neither database is configured, the query
 * fails, or the whole load takes longer than
 * LIVE_FLEET_TIMEOUT_MS, returns the static FLEET cleanly.
 *
 * The race guarantees the deadline (it also covers the config lookup, which
 * cannot be aborted); the signal closes the abandoned request. Next.js does not
 * dedupe a fetch that carries a signal, so cache() keeps a listing page's
 * metadata and body on one load per request.
 */
export const getLiveFleet = cache(async (): Promise<Vessel[]> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Vessel[]>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[fleet-live] no answer within ${LIVE_FLEET_TIMEOUT_MS}ms; using static fleet`);
      resolve([...staticVessels]);
      controller.abort();
    }, LIVE_FLEET_TIMEOUT_MS);
  });

  try {
    return await Promise.race([loadLiveFleet(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
});

export async function getLiveVessel(slug: string): Promise<Vessel | null> {
  const fleet = await getLiveFleet();
  return fleet.find((v) => v.slug === slug) ?? null;
}
