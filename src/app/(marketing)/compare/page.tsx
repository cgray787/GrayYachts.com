"use client";

import { ScreenshotImport } from "@/components/yachts/screenshot-import";
import { FleetPicker } from "@/components/yachts/fleet-picker";
import { useCatalogPhotoUpdates, repairPhoto } from "@/components/yachts/use-catalog-photo-updates";

import { useState, useCallback, useEffect, useLayoutEffect, useRef, type DragEvent } from "react";
import { useSearchParams } from "next/navigation";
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
  comparablePriceNum,
  validateListingUrl,
  isSameListing,
  friendlyScrapeError,
  displayYear,
  displayPrice,
  sanitizeJunkString,
  slotIdAfterImport,
  slotAfterFailedImport,
  directListingPhoto,
  withSavedImportId,
  ScrapeError,
} from "@/lib/yacht-catalog";
import {
  isPublishedFleetSlug,
  listingFromFleetSlug,
  publishedFleetSlugFromUrl,
} from "@/lib/compare-fleet";
import {
  IMPORTED_LISTING_SHARE_NOTE,
  buildCompareShareLink,
  mergePreloadedFleet,
  parseCompareShareSearch,
  planSharePreload,
  type SharePreloadPlan,
} from "@/lib/compare-share";
import { YachtImage } from "@/components/yachts/yacht-image";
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
  /** Shown for context, never awarded the winner marker. */
  neutral?: boolean;
}

/** Public visitors never see the import-review workflow. Set NEXT_PUBLIC_COMPARE_REVIEW=1 to turn it on. */
const SHOW_INTERNAL_REVIEW = process.env.NEXT_PUBLIC_COMPARE_REVIEW === "1";

const COMPARE_INTRO =
  "Compare two yachts side by side. Paste a listing link from YachtWorld, BoatTrader, boats.com, or a brokerage page, and Gray Yachts lines up price, year, length, cabins, engines, and the rest of the details.";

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

function fieldKeys(field: SpecField): string[] {
  return ESTIMATE_KEYS[field.numKey as string] ?? [field.numKey as string, field.key as string];
}

/** True when this field's value on this yacht was estimated, not read from the listing. */
function isEstimated(yacht: YachtListing, field: SpecField): boolean {
  const estimated = yacht.estimatedFields ?? [];
  return fieldKeys(field).some(key => estimated.includes(key));
}

/** Length (or beam) kept because the page had no spec table. */
function isApproximate(yacht: YachtListing, field: SpecField): boolean {
  const approx = yacht.approx ?? [];
  return fieldKeys(field).some(key => approx.includes(key));
}

function unconfirmed(yacht: YachtListing, field: SpecField): boolean {
  return isEstimated(yacht, field) || isApproximate(yacht, field);
}

/** "Viking · Sportfisher · 2024", marking an estimated year or type with "(estimate)". */
function builderSubtitle(yacht: YachtListing): string {
  const type = sanitizeJunkString(yacht.type);
  const typeLabel = type && (yacht.estimatedFields ?? []).includes("type") ? `${type} (estimate)` : type;
  const yearLabel = displayYear(yacht.year);
  const yearText = yearLabel && (yacht.estimatedFields ?? []).includes("year") ? `${yearLabel} (estimate)` : yearLabel;
  return [sanitizeJunkString(yacht.builder), typeLabel, yearText].filter(Boolean).join(" · ");
}

function comparisonFields(left: YachtListing, right: YachtListing): SpecField[] {
  if (!displayYear(left.year) && !displayYear(right.year)) return SPEC_FIELDS;
  const year: SpecField = { label: "Year", key: "year", numKey: "year", neutral: true };
  return [year, ...SPEC_FIELDS];
}

function fieldText(yacht: YachtListing, field: SpecField): string {
  if (field.key === "year") return displayYear(yacht.year) ?? "—";
  const raw = yacht[field.key];
  const clean = sanitizeJunkString(typeof raw === "string" ? raw : raw == null ? null : String(raw));
  return clean ?? "—";
}

function specVerdict(left: YachtListing, right: YachtListing, field: SpecField): Winner {
  if (field.neutral || field.isLocation) return "tie";
  const leftNum = typeof left[field.numKey] === "number" ? (left[field.numKey] as number) : 0;
  const rightNum = typeof right[field.numKey] === "number" ? (right[field.numKey] as number) : 0;
  return compareFieldWinner(leftNum, rightNum, {
    lowerIsBetter: field.lowerIsBetter,
    mineEstimated: unconfirmed(left, field),
    theirsEstimated: unconfirmed(right, field),
  });
}

function askingVerdict(left: YachtListing, right: YachtListing): Winner {
  return comparePrice(comparablePriceNum(left), comparablePriceNum(right));
}

/** Winner text is gold. The other yacht stays #8892A5, which clears 4.5:1 on #060a12 and on the card. */
function valueClass(winner: Winner, side: "a" | "b"): string {
  if (winner === side) return "text-gold";
  if (winner === "tie") return "text-text-primary";
  return "text-text-secondary";
}

function WinnerMark({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span className="ml-1 text-[10px] text-gold" title="Better confirmed value" aria-label="Better confirmed value">
      ▲
    </span>
  );
}

function EstimateLabel({ show, approximate }: { show: boolean; approximate?: boolean }) {
  if (!show && !approximate) return null;
  const approx = approximate === true;
  return (
    <span
      className="ml-1.5 text-[10px] font-medium text-text-secondary"
      title={approx ? "Not printed in a spec table — approximate" : "Not stated on the listing — estimated"}
    >
      {approx ? "approx." : "Estimate"}
    </span>
  );
}

function YachtName({ name, className }: { name: string; className?: string }) {
  const [expanded, setExpanded] = useState(false);
  const timer = useRef<number | null>(null);
  const clear = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
  };
  return (
    <button
      type="button"
      title={name}
      aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}
      onPointerDown={() => {
        clear();
        timer.current = window.setTimeout(() => setExpanded(true), 450);
      }}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      className={cn("min-h-11 max-w-full break-words text-left", className)}
    >
      <span className={cn("break-words", !expanded && "line-clamp-2")}>{name}</span>
    </button>
  );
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
  approximate,
}: {
  label: string;
  value: string;
  winner?: Winner;
  side: "a" | "b";
  isLocation?: boolean;
  estimated?: boolean;
  approximate?: boolean;
}) {
  const isWinner = winner === side;
  const isLoser = winner !== undefined && winner !== "tie" && winner !== side;

  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/50 py-1.5 leading-snug last:border-b-0">
      <span className="text-xs text-text-secondary">{label}</span>
      <span
        className={cn(
          "min-w-0 break-words text-right text-sm font-medium",
          isLocation ? "text-gold" : isWinner ? "text-gold" : isLoser ? "text-text-secondary" : "text-text-primary"
        )}
      >
        {isLocation && <MapPin className="mr-1 inline h-3 w-3" />}
        <span>{value}</span>
        <WinnerMark show={isWinner && !isLocation && !estimated && !approximate} />
        <EstimateLabel show={estimated === true && !approximate} approximate={approximate} />
      </span>
    </div>
  );
}

/**
 * Photo-overlay source badge. Fleet boats ("Gray Yachts" source) show the
 * brand mark instead of a text pill — everything else keeps the existing
 * colored text badge, just sized up for legibility on the taller photo.
 */
function SourceBadge({ yacht, size }: { yacht: YachtListing; size: "lg" | "sm" }) {
  const lg = size === "lg";
  if (yacht.source === "Gray Yachts") {
    return (
      <span
        className={cn(
          "absolute z-10 flex items-center justify-center rounded-lg border border-gold/25 bg-bg-primary/70 backdrop-blur-md",
          lg ? "left-4 top-4 px-2 py-1.5" : "left-2 top-2 px-1.5 py-1"
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/logo-nav-gold.png" alt="Gray Yachts" className={lg ? "h-[100px] w-auto" : "h-[68px] w-auto"} />
      </span>
    );
  }
  const textColor = yacht.sourceBadgeColor
    .split(" ")
    .filter((cls) => !cls.startsWith("bg-"))
    .join(" ");
  return (
    <span
      className={cn(
        "absolute z-10 rounded-full bg-bg-primary/70 font-semibold backdrop-blur-md",
        lg ? "left-4 top-4 px-3.5 py-1.5 text-sm" : "left-2 top-2 px-2.5 py-1 text-xs",
        textColor
      )}
    >
      {yacht.source}
    </span>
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

function StackedValue({
  text,
  winner,
  side,
  estimated,
  approximate,
  location,
  lower,
}: {
  text: string;
  winner: Winner;
  side: "a" | "b";
  estimated?: boolean;
  approximate?: boolean;
  location?: boolean;
  lower?: boolean;
}) {
  return (
    <p className={cn("min-w-0 break-words text-sm leading-snug", location ? "text-gold" : valueClass(winner, side))}>
      {location && <MapPin className="mr-0.5 inline h-3 w-3" />}
      {text}
      {lower && winner === side && <span className="ml-1 text-xs text-gold">(lower)</span>}
      <WinnerMark show={!location && !estimated && !approximate && winner === side} />
      <EstimateLabel show={estimated === true && !approximate} approximate={approximate} />
    </p>
  );
}

function ComparisonTable({
  left,
  right,
}: {
  left: YachtListing;
  right: YachtListing;
}) {
  const prices = askingVerdict(left, right);
  const lastAsking = (yacht: YachtListing) =>
    yacht.listingStatus === "sold" ? sanitizeJunkString(yacht.lastAskingPrice) : null;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-bg-card">
      <div className="grid grid-cols-2 gap-px bg-border">
        {[left, right].map((yacht) => (
          <div key={yacht.id} className="min-w-0 bg-bg-card">
            <div className={cn("relative h-[230px] w-full border-b border-gold/15 bg-gradient-to-br", yacht.gradient)}>
              <YachtImage yacht={yacht} />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-bg-card to-transparent" />
              <SourceBadge yacht={yacht} size="sm" />
              {yacht.listingStatus === "sold" && (
                <span className="absolute right-2 top-2 z-10 rounded-full bg-error/90 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
                  Sold
                </span>
              )}
            </div>
            <div className="min-w-0 px-3 py-1.5">
              <YachtName
                name={yacht.name}
                className="font-[family-name:var(--font-cormorant)] text-base font-light leading-tight text-text-primary"
              />
              <p className="line-clamp-2 break-words text-[11px] leading-snug text-text-secondary">
                {builderSubtitle(yacht)}
              </p>
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-border px-3 py-2">
        <p className="text-xs text-text-secondary">Price</p>
        <div className="mt-1 grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <StackedValue text={displayPrice(left.price, left.listingStatus)} winner={prices} side="a" lower />
            {lastAsking(left) && <p className="mt-1 break-words text-[11px] text-text-secondary">Last asking price: {lastAsking(left)}</p>}
          </div>
          <div className="min-w-0">
            <StackedValue text={displayPrice(right.price, right.listingStatus)} winner={prices} side="b" lower />
            {lastAsking(right) && <p className="mt-1 break-words text-[11px] text-text-secondary">Last asking price: {lastAsking(right)}</p>}
          </div>
        </div>
      </div>

      {comparisonFields(left, right).map((field) => {
        const winner = specVerdict(left, right, field);
        return (
          <div key={field.label} className="border-t border-border/50 px-3 py-2">
            <p className="text-xs text-text-secondary">{field.label}</p>
            <div className="mt-1 grid grid-cols-2 gap-3">
              <StackedValue text={fieldText(left, field)} winner={winner} side="a" estimated={isEstimated(left, field)} approximate={isApproximate(left, field)} location={field.isLocation} />
              <StackedValue text={fieldText(right, field)} winner={winner} side="b" estimated={isEstimated(right, field)} approximate={isApproximate(right, field)} location={field.isLocation} />
            </div>
          </div>
        );
      })}

      <div className="grid grid-cols-2 border-t border-border">
        {[left, right].map((yacht) => (
          <a
            key={yacht.id}
            href={yacht.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 min-w-0 items-center justify-center gap-1 px-2 text-xs text-gold transition-colors hover:text-gold-hover"
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            View listing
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
  /* Relative to THIS card: "a" means this yacht is the cheaper one. */
  const priceVerdict = askingVerdict(yacht, other);
  const thisYachtIsCheaper = priceVerdict === "a";
  const shownPrice = displayPrice(yacht.price, yacht.listingStatus);
  const lastAsking = yacht.listingStatus === "sold" ? sanitizeJunkString(yacht.lastAskingPrice) : null;

  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        "overflow-hidden rounded-xl border-2 bg-bg-card transition-all",
        dragOver
          ? "border-gold shadow-lg shadow-gold/10 scale-[1.01]"
          : SHOW_INTERNAL_REVIEW && yacht.verified
            ? "border-success/40"
            : SHOW_INTERNAL_REVIEW && (yacht.flags?.length ?? 0) > 0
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

      {SHOW_INTERNAL_REVIEW && <ReviewBanner yacht={yacht} onMarkVerified={onMarkVerified} />}

      {/* Yacht image / gradient fallback */}
      <div className={cn("relative h-[400px] w-full border-b border-gold/15 bg-gradient-to-br", yacht.gradient)}>
        <YachtImage yacht={yacht} />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-bg-card to-transparent" />
        <SourceBadge yacht={yacht} size="lg" />
        {yacht.listingStatus === "sold" && (
          <span className="absolute right-4 top-4 z-10 rounded-full bg-error/90 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
            Sold
          </span>
        )}
      </div>

      {/* Content */}
      <div className="p-6">
        <h2 className="font-[family-name:var(--font-cormorant)] text-2xl font-light leading-tight text-text-primary">
          <YachtName name={yacht.name} className="text-2xl font-light leading-tight text-text-primary" />
        </h2>
        <p className="mt-0.5 break-words text-sm leading-snug text-text-secondary">
          {builderSubtitle(yacht)}
        </p>

        {/* Price */}
        <div className="mt-2 mb-4">
          <span
            className={cn(
              "break-words text-3xl font-semibold",
              thisYachtIsCheaper ? "text-gold" : priceVerdict === "tie" ? "text-text-primary" : "text-text-secondary"
            )}
          >
            {shownPrice}
            <WinnerMark show={thisYachtIsCheaper} />
          </span>
          <span className="ml-2 text-xs text-text-secondary">
            {yacht.listingStatus === "sold" ? "no longer for sale" : "asking price"}
            {thisYachtIsCheaper && (
              <span className="ml-1 text-gold">(lower)</span>
            )}
          </span>
          {lastAsking && (
            <p className="mt-1 text-xs text-text-secondary">
              Last asking price: {lastAsking}
            </p>
          )}
        </div>

        {/* Spec rows */}
        <div className="space-y-0">
          {comparisonFields(yacht, other).map((field) => {
            const myEstimated = isEstimated(yacht, field);
            const myApproximate = isApproximate(yacht, field);
            const raw = specVerdict(yacht, other, field);
            const winner: Winner = raw === "a" ? side : raw === "b" ? (side === "a" ? "b" : "a") : "tie";

            return (
              <SpecRow
                key={field.label}
                label={field.label}
                value={fieldText(yacht, field)}
                winner={winner}
                side={side}
                isLocation={field.isLocation}
                estimated={myEstimated}
                approximate={myApproximate}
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
            className="inline-flex min-h-11 items-center gap-1.5 text-xs text-gold transition-colors hover:text-gold-hover"
          >
            <ExternalLink className="h-3 w-3" />
            View listing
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
    <div role="listbox" aria-label="Recently added" className="absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-lg border border-border bg-bg-card shadow-xl shadow-black/40">
      <div className="border-b border-border/60 px-3 py-2 text-xs font-medium text-text-secondary">
        Recently added
      </div>
      {recent.length === 0 ? (
        <div className="px-3 py-4 text-center text-xs text-text-secondary">
          No saved yachts yet.
        </div>
      ) : (
        <ul className="max-h-72 overflow-y-auto py-1">
          {recent.map((yacht) => (
            <li key={yacht.id}>
              <button
                type="button"
                onClick={() => onPick(yacht)}
                className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-gold/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-gold"
              >
                <div
                  className={cn(
                    "relative h-9 w-12 shrink-0 overflow-hidden rounded-md bg-gradient-to-br",
                    yacht.gradient
                  )}
                >
                  <YachtImage yacht={yacht} decorative />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text-primary">
                    {yacht.name}
                  </p>
                  <p className="truncate text-[11px] text-text-secondary">
                    {[sanitizeJunkString(yacht.builder), displayYear(yacht.year), displayPrice(yacht.price, yacht.listingStatus)].filter(Boolean).join(" · ")}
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

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";

type ShareBoot = ReturnType<typeof mergePreloadedFleet<YachtListing>> & { plan: SharePreloadPlan };

/**
 * Fleet boats in ?a=&b= are resolved from our own records before paint.
 * A saved screenshot id stays on the plan; the mount effect reloads it
 * through the existing import GET. A listing URL stays on the plan and the
 * mount effect reloads it through the existing scrape GET. `?import=` and
 * `?add=` keep their own path.
 */
function readShareBoot(search: string): ShareBoot | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (params.get("import") || params.get("add")) return null;
  const query = parseCompareShareSearch(search);
  if (!query.a && !query.b) return null;
  const plan = planSharePreload(query, isPublishedFleetSlug);
  let leftId = "";
  let rightId = "";
  try {
    const saved = JSON.parse(localStorage.getItem(SLOTS_KEY) || "{}");
    if (typeof saved.leftId === "string") leftId = saved.leftId;
    if (typeof saved.rightId === "string") rightId = saved.rightId;
  } catch { /* ignore */ }
  return {
    plan,
    ...mergePreloadedFleet({
      catalog: loadCatalog(),
      leftId,
      rightId,
      plan,
      resolveFleet: listingFromFleetSlug,
      sameUrl: isSameListing,
    }),
  };
}

export default function CompareYachtsPage() {
  const searchParams = useSearchParams();
  const shareSearch = searchParams.toString();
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
  const [shareToast, setShareToast] = useState<{ title: string; detail: string } | null>(null);
  const shareToastTimer = useRef<number | null>(null);
  const [openRecentSlot, setOpenRecentSlot] = useState<"a" | "b" | null>(null);
  const [catalogReady, setCatalogReady] = useState(false);
  const [removed, setRemoved] = useState<{ yacht: YachtListing; index: number; leftId: string; rightId: string } | null>(null);
  const undoTimer = useRef<number | null>(null);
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

  // Close the recent menu on Escape and on a click or tap outside it.
  useEffect(() => {
    if (!openRecentSlot) return;
    const onPointer = (event: PointerEvent) => {
      const ref = openRecentSlot === "a" ? recentRefA.current : recentRefB.current;
      if (ref && !ref.contains(event.target as Node)) setOpenRecentSlot(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenRecentSlot(null);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [openRecentSlot]);

  useEffect(() => () => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    if (shareToastTimer.current) window.clearTimeout(shareToastTimer.current);
  }, []);

  // localStorage is ready on the client. Share params are applied here, before
  // paint, from the router search string so a client navigation from a fleet
  // page (?a=<slug>) is not missed. Fleet boats come from our own records.
  useLayoutEffect(() => {
    const boot = readShareBoot(shareSearch);
    if (boot && (boot.appliedLeft || boot.appliedRight)) {
      setCatalog(boot.catalog);
      if (boot.appliedLeft) setLeftId(boot.leftId);
      if (boot.appliedRight) setRightId(boot.rightId);
    }
    setCatalogReady(true);
  }, [shareSearch]);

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
        const failed = slotAfterFailedImport({
          currentId: slot === "a" ? leftId : rightId,
          error: validated.message,
        });
        if (slot === "a") setLeftId(failed.slotId); else setRightId(failed.slotId);
        setUrlFn(failed.inputValue);
        rawUrlRef.current[slot] = failed.inputValue;
        setSlotErrors(previous => ({ ...previous, [slot]: { message: failed.error, recoverable: false } }));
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
        const failed = slotAfterFailedImport({
          currentId: slot === "a" ? leftId : rightId,
          error: "Pick two different yachts.",
        });
        if (slot === "a") setLeftId(failed.slotId); else setRightId(failed.slotId);
        setUrlFn(failed.inputValue);
        rawUrlRef.current[slot] = failed.inputValue;
        setSlotErrors(previous => ({ ...previous, [slot]: { message: failed.error, recoverable: false } }));
        inFlightRef.current[slot] = false;
        return;
      }

      // Keep the yacht already in this slot until the new one loads successfully.
      const currentId = slot === "a" ? leftId : rightId;
      setSlotErrors(previous => ({ ...previous, [slot]: undefined }));
      setLoadingFn(true);
      try {
        const existingMatch = catalog.find(y => isSameListing(y.url, validated.url));
        let yacht: YachtListing;
        const localPhoto = directListingPhoto(existingMatch?.imageUrl);
        const recoveredPhoto = existingMatch?.imageUrl && !localPhoto
          ? await repairPhoto(existingMatch.url, existingMatch.imageUrl).catch(() => null) : null;
        if (existingMatch && (localPhoto || recoveredPhoto)) {
          yacht = { ...existingMatch, imageUrl: localPhoto ?? recoveredPhoto };
        } else {
          const imported = await scrapeYachtFromUrl(validated.url);
          yacht = existingMatch
            ? { ...imported, id: existingMatch.id, savedImportId: imported.savedImportId ?? existingMatch.savedImportId }
            : imported;
          // Refresh broken old imports while preserving deliberate user edits.
          for (const field of existingMatch?.edited ?? []) {
            Object.assign(yacht, { [field]: existingMatch![field as keyof YachtListing] });
          }
          yacht.edited = existingMatch?.edited ?? [];
        }
        setCatalog(previous => {
          const match = previous.find(y => isSameListing(y.url, validated.url));
          const selectedId = slotIdAfterImport(currentId, { ok: true, yachtId: match?.id ?? yacht.id });
          if (slot === "a") setLeftId(selectedId); else setRightId(selectedId);
          return match ? previous.map(y => y.id === match.id ? { ...yacht, id: match.id } : y) : [...previous, yacht];
        });
        setUrlFn("");
        rawUrlRef.current[slot] = "";
      } catch (err) {
        const code = err instanceof ScrapeError ? err.code : undefined;
        const message = err instanceof Error ? err.message : friendlyScrapeError("upstream");
        const recoverable = code !== undefined && RECOVERABLE_CODES.has(code);
        const failed = slotAfterFailedImport({ currentId, error: message });
        if (slot === "a") setLeftId(failed.slotId); else setRightId(failed.slotId);
        setUrlFn(failed.inputValue);
        rawUrlRef.current[slot] = failed.inputValue;
        setSlotErrors(previous => ({ ...previous, [slot]: { message: failed.error, recoverable } }));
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
          const yacht = withSavedImportId(
            listingFromScrapeResult(data as never, data.url as string),
            savedImport,
          );
          setCatalog(previous => {
            // Opening a saved link must never overwrite a visitor's edits.
            const existing = previous.find(item => isSameListing(item.url, yacht.url));
            setLeftId(existing?.id ?? yacht.id);
            if (!existing) return [...previous, yacht];
            if (existing.savedImportId || !yacht.savedImportId) return previous;
            return previous.map(item => item.id === existing.id ? { ...item, savedImportId: yacht.savedImportId } : item);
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

  // ?a=<capture-id> reloads through the existing screenshot-import GET.
  // ?a=<listing url> reloads through the existing scrape GET (the edge-cache key).
  // Fleet slugs are applied in the layout effect, with no network call.
  const importPreloadHandled = useRef("");
  useEffect(() => {
    const imports = (readShareBoot(shareSearch)?.plan.loads ?? []).filter(
      (load): load is Extract<SharePreloadPlan["loads"][number], { kind: "import" | "listing" }> =>
        load.kind === "import" || load.kind === "listing",
    );
    const key = imports
      .map((load) => `${load.slot}:${load.kind === "import" ? load.id : load.url}`)
      .join(",");
    if (!key || importPreloadHandled.current === key) return;
    importPreloadHandled.current = key;
    for (const load of imports) {
      const setLoading = load.slot === "a" ? setLoadingLeft : setLoadingRight;
      setLoading(true);
      void (async () => {
        try {
          const yacht = load.kind === "listing"
            ? await scrapeYachtFromUrl(load.url)
            : await (async () => {
              const response = await fetch(`/api/import-yacht-screenshots?id=${encodeURIComponent(load.id)}`);
              let data: Record<string, unknown>;
              try {
                data = await response.json();
              } catch {
                throw new Error("Could not load saved yacht.");
              }
              if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load saved yacht.");
              return withSavedImportId(
                listingFromScrapeResult(data as never, typeof data.url === "string" ? data.url : ""),
                load.id,
              );
            })();
          setCatalog(previous => {
            const existing = previous.find(item => item.url && yacht.url && isSameListing(item.url, yacht.url));
            const id = existing?.id ?? yacht.id;
            if (load.slot === "a") setLeftId(id); else setRightId(id);
            if (!existing) return [...previous, { ...yacht, id }];
            if (existing.savedImportId || !yacht.savedImportId) return previous;
            return previous.map(item => item.id === existing.id ? { ...item, savedImportId: yacht.savedImportId } : item);
          });
          setScrapeError(null);
        } catch (error) {
          setScrapeError(error instanceof Error ? error.message : "Could not load saved yacht.");
        } finally {
          setLoading(false);
        }
      })();
    }
  }, [shareSearch]);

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
    const index = catalog.findIndex((y) => y.id === yachtId);
    if (index < 0) return;
    const yacht = catalog[index];
    const remaining = catalog.filter((y) => y.id !== yachtId);
    if (yachtId === leftId) setLeftId(remaining.find(y => y.id !== rightId)?.id ?? "");
    if (yachtId === rightId) setRightId(remaining.find(y => y.id !== leftId)?.id ?? "");
    setCatalog(remaining);
    setRemoved({ yacht, index, leftId, rightId });
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setRemoved(null), 5000);
  };

  const undoRemove = () => {
    if (!removed) return;
    const snapshot = removed;
    setCatalog(previous => {
      if (previous.some(y => y.id === snapshot.yacht.id)) return previous;
      const next = [...previous];
      next.splice(Math.min(snapshot.index, next.length), 0, snapshot.yacht);
      return next;
    });
    setLeftId(snapshot.leftId);
    setRightId(snapshot.rightId);
    setRemoved(null);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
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

  const selectFleetBoat = useCallback((slug: string, slot: "a" | "b") => {
    const other = catalog.find(y => y.id === (slot === "a" ? rightId : leftId));
    if (other && publishedFleetSlugFromUrl(other.url) === slug) {
      setSlotErrors(previous => ({ ...previous, [slot]: { message: "Pick two different yachts.", recoverable: false } }));
      return;
    }
    const fresh = listingFromFleetSlug(slug);
    if (!fresh) {
      setSlotErrors(previous => ({ ...previous, [slot]: { message: "That boat is not in the fleet.", recoverable: false } }));
      return;
    }
    setSlotErrors(previous => ({ ...previous, [slot]: undefined }));
    setCatalog(previous => {
      const match = previous.find(y => isSameListing(y.url, fresh.url));
      const yacht: YachtListing = match ? { ...fresh, id: match.id } : fresh;
      if (match) {
        for (const field of match.edited ?? []) {
          Object.assign(yacht, { [field]: match[field as keyof YachtListing] });
        }
        yacht.edited = match.edited ?? [];
      }
      const selectedId = slotIdAfterImport(slot === "a" ? leftId : rightId, { ok: true, yachtId: yacht.id });
      if (slot === "a") setLeftId(selectedId); else setRightId(selectedId);
      return match ? previous.map(y => y.id === match.id ? yacht : y) : [...previous, yacht];
    });
    if (slot === "a") setUrlLeft(""); else setUrlRight("");
    rawUrlRef.current[slot] = "";
  }, [catalog, leftId, rightId]);

  const shareSlots = leftYacht && rightYacht
    ? {
        a: { url: leftYacht.url, savedImportId: leftYacht.savedImportId },
        b: { url: rightYacht.url, savedImportId: rightYacht.savedImportId },
      }
    : null;

  const shareNote = shareSlots
    ? buildCompareShareLink("https://grayyachts.com", shareSlots, isPublishedFleetSlug).note
    : null;

  const showShareToast = (title: string, detail: string) => {
    setShareToast({ title, detail });
    if (shareToastTimer.current) window.clearTimeout(shareToastTimer.current);
    shareToastTimer.current = window.setTimeout(() => setShareToast(null), 3000);
  };

  const shareComparison = async () => {
    if (!leftYacht || !rightYacht) return;
    const link = buildCompareShareLink(window.location.origin, {
      a: { url: leftYacht.url, savedImportId: leftYacht.savedImportId },
      b: { url: rightYacht.url, savedImportId: rightYacht.savedImportId },
    }, isPublishedFleetSlug);
    if (link.path === "/compare") {
      showShareToast(IMPORTED_LISTING_SHARE_NOTE, "");
      return;
    }
    try {
      await navigator.clipboard.writeText(link.href);
      showShareToast("Link copied", link.label);
    } catch {
      showShareToast("Could not copy the link", link.label);
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-bg-primary">
      <div className="mx-auto min-w-0 max-w-7xl px-4 pb-24 pt-32 sm:px-10">
        <div className="mb-10">
          <h1 className="font-[family-name:var(--font-cormorant)] text-4xl font-light tracking-wide text-text-primary sm:text-5xl">
            Compare yachts
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-text-secondary">
            {COMPARE_INTRO}
          </p>
        </div>

        {/* ── Catalog rail. Anything added through the URL box below lands   */}
        {/*    here automatically — it renders straight off `catalog` state.  */}


        {/* ── Quick Compare via URLs ── */}
        <div className="mb-8 min-w-0 rounded-xl border border-border bg-bg-card p-4 sm:p-6">
          <h2 className="mb-1 text-sm font-semibold text-text-primary">
            Add yachts to compare
          </h2>
          <p className="mb-4 text-xs text-text-secondary">
            Paste one or two listing links to get started.
          </p>

          <div className="flex min-w-0 flex-col items-stretch gap-3 lg:flex-row lg:items-start">
            {/* Left URL */}
            <div className="min-w-0 flex-1" ref={recentRefA}>
              <label className="mb-1.5 block text-xs font-medium text-text-secondary" htmlFor="compare-url-1">
                Yacht 1
              </label>
              <div className="relative">
                <div className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-bg-secondary px-3 transition-colors focus-within:border-gold">
                  <Link2 className="h-4 w-4 shrink-0 text-text-secondary" />
                  <input
                    id="compare-url-1"
                    type="url"
                    aria-label="Yacht 1 listing URL"
                    aria-invalid={slotErrors.a ? true : undefined}
                    aria-describedby={slotErrors.a ? "compare-url-1-error" : undefined}
                    disabled={loadingLeft || loadingRight}
                    value={urlLeft}
                    onChange={(e) => {
                      rawUrlRef.current.a = e.target.value;
                      setUrlLeft(e.target.value);
                      if (slotErrors.a) setSlotErrors(previous => ({ ...previous, a: undefined }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && urlLeft.trim())
                        loadUrlToSlot(urlLeft, "a", setLoadingLeft, setUrlLeft);
                    }}
                    placeholder="Paste the first listing link"
                    className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-text-primary placeholder:text-text-secondary/40 focus:outline-none"
                  />
                  {loadingLeft && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gold" />
                  )}
                  <button
                    type="button"
                    aria-expanded={openRecentSlot === "a"}
                    aria-haspopup="listbox"
                    disabled={loadingLeft || loadingRight}
                    onClick={() =>
                      setOpenRecentSlot((s) => (s === "a" ? null : "a"))
                    }
                    className={cn(
                      "inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md border border-border/60 bg-bg-primary/60 px-3 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold disabled:cursor-not-allowed disabled:opacity-40",
                      focusRing,
                    )}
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
              <FleetPicker
                slot="a"
                otherSlug={publishedFleetSlugFromUrl(rightYacht?.url ?? "")}
                disabled={loadingLeft || loadingRight}
                onSelect={(slug) => selectFleetBoat(slug, "a")}
              />
              {slotErrors.a && (
                <p id="compare-url-1-error" role="alert" className="mt-1.5 text-sm text-error">{slotErrors.a.message}</p>
              )}
              {loadingLeft && <p className="mt-1.5 text-sm text-gold">Reading the listing and saving photos…</p>}
            </div>

            <div className="flex items-center justify-center lg:px-2 lg:pt-8">
              <span className="text-xs font-medium text-text-secondary">vs</span>
            </div>

            {/* Right URL */}
            <div className="min-w-0 flex-1" ref={recentRefB}>
              <label className="mb-1.5 block text-xs font-medium text-text-secondary" htmlFor="compare-url-2">
                Yacht 2
              </label>
              <div className="relative">
                <div className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-bg-secondary px-3 transition-colors focus-within:border-gold">
                  <Link2 className="h-4 w-4 shrink-0 text-text-secondary" />
                  <input
                    id="compare-url-2"
                    type="url"
                    aria-label="Yacht 2 listing URL"
                    aria-invalid={slotErrors.b ? true : undefined}
                    aria-describedby={slotErrors.b ? "compare-url-2-error" : undefined}
                    disabled={loadingLeft || loadingRight}
                    value={urlRight}
                    onChange={(e) => {
                      rawUrlRef.current.b = e.target.value;
                      setUrlRight(e.target.value);
                      if (slotErrors.b) setSlotErrors(previous => ({ ...previous, b: undefined }));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && urlRight.trim())
                        loadUrlToSlot(urlRight, "b", setLoadingRight, setUrlRight);
                    }}
                    placeholder="Paste the second listing link"
                    className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-text-primary placeholder:text-text-secondary/40 focus:outline-none"
                  />
                  {loadingRight && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gold" />
                  )}
                  <button
                    type="button"
                    aria-expanded={openRecentSlot === "b"}
                    aria-haspopup="listbox"
                    disabled={loadingLeft || loadingRight}
                    onClick={() =>
                      setOpenRecentSlot((s) => (s === "b" ? null : "b"))
                    }
                    className={cn(
                      "inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md border border-border/60 bg-bg-primary/60 px-3 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold disabled:cursor-not-allowed disabled:opacity-40",
                      focusRing,
                    )}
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
              <FleetPicker
                slot="b"
                otherSlug={publishedFleetSlugFromUrl(leftYacht?.url ?? "")}
                disabled={loadingLeft || loadingRight}
                onSelect={(slug) => selectFleetBoat(slug, "b")}
              />
              {slotErrors.b && (
                <p id="compare-url-2-error" role="alert" className="mt-1.5 text-sm text-error">{slotErrors.b.message}</p>
              )}
              {loadingRight && <p className="mt-1.5 text-sm text-gold">Reading the listing and saving photos…</p>}
            </div>

            <button
              type="button"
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
              className={cn(
                "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-gold px-6 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover disabled:cursor-not-allowed disabled:opacity-40 lg:mt-6 lg:self-start",
                focusRing,
              )}
            >
              {loadingLeft || loadingRight ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              {loadingLeft || loadingRight ? "Importing…" : "Compare"}
            </button>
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
        {catalogReady && (
          <CatalogStrip
            catalog={catalog}
            leftId={leftId}
            rightId={rightId}
            onAssign={handleAssign}
            onRemove={handleRemove}
          />
        )}

        {/* ── Error banner ── */}
        {scrapeError && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-error/30 bg-error/5 px-5 py-3">
            <AlertTriangle className="h-4 w-4 shrink-0 text-error" />
            <span className="text-sm text-error">{scrapeError}</span>
            <button
              type="button"
              onClick={() => setScrapeError(null)}
              className={cn("ml-auto inline-flex min-h-11 items-center px-2 text-sm text-text-secondary hover:text-text-primary", focusRing)}
            >
              Dismiss
            </button>
          </div>
        )}

        {catalogReady && (leftYacht && rightYacht ? <>
        <div className="mb-5 border-b border-border pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-medium text-text-primary">Side-by-side comparison</h2>
            {SHOW_INTERNAL_REVIEW && (
              <span className="text-xs text-text-secondary">{bothReady ? "Both yachts reviewed" : "Check listing details before sharing"}</span>
            )}
          </div>
          <div className="mt-3">
            <button
              type="button"
              onClick={() => { void shareComparison(); }}
              className={cn(
                "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-gold bg-transparent px-4 text-sm font-medium text-gold transition-colors hover:bg-gold/10",
                focusRing,
              )}
            >
              <Link2 className="h-4 w-4 shrink-0" aria-hidden />
              Share this comparison
            </button>
            {shareNote && (
              <p className="mt-2 text-xs text-text-secondary">{shareNote}</p>
            )}
          </div>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-text-secondary">
          <span className="text-gold" aria-hidden>▲</span> marks the better confirmed value. Sold prices and estimates are not marked.
        </p>

        <div className="mb-6 flex items-center justify-center">
          <button
            type="button"
            onClick={handleSwap}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold",
              focusRing,
            )}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            Swap sides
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
          <p className="mt-2 text-sm text-text-secondary">{catalog.length ? "Select yacht 1 and yacht 2 above, or add another listing link." : "Paste a listing link above. Your saved yachts will be here when you return on this browser."}</p>
        </div>)}

        {/* ── Manage catalog link ── */}
        <div className="mt-12 flex items-center justify-center border-t border-border pt-6">
          <Link
            href="/catalog"
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-bg-card px-5 text-sm font-medium text-text-secondary transition-colors hover:border-gold/50 hover:text-gold",
              focusRing,
            )}
          >
            <Ship className="h-4 w-4" />
            Manage saved yachts
            {catalogReady && (
              <span className="rounded-full bg-bg-secondary px-2 py-0.5 text-[10px] font-semibold text-text-primary">
                {catalog.length}
              </span>
            )}
          </Link>
        </div>
      </div>
      {removed && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-1/2 z-50 flex w-[min(100%-2rem,28rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-gold/40 bg-[#060a12]/90 px-4 py-2 text-sm text-text-primary shadow-[0_24px_60px_rgba(0,0,0,0.45)] backdrop-blur-xl"
        >
          <p className="min-w-0 flex-1 break-words">Removed {removed.yacht.name}.</p>
          <button type="button" onClick={undoRemove} className={cn("inline-flex min-h-11 shrink-0 items-center px-3 font-semibold text-gold", focusRing)}>
            Undo
          </button>
        </div>
      )}
      {shareToast && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "fixed left-1/2 z-50 w-[min(100%-2rem,28rem)] -translate-x-1/2 rounded-xl border border-gold/40 bg-[#060a12]/90 px-4 py-3 text-center shadow-[0_24px_60px_rgba(0,0,0,0.45)] backdrop-blur-xl",
            removed ? "bottom-20" : "bottom-4",
          )}
        >
          <p className="text-sm text-text-primary">{shareToast.title}</p>
          {shareToast.detail && (
            <p className="mt-1 break-all text-xs text-text-secondary">{shareToast.detail}</p>
          )}
        </div>
      )}
    </div>
  );
}
