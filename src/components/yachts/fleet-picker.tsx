"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Ship } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  FLEET_PICKER_IN_OTHER_SLOT,
  fleetPickerChoices,
  type FleetPickerRow,
} from "@/lib/compare-fleet";

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold";

/**
 * "Pick from Gray Yachts fleet" for one compare slot. The boat already in the
 * other slot is visible, greyed, and cannot be chosen.
 */
export function FleetPicker({
  slot,
  otherSlug,
  disabled,
  onSelect,
}: {
  slot: "a" | "b";
  otherSlug: string | null;
  disabled?: boolean;
  onSelect: (slug: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const rows = useMemo(() => fleetPickerChoices(otherSlug), [otherSlug]);
  const busy = disabled === true;
  // Close during render when an import starts, instead of from an effect.
  if (busy && open) setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    const first = rows.findIndex((row) => !row.disabled);
    optionRefs.current[first >= 0 ? first : 0]?.focus();
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, rows]);

  const enabledIndexes = () => rows.flatMap((row, index) => (row.disabled ? [] : [index]));

  const move = (delta: number) => {
    const enabled = enabledIndexes();
    if (enabled.length === 0) return;
    const current = optionRefs.current.findIndex((element) => element === document.activeElement);
    const position = enabled.indexOf(current);
    const next = enabled[(position + delta + enabled.length) % enabled.length];
    optionRefs.current[next]?.focus();
  };

  const focusEdge = (edge: "first" | "last") => {
    const enabled = enabledIndexes();
    if (enabled.length === 0) return;
    const index = edge === "first" ? enabled[0] : enabled[enabled.length - 1];
    optionRefs.current[index]?.focus();
  };

  const choose = (row: FleetPickerRow) => {
    if (row.disabled || busy) return;
    setOpen(false);
    onSelect(row.slug);
    buttonRef.current?.focus();
  };

  return (
    <div ref={rootRef} className="relative mt-2">
      <button
        ref={buttonRef}
        id={`fleet-picker-${slot}`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={busy}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={cn(
          "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-gold bg-transparent px-3 text-sm font-medium text-gold transition-colors hover:bg-gold/10 disabled:cursor-not-allowed disabled:opacity-40",
          focusRing,
        )}
      >
        <Ship className="h-4 w-4 shrink-0" aria-hidden />
        Pick from Gray Yachts fleet
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && (
        <div
          id={menuId}
          role="listbox"
          aria-label="Gray Yachts fleet"
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Home") {
              event.preventDefault();
              focusEdge("first");
            } else if (event.key === "End") {
              event.preventDefault();
              focusEdge("last");
            }
          }}
          className="absolute left-0 right-0 top-full z-30 mt-2 max-h-72 overflow-y-auto overflow-x-hidden rounded-lg border border-[#C9A96E] bg-[#060a12]/95 shadow-[0_24px_60px_rgba(0,0,0,0.45)] backdrop-blur-xl"
        >
          {rows.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-text-secondary">No fleet boats to show.</p>
          ) : (
            <ul className="py-1">
              {rows.map((row, index) => (
                <li key={row.slug}>
                  <button
                    ref={(element) => {
                      optionRefs.current[index] = element;
                    }}
                    type="button"
                    role="option"
                    aria-selected={false}
                    aria-disabled={row.disabled}
                    disabled={row.disabled}
                    onClick={() => choose(row)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left transition-colors hover:bg-gold/10 disabled:cursor-not-allowed disabled:opacity-40",
                      focusRing,
                    )}
                  >
                    {/* Local fleet photo. The row's name is the accessible label. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={row.image}
                      alt=""
                      className="h-9 w-12 shrink-0 rounded-md object-cover"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-white">{row.name}</span>
                    {row.disabled && (
                      <span className="shrink-0 text-[10px] font-medium text-text-secondary">
                        {FLEET_PICKER_IN_OTHER_SLOT}
                      </span>
                    )}
                    <span className="shrink-0 text-sm text-gold">{row.price}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
