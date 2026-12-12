"use client";

import { ScreenshotImport } from "@/components/yachts/screenshot-import";
import { useCatalogPhotoUpdates, repairPhoto } from "@/components/yachts/use-catalog-photo-updates";

import { useState, useCallback, useEffect, useRef, type DragEvent } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle,
  ChevronDown,
  ExternalLink,
  MapPin,
  ArrowUpDown,
  Ship,
  ShieldCheck,
  Link2,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  type YachtListing,
  type Winner,
  SLOTS_KEY,
  loadCatalog,
  saveCatalog,
  scrapeYachtFromUrl,
  listingFromScrapeResult,
  comparePrice,
  compareFieldWinner,
  validateListingUrl,
  isSameListing,
  friendlyScrapeError,
  displayYear,
  ScrapeError,
} from "@/lib/yacht-catalog";
import { YachtImage } from "@/components/yachts/yacht-image";
import { ToolShell } from "@/components/yachts/tool-shell";
import { CatalogStrip } from "@/components/yachts/catalog-strip";
import { CompareLeadCard } from "@/components/yachts/compare-lead-card";


/* ------------------------------------------------------------------ */
/*  Comparison helpers                                                 */
/* ------------------------------------------------------------------ */

interface SpecField {
  label: string;
  key: keyof YachtListing;
  numKey: keyof YachtListing;
  lowerIsBetter?: boolean;
  isLocation?: boolean;
}

const SPEC_FIELDS: SpecField[] = [
  { label: "Length", key: "length", numKey: "lengthNum" },
  { label: "Beam", key: "beam", numKey: "beamNum" },
  { label: "Max Speed", key: "maxSpeed", numKey: "maxSpeedNum" },
  { label: "Cabins", key: "cabins", numKey: "cabinsNum" },
  { label: "Range", key: "range", numKey: "rangeNum" },
  { label: "Engine", key: "engine", numKey: "engine" },
  { label: "Engine Hours", key: "engineHours", numKey: "engineHoursNum", lowerIsBetter: true },
  { label: "Location", key: "location", numKey: "location", isLocation: true },
];

/**
 * Maps a displayed spec row to the contract's estimatedFields keys. Most rows
 * are 1:1 with their numKey, but "Cabins" renders both cabins and guests in
 * one row, so either key being estimated marks the whole row.
 */
const ESTIMATE_KEYS: Partial<Record<string, string[]>> = {
  cabins: ["cabins", "guests"],
};

/** True when this field's value on this yacht was estimated, not read from the listing. */
function isEstimated(yacht: YachtListing, field: SpecField): boolean {
  const estimated = yacht.estimatedFields ?? [];
  const keys = ESTIMATE_KEYS[field.numKey as string] ?? [field.numKey as string, field.key as string];
  return keys.some(key => estimated.includes(key));
}

/** "Viking · Sportfisher · 2024", marking an estimated year/type with "(est.)". */
function builderSubtitle(yacht: YachtListing): string {
  const typeLabel = (yacht.estimatedFields ?? []).includes("type") ? `${yacht.type} (est.)` : yacht.type;
  const yearLabel = displayYear(yacht.year);
  const yearText = yearLabel && (yacht.estimatedFields ?? []).includes("year") ? `${yearLabel} (est.)` : yearLabel;
  return [yacht.builder, typeLabel, yearText].filter(Boolean).join(" · ");
}

/** A friendly per-slot error message, plus whether screenshots can recover it (C5). */
interface SlotError {
  message: string;
  recoverable: boolean;
}

/** Codes screenshot import can actually work around — a link the site itself refuses. */
const RECOVERABLE_CODES = new Set(["blocked", "login_wall", "upstream"]);


/**
 * Read-only spec row. Compare Yachts is a *reference* surface: every
 * value here is sourced from the live listing scrape, so we deliberately
 * don't allow clients (or anyone else) to mutate the displayed specs —
 * a typo here would silently propagate into shared comparisons.
 */
function SpecRow({
  label,
  value,
  winner,
  side,
  isLocation,
  estimated,
}: {
  label: string;
  value: string;
  winner?: Winner;
  side: "a" | "b";
  isLocation?: boolean;
  estimated?: boolean;
}) {
  const isWinner = winner === side;
  const isLoser = winner !== undefined && winner !== "tie" && winner !== side;

  return (
    <div className="flex items-center justify-between border-b border-border/50 py-2.5 last:border-b-0">
      <span className="text-xs text-text-secondary">{label}</span>
      <span
        className={cn(
          "text-sm font-medium",
          isLocation
            ? "text-gold"
            : isWinner
              ? "text-success"
              : isLoser
                ? "text-text-secondary/60"
                : "text-text-primary"
        )}
      >
        {isLocation && <MapPin className="mr-1 inline h-3 w-3" />}
        <span>{value}</span>
        {isWinner && !isLocation && (
          <span className="ml-1.5 text-[10px] text-success">&#9650;</span>
        )}
        {estimated && (
          <span
            className="ml-1.5 rounded-full bg-text-secondary/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-text-secondary"
            title="Not stated on the listing — estimated"
          >
            Estimate
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * Self-check banner shown above each ComparisonCard.
 * - When the server flagged issues, it shows the count + a click-to-expand
 *   list and asks the user to confirm.
 * - When the user has manually marked the card reviewed, it shows a green
 *   "safe to share" badge with an undo button.
 * Until a card is reviewed (or has zero flags), the user has an explicit
 * affordance to confirm — the whole point being to never accidentally hand
 * a hallucinated number to a client.
 */
function ReviewBanner({
  yacht,
  onMarkVerified,
}: {
  yacht: YachtListing;
  onMarkVerified: (next: boolean) => void;
}) {
  const flags = yacht.flags ?? [];
  const verified = yacht.verified === true;
  const [open, setOpen] = useState(false);

  if (verified) {
    return (
      <div className="flex items-center justify-between border-b border-success/30 bg-success/5 px-4 py-2">
        <div className="flex items-center gap-2 text-xs">
          <ShieldCheck className="h-4 w-4 text-success" />
          <span className="font-medium text-success">Reviewed by you</span>
          <span className="text-text-secondary">— safe to share</span>
        </div>
        <button
          onClick={() => onMarkVerified(false)}
          className="rounded px-2 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:bg-bg-primary hover:text-text-primary"
        >
          Unverify
        </button>
      </div>
    );
  }

  if (flags.length === 0) {
    return (
      <div className="flex items-center justify-between border-b border-border bg-bg-primary/40 px-4 py-2">
        <div className="flex items-center gap-2 text-xs text-text-secondary">
          <CheckCircle className="h-4 w-4 text-text-secondary" />
          <span>
            Confidence:{" "}
            <span className={cn(
              "font-semibold",
              yacht.confidence === "high" && "text-success",
              yacht.confidence === "medium" && "text-warning",
              yacht.confidence === "low" && "text-error",
            )}>
              {yacht.confidence ?? "medium"}
            </span>
            {" "}— confirm before sharing
          </span>
        </div>
        <button
          onClick={() => onMarkVerified(true)}
          className="rounded bg-gold/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-gold transition-colors hover:bg-gold/20"
        >
          Mark Reviewed
        </button>
      </div>
    );
  }

  return (
    <div className="border-b border-warning/30 bg-warning/5">
      <div className="flex items-center justify-between px-4 py-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-2 text-xs"
        >
          <AlertTriangle className="h-4 w-4 text-warning" />
          <span className="font-medium text-warning">
            Needs review — {flags.length} issue{flags.length === 1 ? "" : "s"}
          </span>
          <ChevronDown className={cn("h-3 w-3 text-warning transition-transform", open && "rotate-180")} />
        </button>
        <button
          onClick={() => onMarkVerified(true)}
          className="rounded bg-gold/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-gold transition-colors hover:bg-gold/20"
          title="Confirm the values are correct (or fix them above) before sharing"
        >
          Mark Reviewed
        </button>
      </div>
      {open && (
        <ul className="space-y-1 px-4 pb-3 text-[11px] text-warning/90">
          {flags.map((f, i) => (
            <li key={i} className="flex gap-2">
              <span className="text-warning">·</span>
              <span>{f}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Mobile Comparison Table                                            */
/* ------------------------------------------------------------------ */

function ComparisonTable({
  left,
  right,
}: {
  left: YachtListing;
  right: YachtListing;
}) {
  // Oriented left-vs-right, matching winnerColor's "a"/"b" sides below. A
  // "sold" price (0, "Sold") never wins — compareFieldWinner already treats
  // 0 as missing.
  const priceWinner = comparePrice(left.priceNum, right.priceNum);

  const winnerColor = (winner: Winner, side: "a" | "b") =>
    winner === side
      ? "text-success font-medium"
      : winner === "tie"
        ? "text-text-primary"
        : "text-text-secondary/60";

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-bg-card">
      {/* Yacht headers */}
      <div className="grid grid-cols-2 gap-px bg-border">
        {[left, right].map((yacht) => (
          <div key={yacht.id} className="bg-bg-card">
            <div className={cn("relative h-24 w-full bg-gradient-to-br", yacht.gradient)}>
              <YachtImage yacht={yacht} />
              <span className={cn("absolute left-2 top-2 z-10 rounded-full px-2 py-0.5 text-[10px] font-medium backdrop-blur-sm", yacht.sourceBadgeColor)}>
                {yacht.source}
              </span>
              {yacht.listingStatus === "sold" && (
                <span className="absolute right-2 top-2 z-10 rounded-full bg-error/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white backdrop-blur-sm">
                  Sold
                </span>
              )}
            </div>
            <div className="px-3 py-2">
              <p className="font-[family-name:var(--font-cormorant)] text-base font-light text-text-primary truncate">
                {yacht.name}
              </p>
              <p className="text-[11px] text-text-secondary truncate">
                {builderSubtitle(yacht)}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Spec table */}
      <table className="w-full table-fixed text-sm">
        <tbody>
          {/* Price row */}
          <tr className="border-t border-border">
            <td className="w-[38%] px-3 py-2.5 text-xs text-text-secondary">Price</td>
            <td className={cn("w-[31%] px-2 py-2.5 text-center truncate", winnerColor(priceWinner, "a"))}>
              {left.price}
            </td>
            <td className={cn("w-[31%] px-2 py-2.5 text-center truncate", winnerColor(priceWinner, "b"))}>
              {right.price}
            </td>
          </tr>

          {/* Spec rows */}
          {SPEC_FIELDS.map((field) => {
            const leftVal = String(left[field.key]);
            const rightVal = String(right[field.key]);
            const leftNum = typeof left[field.numKey] === "number" ? (left[field.numKey] as number) : 0;
            const rightNum = typeof right[field.numKey] === "number" ? (right[field.numKey] as number) : 0;
            const leftEstimated = isEstimated(left, field);
            const rightEstimated = isEstimated(right, field);

            const winner: Winner = field.isLocation ? "tie" : compareFieldWinner(leftNum, rightNum, {
              lowerIsBetter: field.lowerIsBetter,
              mineEstimated: leftEstimated,
              theirsEstimated: rightEstimated,
            });

            return (
              <tr key={field.label} className="border-t border-border/50">
                <td className="px-3 py-2.5 text-xs text-text-secondary">{field.label}</td>
                <td className={cn("px-2 py-2.5 text-center text-xs truncate", field.isLocation ? "text-gold" : winner !== "tie" ? winnerColor(winner, "a") : "text-text-primary")}>
                  {field.isLocation && <MapPin className="mr-0.5 inline h-3 w-3" />}
                  {leftVal}
                  {leftEstimated && <span className="ml-1 text-[9px] uppercase tracking-wide text-text-secondary">(est.)</span>}
                </td>
                <td className={cn("px-2 py-2.5 text-center text-xs truncate", field.isLocation ? "text-gold" : winner !== "tie" ? winnerColor(winner, "b") : "text-text-primary")}>
                  {field.isLocation && <MapPin className="mr-0.5 inline h-3 w-3" />}
                  {rightVal}
                  {rightEstimated && <span className="ml-1 text-[9px] uppercase tracking-wide text-text-secondary">(est.)</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Footer links */}
      <div className="flex border-t border-border">
        {[left, right].map((yacht) => (
          <a
            key={yacht.id}
            href={yacht.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex flex-1 items-center justify-center gap-1 py-3 text-[11px] text-gold transition-colors hover:text-gold-hover"
          >
            <ExternalLink className="h-3 w-3" />
            View Listing
          </a>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Comparison Card                                                    */
/* ------------------------------------------------------------------ */

function ComparisonCard({
  yacht,
  other,
  side,
  dragOver,
  onDragOver,
  onDragLeave,
  onDrop,
  onMarkVerified,
}: {
  yacht: YachtListing;
  other: YachtListing;
  side: "a" | "b";
  dragOver: boolean;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent) => void;
  onMarkVerified: (verified: boolean) => void;
}) {
  /* Relative to THIS card: "a" means this yacht is the cheaper one. The badge
     used to test `priceWinner === side`, but "b" means the *other* boat won —
     so the right-hand card rendered "(lower)" exactly when it lost, and both
     cards claimed the lower price at once. A sold listing's price is 0/"Sold"
     and never wins or loses — comparePrice already treats 0 as missing. */
  const priceVerdict = comparePrice(yacht.priceNum, other.priceNum);
  const thisYachtIsCheaper = priceVerdict === "a";

  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "overflow-hidden rounded-xl border-2 bg-bg-card transition-all",
        dragOver
          ? "border-gold shadow-lg shadow-gold/10 scale-[1.01]"
          : yacht.verified
            ? "border-success/40"
            : (yacht.flags?.length ?? 0) > 0
              ? "border-warning/40"
              : "border-border",
      )}
    >
      {/* Drop hint */}
      {dragOver && (
        <div className="bg-gold/10 px-4 py-2 text-center text-xs font-medium text-gold">
          Drop here to compare
        </div>
      )}

      {/* Self-check banner */}
      <ReviewBanner yacht={yacht} onMarkVerified={onMarkVerified} />

      {/* Yacht image / gradient fallback */}
      <div className={cn("relative h-44 w-full bg-gradient-to-br", yacht.gradient)}>
        <YachtImage yacht={yacht} />
        <span
          className={cn(
            "absolute left-4 top-4 z-10 rounded-full px-3 py-1 text-xs font-medium backdrop-blur-sm",
            yacht.sourceBadgeColor
          )}
        >
          {yacht.source}
        </span>
        {yacht.listingStatus === "sold" && (
          <span className="absolute right-4 top-4 z-10 rounded-full bg-error/90 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-white backdrop-blur-sm">
            Sold
          </span>
        )}
      </div>

      {/* Content */}
      <div className="p-6">
        <h2 className="font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary">
          {yacht.name}
        </h2>
        <p className="mt-1 text-sm text-text-secondary">
          {builderSubtitle(yacht)}
        </p>

        {/* Price */}
        <div className="mt-4 mb-6">
          <span
            className={cn(
              "text-3xl font-semibold",
              thisYachtIsCheaper
                ? "text-success"
                : priceVerdict === "tie"
                  ? "text-text-primary"
                  : "text-text-secondary/60"
            )}
          >
            {yacht.price}
          </span>
          <span className="ml-2 text-xs text-text-secondary">
            {yacht.listingStatus === "sold" ? "no longer for sale" : "asking price"}
            {thisYachtIsCheaper && (
              <span className="ml-1 text-success">(lower)</span>
            )}
          </span>
          {yacht.listingStatus === "sold" && yacht.lastAskingPrice && (
            <p className="mt-1 text-xs text-text-secondary">
              Last asking price: {yacht.lastAskingPrice}
            </p>
          )}
        </div>

        {/* Spec rows */}
        <div className="space-y-0">
          {SPEC_FIELDS.map((field) => {
            const val = String(yacht[field.key]);
            const myNum = typeof yacht[field.numKey] === "number" ? (yacht[field.numKey] as number) : 0;
            const otherNum = typeof other[field.numKey] === "number" ? (other[field.numKey] as number) : 0;
            const myEstimated = isEstimated(yacht, field);
            const otherEstimated = isEstimated(other, field);

            // Compare this card's value vs the other card's value, then
            // reorient the result ("a"/"b" of the raw compare) onto which
            // SIDE of the page this card actually renders on.
            const raw = field.isLocation ? "tie" : compareFieldWinner(myNum, otherNum, {
              lowerIsBetter: field.lowerIsBetter,
              mineEstimated: myEstimated,
              theirsEstimated: otherEstimated,
            });
            const winner: Winner = raw === "a" ? side : raw === "b" ? (side === "a" ? "b" : "a") : "tie";

            return (
              <SpecRow
                key={field.label}
                label={field.label}
                value={val}
                winner={winner}
                side={side}
                isLocation={field.isLocation}
                estimated={myEstimated}
              />
            );
          })}
        </div>

        {/* Footer */}
        <div className="mt-6 flex items-center justify-end border-t border-border pt-4">
          <a
            href={yacht.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-gold transition-colors hover:text-gold-hover"
          >
            <ExternalLink className="h-3 w-3" />
            View Listing
          </a>
        </div>
      </div>
    </div>
  );
}


/* ------------------------------------------------------------------ */
/*  Recently-added Yachts dropdown                                     */
/* ------------------------------------------------------------------ */

function RecentDropdown({
  catalog,
  onPick,
}: {
  catalog: YachtListing[];
  onPick: (yacht: YachtListing) => void;
}) {
  // Newest first — catalog appends new yachts at the end
  const recent = [...catalog].reverse().slice(0, 8);

  return (
    <div className="absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-lg border border-border bg-bg-card shadow-xl shadow-black/40">
      <div className="border-b border-border/60 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
        Recently Added
      </div>
      {recent.length === 0 ? (
        <div className="px-3 py-4 text-center text-xs text-text-secondary">
          No yachts in catalog yet.
        </div>
      ) : (
        <ul className="max-h-72 overflow-y-auto py-1">
          {recent.map((yacht) => (
            <li key={yacht.id}>
              <button
                type="button"
                onClick={() => onPick(yacht)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gold/5"
              >
                <div
                  className={cn(
                    "relative h-9 w-12 shrink-0 overflow-hidden rounded-md bg-gradient-to-br",
                    yacht.gradient
                  )}
                >
                  <YachtImage yacht={yacht} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text-primary">
                    {yacht.name}
                  </p>
                  <p className="truncate text-[11px] text-text-secondary">
                    {[yacht.builder, displayYear(yacht.year), yacht.price].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <span
                  className={cn(
                    "hidden shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium sm:inline-block",
                    yacht.sourceBadgeColor
                  )}
                >
                  {yacht.source}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main Page                                                          */
/* ------------------------------------------------------------------ */

export default function CompareYachtsPage() {
  const [catalog, setCatalog] = useState<YachtListing[]>(() => loadCatalog());
  useCatalogPhotoUpdates(setCatalog);
  const [leftId, setLeftId] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = JSON.parse(localStorage.getItem(SLOTS_KEY) || "{}");
        if (typeof saved.leftId === "string") return saved.leftId;
      } catch { /* ignore */ }
    }
    return catalog[0]?.id ?? "";
  });
  const [rightId, setRightId] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = JSON.parse(localStorage.getItem(SLOTS_KEY) || "{}");
        if (typeof saved.rightId === "string") return saved.rightId;
      } catch { /* ignore */ }
    }
    return catalog[1]?.id ?? "";
  });
  const [dragOverSlot, setDragOverSlot] = useState<"a" | "b" | null>(null);
  const [urlLeft, setUrlLeft] = useState("");
  const [urlRight, setUrlRight] = useState("");
  const [loadingLeft, setLoadingLeft] = useState(false);
  const [loadingRight, setLoadingRight] = useState(false);
  const [slotErrors, setSlotErrors] = useState<Partial<Record<"a" | "b", SlotError>>>({});
  const [scrapeError, setScrapeError] = useState<string | null>(null);
  const [openRecentSlot, setOpenRecentSlot] = useState<"a" | "b" | null>(null);
  const recentRefA = useRef<HTMLDivElement | null>(null);
  const recentRefB = useRef<HTMLDivElement | null>(null);
  // Belt-and-suspenders against double submission: React state updates are
  // async, so two Enter presses (or a drop + an Enter) in the same tick can
  // both read loadingLeft/loadingRight as false and both start a scrape. A
  // plain ref updates synchronously, so the second call always sees it.
  const inFlightRef = useRef<Record<"a" | "b", boolean>>({ a: false, b: false });
  // Mirrors urlLeft/urlRight synchronously (state updates are async) so the
  // same-boat-twice check can see what's in the OTHER box even before it has
  // been submitted — e.g. pasting the identical link into both fields then
  // clicking Compare once, which fires both loads in the same tick.
  const rawUrlRef = useRef<Record<"a" | "b", string>>({ a: "", b: "" });
  // Set when a link import fails in a way screenshots can recover from
  // (blocked / login_wall / upstream) — opens the screenshot importer with
  // the failed link prefilled. `nonce` forces the effect to re-fire even if
  // the same URL/side fails twice in a row.
  const [autoOpenImport, setAutoOpenImport] = useState<{ url: string; side: "a" | "b"; nonce: number } | null>(null);
  const autoOpenNonceRef = useRef(0);
  // Header-level catalog dropdown — quick read-only view of the catalog
  // anchored to the page title, so the user can pin LEFT/RIGHT without
  // scrolling. The full management UI lives at /catalog.

  // Close the Recent dropdown when clicking outside it
  useEffect(() => {
    if (!openRecentSlot) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const ref = openRecentSlot === "a" ? recentRefA.current : recentRefB.current;
      if (ref && !ref.contains(target)) setOpenRecentSlot(null);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [openRecentSlot]);

  // Persist catalog
  useEffect(() => {
    if (!saveCatalog(catalog)) setScrapeError("Your browser could not save this catalog. Free up browser storage to keep these yachts after closing the page.");
  }, [catalog]);

  // Persist slot selections
  useEffect(() => {
    try {
      localStorage.setItem(SLOTS_KEY, JSON.stringify({ leftId, rightId }));
    } catch { /* ignore */ }
  }, [leftId, rightId]);

  const leftYacht = catalog.find((y) => y.id === leftId);
  const rightYacht = catalog.find((y) => y.id === rightId);

  // Load a URL into a specific comparison slot and add to catalog
  const loadUrlToSlot = useCallback(
    async (
      url: string,
      slot: "a" | "b",
      setLoadingFn: (v: boolean) => void,
      setUrlFn: (v: string) => void
    ) => {
      const trimmed = url.trim();
      if (!trimmed) return;
      // Ref-based guard: state (loadingLeft/loadingRight) updates async, so
      // two Enter presses in the same tick both see "not loading" and both
      // fire a scrape. The ref is read-then-written synchronously here.
      if (inFlightRef.current[slot]) return;
      inFlightRef.current[slot] = true;

      const validated = validateListingUrl(trimmed);
      if (!validated.ok) {
        setSlotErrors(previous => ({ ...previous, [slot]: { message: validated.message, recoverable: false } }));
        inFlightRef.current[slot] = false;
        return;
      }

      // Never let a visitor compare a boat against itself. Two cases:
      // (1) the other slot already holds a resolved yacht with this link —
      //     catalog lookup catches that; (2) the other box has the SAME
      //     pasted text and hasn't resolved yet (the common "pasted the
      //     same link twice" case) — the raw-url ref, updated synchronously
      //     by both inputs' onChange, catches that one.
      const otherId = slot === "a" ? rightId : leftId;
      const otherYacht = catalog.find(y => y.id === otherId);
      const otherRawUrl = slot === "a" ? rawUrlRef.current.b : rawUrlRef.current.a;
      const clashesWithCatalog = otherYacht && isSameListing(otherYacht.url, validated.url);
      const clashesWithPendingInput = !otherYacht && otherRawUrl && isSameListing(otherRawUrl, validated.url);
      if (clashesWithCatalog || clashesWithPendingInput) {
        setSlotErrors(previous => ({ ...previous, [slot]: { message: "Pick two different boats.", recoverable: false } }));
        inFlightRef.current[slot] = false;
        return;
      }

      // A new request replaces this slot, not the saved catalog. Failed links
      // must never leave an unrelated yacht looking like the imported result.
      if (slot === "a") setLeftId(""); else setRightId("");
      setSlotErrors(previous => ({ ...previous, [slot]: undefined }));
      setLoadingFn(true);
      try {
        const existingMatch = catalog.find(y => isSameListing(y.url, validated.url));
        let yacht: YachtListing;
        const recoveredPhoto = existingMatch?.imageUrl
          ? await repairPhoto(existingMatch.url, existingMatch.imageUrl).catch(() => null) : null;
        if (existingMatch && recoveredPhoto) {
          yacht = { ...existingMatch, imageUrl: recoveredPhoto };
        } else {
          const imported = await scrapeYachtFromUrl(validated.url);
          yacht = existingMatch ? { ...imported, id: existingMatch.id } : imported;
          // Refresh broken old imports while preserving deliberate user edits.
          for (const field of existingMatch?.edited ?? []) {
            Object.assign(yacht, { [field]: existingMatch![field as keyof YachtListing] });
          }
          yacht.edited = existingMatch?.edited ?? [];
        }
        setCatalog(previous => {
          const match = previous.find(y => isSameListing(y.url, validated.url));
          const selectedId = match?.id ?? yacht.id;
          if (slot === "a") setLeftId(selectedId); else setRightId(selectedId);
          return match ? previous.map(y => y.id === match.id ? { ...yacht, id: match.id } : y) : [...previous, yacht];
        });
        setUrlFn("");
        rawUrlRef.current[slot] = "";
      } catch (err) {
        const code = err instanceof ScrapeError ? err.code : undefined;
        const message = err instanceof Error ? err.message : friendlyScrapeError("upstream");
        const recoverable = code !== undefined && RECOVERABLE_CODES.has(code);
        setSlotErrors(previous => ({ ...previous, [slot]: { message, recoverable } }));
        if (recoverable) {
          autoOpenNonceRef.current += 1;
          setAutoOpenImport({ url: validated.url, side: slot, nonce: autoOpenNonceRef.current });
        }
      } finally {
        setLoadingFn(false);
        inFlightRef.current[slot] = false;
      }
    },
    [catalog, leftId, rightId]
  );

  // Deep link: the public homepage hands us a listing URL as ?add=<url> so a
  // visitor can go from "paste a link" to a populated comparison in one step.
  // Read from window.location rather than useSearchParams — the latter forces
  // this whole client page under a Suspense boundary at prerender time.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (deepLinkHandled.current) return;
    deepLinkHandled.current = true;

    const params = new URLSearchParams(window.location.search);
    const savedImport = params.get('import');
    if (savedImport) {
      setLoadingLeft(true);
      void (async () => {
        try {
          const response = await fetch(`/api/import-yacht-screenshots?id=${encodeURIComponent(savedImport)}`);
          let data: Record<string, unknown>;
          try {
            data = await response.json();
          } catch {
            throw new Error('Could not load saved yacht.');
          }
          if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Could not load saved yacht.');
          const yacht = listingFromScrapeResult(data as never, data.url as string);
          setCatalog(previous => {
            // Opening a saved link must never overwrite a visitor's edits.
            const existing = previous.find(item => isSameListing(item.url, yacht.url));
            setLeftId(existing?.id ?? yacht.id);
            return existing ? previous : [...previous, yacht];
          });
          setScrapeError(null);
        } catch (error) {
          setScrapeError(error instanceof Error ? error.message : 'Could not load saved yacht.');
        } finally { setLoadingLeft(false); }
      })();
      return;
    }
    const incoming = params.get("add");
    if (!incoming) return;

    // Drop the param so a refresh doesn't re-scrape the same listing.
    window.history.replaceState({}, "", window.location.pathname);

    // Fill whichever slot is still empty; default to the left.
    const slot: "a" | "b" = leftId && !rightId ? "b" : "a";
    // Wire the real setters so the spinner actually shows while this
    // deep-linked import runs, same as a pasted URL would.
    const setLoadingFn = slot === "a" ? setLoadingLeft : setLoadingRight;
    const setUrlFn = slot === "a" ? setUrlLeft : setUrlRight;
    void loadUrlToSlot(incoming, slot, setLoadingFn, setUrlFn);
    // Intentionally mount-only: the ref guard makes re-runs a no-op anyway.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drag & drop handlers for comparison slots
  const handleDragOver = (slot: "a" | "b") => (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverSlot(slot);
  };

  const handleDragLeave = () => setDragOverSlot(null);

  const handleDrop = (slot: "a" | "b") => (e: DragEvent) => {
    e.preventDefault();
    setDragOverSlot(null);
    const id = e.dataTransfer.getData("text/plain");
    if (!id) return;
    if (slot === "a") {
      if (id === rightId) {
        // Swap
        setLeftId(rightId);
        setRightId(leftId);
      } else {
        setLeftId(id);
      }
    } else {
      if (id === leftId) {
        setLeftId(rightId);
        setRightId(leftId);
      } else {
        setRightId(id);
      }
    }
  };

  const handleAssign = (yachtId: string, slot: "a" | "b") => {
    setSlotErrors(previous => ({ ...previous, [slot]: undefined }));
    if (slot === "a") {
      if (yachtId === rightId) {
        setLeftId(rightId);
        setRightId(leftId);
      } else {
        setLeftId(yachtId);
      }
    } else {
      if (yachtId === leftId) {
        setLeftId(rightId);
        setRightId(leftId);
      } else {
        setRightId(yachtId);
      }
    }
  };

  const handleRemove = (yachtId: string) => {
    const remaining = catalog.filter((y) => y.id !== yachtId);
    if (yachtId === leftId) setLeftId(remaining.find(y => y.id !== rightId)?.id ?? "");
    if (yachtId === rightId) setRightId(remaining.find(y => y.id !== leftId)?.id ?? "");

    setCatalog(remaining);
  };

  const handleSwap = () => {
    setLeftId(rightId);
    setRightId(leftId);
  };

  const handleMarkVerified = useCallback(
    (yachtId: string, verified: boolean) => {
      setCatalog((prev) =>
        prev.map((y) => (y.id === yachtId ? { ...y, verified } : y)),
      );
    },
    [],
  );

  const bothReady = leftYacht?.verified === true && rightYacht?.verified === true;

  // See ToolShell: localStorage is invisible to the server, so hold off on
  // rendering the comparison until the client has mounted.
  if (!hydrated) {
    return (
      <ToolShell
        title="Compare Yachts"
        description="Add listing links. Compare the details. Keep your favorites."
      />
    );
  }

  return (
    <div className="min-h-screen bg-bg-primary">
      <div className="mx-auto max-w-7xl px-6 pb-24 pt-32 sm:px-10">
        {/* ── Header ── */}
        <div className="mb-10">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="font-[family-name:var(--font-cormorant)] text-4xl font-light tracking-wide text-text-primary sm:text-5xl">
                Compare Yachts
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-text-secondary">
                Add listing links. Compare the details. Keep your favorites.
              </p>
            </div>

          </div>
        </div>

        {/* ── Catalog rail. Anything added through the URL box below lands   */}
        {/*    here automatically — it renders straight off `catalog` state.  */}


        {/* ── Quick Compare via URLs ── */}
        <div className="mb-8 rounded-xl border border-border bg-bg-card p-6">
          <h2 className="mb-1 text-sm font-semibold text-text-primary">
            Add yachts to compare
          </h2>
          <p className="mb-4 text-xs text-text-secondary">
            Paste one or two listing links to get started.
          </p>

          <div className="flex flex-col items-stretch gap-3 lg:flex-row lg:items-end">
            {/* Left URL */}
            <div className="flex-1" ref={recentRefA}>
              <label className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                Yacht 1
              </label>
              <div className="relative">
                <div className="flex items-center gap-2 rounded-lg border border-border bg-bg-secondary px-4 py-2.5 focus-within:border-gold transition-colors">
                  <Link2 className="h-4 w-4 shrink-0 text-text-secondary" />
                  <input
                    type="url"
                    aria-label="Yacht 1 listing URL"
                    disabled={loadingLeft || loadingRight}
                    value={urlLeft}
                    onChange={(e) => { rawUrlRef.current.a = e.target.value; setUrlLeft(e.target.value); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && urlLeft.trim())
                        loadUrlToSlot(urlLeft, "a", setLoadingLeft, setUrlLeft);
                    }}
                    placeholder="Paste first listing URL..."
                    className="min-w-0 flex-1 bg-transparent text-sm text-text-primary placeholder:text-text-secondary/40 focus:outline-none"
                  />
                  {loadingLeft && (
                    <Loader2 className="h-4 w-4 animate-spin text-gold" />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setOpenRecentSlot((s) => (s === "a" ? null : "a"))
                    }
                    className="flex shrink-0 items-center gap-1 rounded-md border border-border/60 bg-bg-primary/60 px-2 py-1 text-[10px] font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold"
                    title="Pick from recently added yachts"
                  >
                    Recent
                    <ChevronDown
                      className={cn(
                        "h-3 w-3 transition-transform",
                        openRecentSlot === "a" && "rotate-180"
                      )}
                    />
                  </button>
                </div>
                {openRecentSlot === "a" && (
                  <RecentDropdown
                    catalog={catalog}
                    onPick={(yacht) => {
                      handleAssign(yacht.id, "a");
                      setUrlLeft("");
                      rawUrlRef.current.a = "";
                      setOpenRecentSlot(null);
                    }}
                  />
                )}
              </div>
            </div>

            {/* VS label */}
            <div className="flex items-end justify-center pb-2.5 lg:px-2">
              <span className="text-xs font-bold tracking-widest text-text-secondary">
                VS
              </span>
            </div>

            {/* Right URL */}
            <div className="flex-1" ref={recentRefB}>
              <label className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                Yacht 2
              </label>
              <div className="relative">
                <div className="flex items-center gap-2 rounded-lg border border-border bg-bg-secondary px-4 py-2.5 focus-within:border-gold transition-colors">
                  <Link2 className="h-4 w-4 shrink-0 text-text-secondary" />
                  <input
                    type="url"
                    aria-label="Yacht 2 listing URL"
                    disabled={loadingLeft || loadingRight}
                    value={urlRight}
                    onChange={(e) => { rawUrlRef.current.b = e.target.value; setUrlRight(e.target.value); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && urlRight.trim())
                        loadUrlToSlot(urlRight, "b", setLoadingRight, setUrlRight);
                    }}
                    placeholder="Paste second listing URL..."
                    className="min-w-0 flex-1 bg-transparent text-sm text-text-primary placeholder:text-text-secondary/40 focus:outline-none"
                  />
                  {loadingRight && (
                    <Loader2 className="h-4 w-4 animate-spin text-gold" />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setOpenRecentSlot((s) => (s === "b" ? null : "b"))
                    }
                    className="flex shrink-0 items-center gap-1 rounded-md border border-border/60 bg-bg-primary/60 px-2 py-1 text-[10px] font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold"
                    title="Pick from recently added yachts"
                  >
                    Recent
                    <ChevronDown
                      className={cn(
                        "h-3 w-3 transition-transform",
                        openRecentSlot === "b" && "rotate-180"
                      )}
                    />
                  </button>
                </div>
                {openRecentSlot === "b" && (
                  <RecentDropdown
                    catalog={catalog}
                    onPick={(yacht) => {
                      handleAssign(yacht.id, "b");
                      setUrlRight("");
                      rawUrlRef.current.b = "";
                      setOpenRecentSlot(null);
                    }}
                  />
                )}
              </div>
            </div>

            {/* Compare button */}
            <button
              onClick={() => {
                if (urlLeft.trim())
                  loadUrlToSlot(urlLeft, "a", setLoadingLeft, setUrlLeft);
                if (urlRight.trim())
                  loadUrlToSlot(urlRight, "b", setLoadingRight, setUrlRight);
              }}
              disabled={
                (!urlLeft.trim() && !urlRight.trim()) ||
                loadingLeft ||
                loadingRight
              }
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-gold px-6 py-2.5 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover disabled:opacity-40 disabled:cursor-not-allowed lg:self-end"
            >
              {loadingLeft || loadingRight ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              Compare
            </button>
          </div>

          <div aria-live="polite" className="mt-3 space-y-2">
            {(["a", "b"] as const).map(slot => slotErrors[slot] && <p key={slot} role="alert" className="text-sm text-error">
              Yacht {slot === "a" ? "1" : "2"}: {slotErrors[slot]!.message}
              {/* Only true when there's actually something below to point at. */}
              {catalog.length > 0 && " Your previously saved yachts are still below."}
            </p>)}
            {(loadingLeft || loadingRight) && <p className="text-sm text-gold">Reading listing details and saving photos…</p>}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[10px] text-text-secondary">Listing sources (some links require screenshots):</span>
            {["YachtWorld", "BoatTrader", "boats.com", "Denison"].map(
              (site) => (
                <span
                  key={site}
                  className="rounded-full border border-border/50 bg-bg-primary px-2 py-0.5 text-[10px] text-text-secondary"
                >
                  {site}
                </span>
              )
            )}
          </div>
        </div>

        <ScreenshotImport
          suggestedUrl={urlLeft || urlRight}
          autoOpen={autoOpenImport}
          onImport={(yacht, side) => {
            setSlotErrors(previous => ({ ...previous, [side]: undefined }));
            if (side === "a") setUrlLeft(""); else setUrlRight("");
            rawUrlRef.current[side] = "";
            setCatalog(previous => {
              const existing = previous.find(item => isSameListing(item.url, yacht.url));
              const merged = existing ? { ...yacht, id: existing.id } : yacht;
              if (existing) for (const field of existing.edited ?? []) {
                if (field in existing) Object.assign(merged, { [field]: existing[field as keyof YachtListing] });
              }
              merged.edited = existing?.edited ?? [];
              if (side === 'a') setLeftId(merged.id); else setRightId(merged.id);
              return existing ? previous.map(item => item.id === existing.id ? merged : item) : [...previous, merged];
            });
            setScrapeError(null);
          }}
        />
        <CatalogStrip
          catalog={catalog}
          leftId={leftId}
          rightId={rightId}
          onAssign={handleAssign}
          onRemove={handleRemove}
        />

        {/* ── Error banner ── */}
        {scrapeError && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-error/30 bg-error/5 px-5 py-3">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            <span className="text-sm text-error">{scrapeError}</span>
            <button
              onClick={() => setScrapeError(null)}
              className="ml-auto text-xs text-text-secondary hover:text-text-primary"
            >
              Dismiss
            </button>
          </div>
        )}

        {leftYacht && rightYacht ? <>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <h2 className="text-xl font-medium text-text-primary">Side-by-side comparison</h2>
          <span className="text-xs text-text-secondary">{bothReady ? "Both yachts reviewed" : "Check listing details before sharing"}</span>
        </div>

        {/* ── Comparison area ── */}
        <div className="mb-6 flex items-center justify-center">
          <button
            onClick={handleSwap}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            Swap Sides
          </button>
        </div>

        {/* Mobile: unified comparison table */}
        <div className="mb-12 lg:hidden">
          <ComparisonTable left={leftYacht} right={rightYacht} />
        </div>

        {/* Desktop: side-by-side cards */}
        <div className="mb-12 hidden gap-6 lg:grid lg:grid-cols-2">
          <ComparisonCard
            yacht={leftYacht}
            other={rightYacht}
            side="a"
            dragOver={dragOverSlot === "a"}
            onDragOver={handleDragOver("a")}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop("a")}
            onMarkVerified={(v) => handleMarkVerified(leftYacht.id, v)}
          />
          <ComparisonCard
            yacht={rightYacht}
            other={leftYacht}
            side="b"
            dragOver={dragOverSlot === "b"}
            onDragOver={handleDragOver("b")}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop("b")}
            onMarkVerified={(v) => handleMarkVerified(rightYacht.id, v)}
          />
        </div>

        <CompareLeadCard
          key={[leftYacht.id, rightYacht.id].sort().join(":")}
          left={leftYacht}
          right={rightYacht}
        />

        </> : <div className="rounded-xl border border-dashed border-gold/30 bg-gold/5 px-6 py-10 text-center">
          <h2 className="text-lg font-medium text-text-primary">{catalog.length ? "Choose two yachts to compare" : "Start with a yacht you love"}</h2>
          <p className="mt-2 text-sm text-text-secondary">{catalog.length ? "Select Yacht 1 and Yacht 2 above, or add another listing link." : "Paste a listing link above. Your saved yachts will be here when you return on this browser."}</p>
        </div>}

        {/* ── Manage catalog link ── */}
        <div className="mt-12 flex items-center justify-center border-t border-border pt-6">
          <Link
            href="/catalog"
            className="inline-flex items-center gap-2 rounded-lg border border-border bg-bg-card px-5 py-2.5 text-sm font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold"
          >
            <Ship className="h-4 w-4" />
            Manage in Yacht Catalog
            <span className="rounded-full bg-bg-secondary px-2 py-0.5 text-[10px] font-semibold text-text-primary">
              {catalog.length}
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}
