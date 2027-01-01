"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { METRICS, RANGES, dayText, hasDaily, listingView, metricLabel, type Listing, type ListingView } from "@/lib/portal/listing";
import { mailBroker } from "@/lib/portal/records";
import { cn } from "@/lib/utils";

const card = "rounded-xl border border-border bg-bg-card p-5";
const serif = "font-[family-name:var(--font-cormorant)]";
const count = (n: number) => n.toLocaleString("en-US");

export function ListingPerformance({ listing }: { listing: Listing | null }) {
  const [range, setRange] = useState<number>(30);
  const view = useMemo(() => listing && listingView(listing, range), [listing, range]);
  if (!listing || !view) {
    return (
      <p className={cn(card, "text-sm text-text-secondary")}>
        Your listing&apos;s numbers can&apos;t be loaded right now. Please try again in a few minutes.
      </p>
    );
  }
  const { status } = listing;
  const facts = [
    status.asking_price_usd ? `Listed at $${count(status.asking_price_usd)}` : null,
    status.listed_on ? `On the market since ${dayText(status.listed_on, true)}` : null,
  ].filter(Boolean);
  const tiles = [
    view.totals.views && { label: "Total views", ...view.totals.views },
    view.totals.inquiries && { label: "Buyer inquries", ...view.totals.inquiries },
    status.showings !== null && { label: "Showings", value: status.showings, note: "Since listing" },
    status.offers !== null && { label: "Offers", value: status.offers, note: "Since listing" },
  ].filter((t) => t !== null && t !== false);

  return (
    <section>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className={cn(serif, "text-3xl font-light text-text-primary")}>Listing Performance</h2>
          {facts.length > 0 && <p className="mt-1 text-sm text-text-secondary">{facts.join(". ")}.</p>}
          {status.listing_slug && (
            <Link href={`/fleet/${status.listing_slug}`} className="mt-1 inline-block py-1 text-sm text-gold transition-colors hover:text-gold-hover">
              See your public listing
            </Link>
          )}
        </div>
        {hasDaily(listing) && (
          <div role="group" aria-label="Days shown" className="flex w-full overflow-hidden rounded-lg border border-border sm:w-auto">
            {RANGES.map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={range === days}
                onClick={() => setRange(days)}
                className={cn("min-h-11 flex-1 whitespace-nowrap px-4 text-sm font-medium transition-colors", range === days ? "bg-gold text-bg-primary" : "text-text-secondary hover:text-text-primary")}
              >
                {days} days
              </button>
            ))}
          </div>
        )}
      </div>

      {tiles.length > 0 && <div className={cn("grid grid-cols-2 gap-4", tiles.length === 4 && "lg:grid-cols-4", tiles.length === 3 && "lg:grid-cols-3")}>
        {tiles.map((tile) => (
          <div key={tile.label} className={card}>
            <p className="text-sm text-text-secondary">{tile.label}</p>
            <p className="mt-1 text-3xl font-semibold text-text-primary">{count(tile.value)}</p>
            <p className="mt-1 text-xs text-text-secondary">{tile.note}</p>
          </div>
        ))}
      </div>}

      {view.lines.length > 0 && <ViewsChart view={view} />}

      <div className={cn("mt-4 grid gap-4 md:grid-cols-2", view.boxes.length % 4 === 0 ? "xl:grid-cols-4" : "lg:grid-cols-3")}>
        {view.boxes.map((box) => (
          <div key={box.key} className={card}>
            <h3 className="flex items-center gap-2 font-semibold text-text-primary">
              <LineKey color={box.color} dash={box.dash} />
              {box.label}
            </h3>
            {box.about && <p className="mt-1 text-xs text-text-secondary">{box.about}</p>}
            {box.basis === "none" ? (
              <p className="mt-4 border-t border-border pt-4 text-sm text-text-secondary">No numbers yet.</p>
            ) : (
              <dl className="mt-3">
                {METRICS.filter((m) => box.figures[m] !== null).map((m) => (
                  <div key={m} className="flex justify-between gap-3 border-t border-border py-2.5 text-sm">
                    <dt className="text-text-secondary">{metricLabel(box.key, m)}</dt>
                    <dd className="font-semibold text-text-primary">{count(box.figures[m] ?? 0)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {box.dates && <p className="border-t border-border pt-2.5 text-xs text-text-secondary">{box.dates}</p>}
          </div>
        ))}
      </div>

      {status.note?.trim() && (
        <div className={cn(card, "mt-4 border-gold/40")}>
          <h3 className="font-semibold text-text-primary">Update from Connor</h3>
          <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-text-primary">{status.note.trim()}</p>
          {status.note_updated_at && (
            <p className="mt-2 text-xs text-text-secondary">
              {new Date(status.note_updated_at).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" })}
            </p>
          )}
        </div>
      )}
      <p className="mt-5 text-sm text-text-secondary">
        Questions about your listing?{" "}
        <a href={mailBroker("My listing")} className="text-gold transition-colors hover:text-gold-hover">Email Connor</a>
      </p>
    </section>
  );
}

function LineKey({ color, dash }: { color: string; dash?: string }) {
  return (
    <svg width="22" height="4" aria-hidden="true" className="shrink-0">
      <line x1="0" x2="22" y1="2" y2="2" stroke={color} strokeWidth="3" strokeDasharray={dash} />
    </svg>
  );
}

/** A path that breaks where a day has no figure, so a gap never looks like a zero. */
function segments(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let open = false;
  return values.map((v, i) => {
    if (v === null) { open = false; return ""; }
    const step = `${open ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    // A lone day would draw nothing, so give it a dot of line.
    const lone = !open && (values[i + 1] ?? null) === null;
    open = true;
    return step + (lone ? "h0.1" : "");
  }).join("");
}

function ViewsChart({ view }: { view: ListingView }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.round(entry.contentRect.width))));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const { days, lines } = view;
  const height = width < 560 ? 210 : 260;
  const left = 40, right = 86, top = 12, bottom = 26;
  const most = Math.max(1, ...lines.flatMap((l) => l.values.map((v) => v ?? 0)));
  const step = [1, 2, 5, 10, 20, 25, 50].flatMap((n) => [n, n * 100, n * 10_000]).sort((a, b) => a - b).find((n) => n * 4 >= most) ?? Math.ceil(most / 4);
  const x = (i: number) => left + (i * (width - left - right)) / Math.max(1, days.length - 1);
  const y = (v: number) => height - bottom - (v * (height - top - bottom)) / (step * 4);
  // Names sit at each line's last figure, moved apart when they would touch.
  const names = lines.map((l) => {
    const last = l.values.findLastIndex((v) => v !== null);
    return { ...l, last, spot: y(l.values[last] ?? 0) };
  }).sort((a, b) => a.spot - b.spot);
  names.forEach((n, i) => { if (i > 0) n.spot = Math.max(n.spot, names[i - 1].spot + 15); });
  const show = at === null ? null : Math.min(at, days.length - 1);

  return (
    <div className={cn(card, "mt-4")}>
      <h3 className="font-semibold text-text-primary">Views each day</h3>
      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-text-secondary">
        {lines.map((l) => <li key={l.key} className="flex items-center gap-2"><LineKey color={l.color} dash={l.dash} />{l.label}</li>)}
      </ul>
      <div ref={box} className="relative mt-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block w-full touch-pan-y"
          role="img"
          aria-label={`Views each day from ${lines.map((l) => l.label).join(", ")}. The table below has every number.`}
          onPointerMove={(e) => {
            const spot = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - spot.left) / spot.width) * width;
            setAt(Math.max(0, Math.min(days.length - 1, Math.round(((px - left) / (width - left - right)) * (days.length - 1)))));
          }}
          onPointerLeave={() => setAt(null)}
        >
          {[0, 1, 2, 3, 4].map((k) => (
            <g key={k}>
              <line x1={left} x2={width - right} y1={y(k * step)} y2={y(k * step)} stroke="var(--border, #1e293b)" />
              <text x={left - 8} y={y(k * step) + 4} textAnchor="end" className="fill-text-secondary text-xs">{count(k * step)}</text>
            </g>
          ))}
          {[0, Math.floor((days.length - 1) / 2), days.length - 1].map((i, k) => (
            <text key={k} x={x(i)} y={height - 6} textAnchor={k === 0 ? "start" : k === 1 ? "middle" : "end"} className="fill-text-secondary text-xs">{dayText(days[i])}</text>
          ))}
          {show !== null && <line x1={x(show)} x2={x(show)} y1={top} y2={height - bottom} stroke="#64748b" />}
          {lines.map((l) => (
            <path key={l.key} d={segments(l.values, x, y)} fill="none" stroke={l.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={l.dash} />
          ))}
          {names.map((n) => (
            <text key={n.key} x={x(n.last) + 9} y={n.spot + 4} className="fill-text-primary text-xs">{n.label}</text>
          ))}
        </svg>
        {show !== null && (
          <div
            className="pointer-events-none absolute top-6 z-10 min-w-36 rounded-lg border border-border-light bg-bg-secondary px-3 py-2 text-xs text-text-secondary"
            style={{ left: Math.min(x(show) + 12, width - 160) }}
          >
            {dayText(days[show])}
            {lines.map((l) => (
              <p key={l.key} className="mt-1 flex items-center justify-between gap-4">
                <span className="flex items-center gap-2"><LineKey color={l.color} dash={l.dash} />{l.label}</span>
                <b className="text-text-primary">{l.values[show] === null ? "No number" : count(l.values[show] ?? 0)}</b>
              </p>
            ))}
          </div>
        )}
      </div>
      <details className="mt-2 text-sm text-text-secondary">
        <summary className="cursor-pointer py-2.5">See the numbers as a table</summary>
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-right">
            <thead><tr><th className="py-1.5 text-left font-medium">Day</th>{lines.map((l) => <th key={l.key} className="py-1.5 pl-3 font-medium">{l.label}</th>)}</tr></thead>
            <tbody>
              {days.map((d, i) => (
                <tr key={d} className="border-t border-border">
                  <td className="py-1.5 text-left">{dayText(d)}</td>
                  {lines.map((l) => <td key={l.key} className="py-1.5 pl-3 text-text-primary">{l.values[i] === null ? "" : count(l.values[i] ?? 0)}</td>)}
                </tr>
              )).reverse()}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
