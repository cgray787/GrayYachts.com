"use client";

import { ArrowRight, Folder } from "lucide-react";
import { CLIENT_FOLDERS } from "@/lib/portal/access";
import { INQUIRIES_LABEL, deltaText, type Kpi, type MarketingView, type SourceLine } from "@/lib/portal/marketing";
import { shortDate } from "@/lib/portal/ui";
import { cn } from "@/lib/utils";

const serif = "font-[family-name:var(--font-cormorant)] lining-nums";
const glass =
  "min-w-0 rounded-2xl border border-[rgba(175,198,238,.18)] bg-[linear-gradient(150deg,rgba(148,178,230,.13),rgba(70,100,155,.07)_45%,rgba(201,169,110,.05))] shadow-[inset_0_1px_0_rgba(255,255,255,.12),0_18px_44px_rgba(0,0,0,.3)] backdrop-blur-[22px] backdrop-saturate-[1.3] @3xl:rounded-[18px]";
const pad = "p-[18px] @3xl:px-8 @3xl:py-7";
const heading = cn(serif, "text-[25px] font-medium leading-tight text-text-primary @3xl:text-3xl");
const line = "border-[rgba(170,190,225,.16)]";
const soft = "text-[#d3dbe7]";
const count = (n: number) => n.toLocaleString("en-US");

/** Blue and gold light behind the glass cards. */
export const MARKETING_GLOW =
  "bg-[radial-gradient(900px_700px_at_88%_10%,rgba(201,169,110,.15),transparent_70%),radial-gradient(1100px_900px_at_32%_35%,rgba(44,98,178,.27),transparent_70%),radial-gradient(1000px_800px_at_78%_90%,rgba(38,84,160,.24),transparent_70%)]";

interface MarketingTabProps {
  /** Null when it could not be loaded. */
  marketing: MarketingView | null;
  onOpenDocuments: () => void;
}

export function MarketingTab({ marketing, onOpenDocuments }: MarketingTabProps) {
  const month = marketing?.month ?? null;
  const price = marketing?.askingPrice ?? null;
  return (
    <section className="@container">
      <div className="grid gap-3 @3xl:gap-6">
        {month ? (
          <>
            <div className="mb-0.5 @3xl:flex @3xl:items-baseline @3xl:justify-between @3xl:gap-6">
              <h2 className={cn(serif, "text-[34px] font-normal leading-[1.12] text-text-primary @3xl:text-5xl")}>{month.title}</h2>
              <p className={cn(soft, "mt-1 text-[15px] @3xl:mt-0 @3xl:text-base")}>
                Updated monthly · <span className="whitespace-nowrap">Last updated {shortDate(month.updatedAt)}</span>
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4 @3xl:gap-6">
              {month.kpis.map((kpi) => <KpiCard key={kpi.label} kpi={kpi} />)}
            </div>
            {month.sources.length > 0 && <SourcesCard sources={month.sources} />}
          </>
        ) : (
          <div className={cn(glass, pad)}>
            <h2 className={heading}>{marketing ? "Your monthly numbers are on the way" : "Your numbers can\u2019t be loaded right now"}</h2>
            <p className={cn(soft, "mt-2 text-base leading-relaxed")}>
              {marketing
                ? "Your boat\u2019s monthly marketing numbers will appear here once they are published."
                : "Please try again in a few minutes."}
            </p>
          </div>
        )}

        {(month?.note || price) && (
          <div className={cn("grid gap-3 @3xl:gap-6", month?.note && price && "@3xl:grid-cols-2")}>
            {month?.note && (
              <div className={cn(glass, pad, "border-gold/45 bg-[linear-gradient(150deg,rgba(201,169,110,.17),rgba(80,105,155,.08)_60%)]")}>
                <h3 className={heading}>Update from Connor</h3>
                <p className="mt-2 whitespace-pre-line break-words text-lg leading-normal text-text-primary @3xl:mt-3 @3xl:text-xl">{month.note}</p>
              </div>
            )}
            {price && (
              <div className={cn(glass, pad)}>
                <h3 className={cn(soft, "text-base @3xl:text-lg")}>Asking price</h3>
                <p className="mb-1.5 mt-1 text-[42px] font-semibold leading-[1.1] tracking-tight text-text-primary @3xl:text-5xl">${count(price.usd)}</p>
                {price.change && <p className={cn(soft, "break-words text-[14.5px] @3xl:text-base")}>{price.change}</p>}
              </div>
            )}
          </div>
        )}

        {/* The button covers the card, so a tap anywhere on it opens the folders. */}
        <div className={cn(glass, "relative flex flex-wrap items-center gap-x-3.5 gap-y-3 p-[18px] transition-colors focus-within:border-gold/45 hover:border-gold/45 @3xl:flex-nowrap @3xl:gap-5 @3xl:px-8 @3xl:py-6")}>
          <Folder className="h-8 w-8 shrink-0 text-gold-hover" strokeWidth={1.5} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h3 className={heading}>Documents</h3>
            <p className={cn(soft, "mt-0.5 text-base @3xl:text-lg")}>Your {CLIENT_FOLDERS.length} folders, all in one place</p>
          </div>
          <button
            type="button"
            onClick={onOpenDocuments}
            className={cn(line, "flex basis-full cursor-pointer items-center justify-between gap-2.5 whitespace-nowrap border-t pt-3 text-lg font-semibold text-gold-hover after:absolute after:inset-0 after:rounded-2xl @3xl:basis-auto @3xl:border-0 @3xl:pt-0 @3xl:text-xl")}
          >
            Open documents
            <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}

function KpiCard({ kpi: { label, value, delta } }: { kpi: Kpi }) {
  const text = value === null ? null : count(value);
  return (
    <div className={cn(glass, "px-[17px] py-3.5 @3xl:px-5 @3xl:py-6 @5xl:px-6")}>
      <p className={cn(soft, "text-base @3xl:text-lg")}>{label}</p>
      {text === null ? (
        <p className="mt-2 text-[15px] text-text-secondary">No number this month</p>
      ) : (
        <p
          className={cn(
            "mb-1 mt-0.5 font-semibold leading-[1.15] tracking-[-.035em] text-text-primary @3xl:text-[length:clamp(2.25rem,4.8cqw,5.75rem)]",
            // Six figures and up still fit two cards across a phone.
            text.length > 6 ? "text-[32px]" : "text-[42px]",
          )}
        >
          {text}
        </p>
      )}
      {delta && (
        <p className={cn("text-[15px] font-medium leading-[1.35] @5xl:text-base", delta.direction === "up" ? "text-[#7fdcb0]" : soft)}>
          {delta.direction !== "same" && <span aria-hidden="true">{delta.direction === "up" ? "▲ " : "▼ "}</span>}
          {/* Keeps "last month" on one line. */}
          {deltaText(delta).replace("last month", "last\u00a0month")}
        </p>
      )}
    </div>
  );
}

function SourcesCard({ sources }: { sources: SourceLine[] }) {
  // Right-aligned figures in a box at the start of each wide column, as in the design.
  const figure = "block text-right @3xl:inline-block @3xl:min-w-20";
  const cell = cn(line, "border-t py-2.5 text-base leading-[1.35] text-text-primary @3xl:py-3 @3xl:text-lg");
  const top = cn(soft, "pb-2 text-left text-[15px] font-normal @3xl:text-base");
  return (
    <div className={cn(glass, "px-[18px] pb-2 pt-[18px] @3xl:px-8 @3xl:pb-4 @3xl:pt-7")}>
      <h3 className={heading}>Where buyers found your boat</h3>
      <table className="mt-2 w-full table-fixed border-collapse @3xl:mt-1">
        <thead>
          <tr>
            <th scope="col" className={cn(top, "@3xl:w-[53%]")}><span className="sr-only">Source</span></th>
            <th scope="col" className={cn(top, "w-16 @3xl:w-[27%]")}><span className={figure}>Views</span></th>
            <th scope="col" className={cn(top, "w-20 @3xl:w-[20%]")}><span className={figure}>{INQUIRIES_LABEL}</span></th>
          </tr>
        </thead>
        <tbody>
          {sources.map((s) => (
            <tr key={s.key}>
              <th scope="row" className={cn(cell, "text-balance text-left font-medium")}>
                {s.label}
                {s.subtitle && <small className="mt-0.5 block text-wrap text-sm font-normal text-[#c6d0df] @3xl:ml-2.5 @3xl:mt-0 @3xl:inline @3xl:text-base">{s.subtitle}</small>}
              </th>
              {[s.views, s.inquiries].map((n, i) => (
                <td key={i} className={cn(cell, "font-semibold tabular-nums")}>
                  <span className={figure}>{n === null ? <><span aria-hidden="true">–</span><span className="sr-only">No number</span></> : count(n)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
