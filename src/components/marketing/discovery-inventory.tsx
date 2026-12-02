import Link from "next/link";

// Public /yachts collection CTA. The dated third-party inventory snapshot is
// kept in the repo for internal reference only and is not rendered on this
// page, so listing records stay intact without leaking third-party listing
// URLs or images into public HTML.
export default function DiscoveryInventory() {
  return (
    <div className="border border-[#172c3b]/20 bg-white/60 px-6 py-10 md:px-10">
      <p className="font-[family-name:var(--font-cormorant)] text-3xl leading-tight md:text-4xl">
        Current listings, plus boats Connor can source for you.
      </p>
      <p className="mt-5 max-w-2xl text-sm leading-7 opacity-80">
        Browse Gray Yachts brokerage boats on the fleet page, or tell Connor what you want to find — brand, size, waters, and how you plan to use the boat. Availability, price, and configuration are confirmed directly with him.
      </p>
      <div className="mt-8 flex flex-wrap gap-4">
        <Link
          href="/fleet"
          className="inline-flex min-h-12 items-center border border-[#172c3b] bg-[#172c3b] px-7 py-3 text-xs font-semibold uppercase tracking-[.15em] text-white"
        >
          View current listings
        </Link>
        <Link
          href="/brands"
          className="inline-flex min-h-12 items-center border border-[#172c3b]/40 px-7 py-3 text-xs font-semibold uppercase tracking-[.15em]"
        >
          Explore featured brands
        </Link>
      </div>
      <p className="mt-8 max-w-3xl text-xs leading-6 opacity-70">
        Confirm price, status, configuration, and location with Connor before you travel to see a yacht.
      </p>
    </div>
  );
}
