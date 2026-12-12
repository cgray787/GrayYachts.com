"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** Slides up once the reader is past the hero, mirroring the NGY detail page. */
export function ListingStickyBar({
  name,
  price,
  brochureHref,
  compareHref,
}: {
  name: string;
  price: string;
  brochureHref?: string;
  compareHref?: string;
}) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > 700);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bg-secondary/95 backdrop-blur transition-transform duration-500 ${
        show ? "translate-y-0" : "translate-y-full"
      }`}
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 sm:py-3.5 lg:px-12">
        <div className="min-w-0">
          <p className="truncate font-[family-name:var(--font-cormorant)] text-lg font-light text-text-primary">
            {name}
          </p>
          <p className="text-xs text-gold">{price}</p>
        </div>
        <div className="flex min-w-0 items-center gap-2 sm:shrink-0 sm:gap-3">
          {brochureHref && (
            <a
              href={brochureHref}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden border border-border-light px-5 py-2.5 text-[10px] font-semibold tracking-[0.2em] text-text-secondary transition-colors duration-300 hover:border-gold hover:text-gold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold sm:inline-block"
            >
              BROCHURE
            </a>
          )}
          {compareHref && (
            <Link
              href={compareHref}
              className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center whitespace-nowrap border border-gold bg-transparent px-2 py-2.5 text-center text-[10px] font-semibold tracking-[0.08em] text-gold transition-colors duration-300 hover:bg-gold/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold sm:flex-none sm:px-5 sm:tracking-[0.16em]"
            >
              Compare this boat
            </Link>
          )}
          {/* Anchors to the on-page inquiry form rather than a mailto:,
              which silently no-ops without a registered mail handler. */}
          <a
            href="#enquire"
            className="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center whitespace-nowrap bg-gold px-2 py-2.5 text-center text-[10px] font-semibold tracking-[0.08em] text-bg-primary transition-colors duration-300 hover:bg-gold-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold sm:flex-none sm:px-6 sm:tracking-[0.2em]"
          >
            CONTACT CONNOR
          </a>
        </div>
      </div>
    </div>
  );
}
