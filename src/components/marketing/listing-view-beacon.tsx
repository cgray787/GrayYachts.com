"use client";

import { useEffect, useRef } from "react";

const SLUG_RE = /^[a-z0-9-]+$/;

/**
 * Fires a single fire-and-forget view ping per slug per browser tab session.
 * Renders nothing; every failure mode (no sessionStorage, no fetch, no
 * sendBeacon) is swallowed so it can never affect the page around it.
 */
export function ListingViewBeacon({ slug }: { slug: string }) {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;

    try {
      if (!SLUG_RE.test(slug)) return;
      const storageKey = `gy_lv_${slug}`;
      if (sessionStorage.getItem(storageKey)) return;
      sessionStorage.setItem(storageKey, "1");

      const body = JSON.stringify({ slug });
      const url = "/api/listings/view";
      if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
      } else {
        fetch(url, {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body,
          credentials: "same-origin",
        }).catch(() => {});
      }
    } catch {
      // sessionStorage/fetch/sendBeacon can all be unavailable — never throw.
    }
  }, [slug]);

  return null;
}
