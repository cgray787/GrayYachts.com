// Shared fleet data + slide-list helpers.
// Used by the homepage (#fleet section, hero-only carousel) and the
// dedicated /fleet page (full grid + interior-only Step Inside gallery).

export type GalleryPhoto = {
  src: string;
  caption: string;
  /**
   * true = cabin / pilothouse / nav station / engine room — anywhere
   * you'd be after stepping aboard and into the boat. The Step Inside
   * carousel on /fleet filters to these. Defaults to false.
   */
  interior?: boolean;
};

export type Vessel = {
  name: string;
  slug?: string;        // links a vessel to its BrochureContent + /listings/<slug>.pdf
  year: number;
  make: string;
  length: string;
  location: string;
  price: string;
  image: string;
  gallery: GalleryPhoto[];
  href?: string;
  badge?: string;
  /**
   * Full URL to this vessel's published 360° walkthrough on grayyachts.media,
   * e.g. "https://grayyachts.media/360tour/<slug>". When set, the fleet card
   * shows a "360° TOUR" button. Leave unset until a tour is published.
   */
  tour3DUrl?: string;
  /**
   * Path to a self-hosted walkthrough video for this vessel, e.g.
   * "/listings/<slug>/walkthrough.mp4". Rendered as an inline player on the
   * vessel page under the gallery. Shot vertical (9:16), so the player is
   * capped to a phone-shaped column rather than stretched full width.
   */
  videoUrl?: string;
  /** Optional narrative description from Command Center gy_inventory. */
  description?: string;
  /** Optional engine / propulsion summary from Command Center gy_inventory. */
  engines?: string;
  /** Optional live inventory status from Command Center gy_inventory. */
  status?: "active" | "pending" | "sold" | "draft";
};

// Boats kept in the data but hidden from the public site and newsletter picks.
// Delete a boat's line, and its brochure line in public/.assetsignore, to show it again.
export const HIDDEN_SLUGS: string[] = [
  "dub-sea", "cobalt-293", // one boat: its listing, and its public/newsletter/brokerage photo folder
];

export function isHiddenSlug(slug?: string | null): boolean {
  return HIDDEN_SLUGS.includes(slug?.trim().toLowerCase() ?? "");
}

// Every boat, hidden ones included. Public code reads `vessels` below.
export const allVessels: Vessel[] = [
  {
    // Gray Yachts brokerage listing, entered Aug 21 2026.
    // Current brokerage record is authoritative for public advertising: 2023
    // Custom Norsco, 38'. A supplied WA registration shows a legacy 2007 DZP,
    // 32' record and is deliberately NOT used for year/builder/HIN claims here.
    // 2026-11-12: Connor approved matching the public ask to live YachtWorld
    // (10296777), $249,000 — was $300,000.
    name: "R/V Poulsbo",
    slug: "poulsbo",
    year: 2023,
    make: "Custom Norsco Aluminum Patrol",
    length: "38'",
    location: "Fall City, WA",
    price: "$249,000",
    image: "/listings/poulsbo/hero.jpg",
    href: "/listings/poulsbo.pdf",
    gallery: [
      { src: "/listings/poulsbo/hero.jpg", caption: "Dockside Bow Quarter" },
      { src: "/listings/poulsbo/g1.jpg", caption: "Aft Control Station" },
      { src: "/listings/poulsbo/i1.jpg", caption: "Cabin Work Space", interior: true },
      { src: "/listings/poulsbo/i2.jpg", caption: "Cabin Entry & Storage", interior: true },
      { src: "/listings/poulsbo/i3.jpg", caption: "Forward Crew Berths", interior: true },
      { src: "/listings/poulsbo/i4.jpg", caption: "Enclosed Head", interior: true },
      { src: "/listings/poulsbo/i5.jpg", caption: "Main Helm & Survey Electronics", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10202717), $95,000 — was $110,000.
    name: "S/Y Playa Linda",
    slug: "playa-linda",
    year: 1994,
    make: "Hunter Passage",
    length: "42'",
    location: "Seattle, WA",
    price: "$95,000",
    image: "/listings/playa-linda/hero.jpg",
    href: "/listings/playa-linda.pdf",
    gallery: [
      { src: "/listings/playa-linda/hero.jpg", caption: "At Her Berth" },
      { src: "/listings/playa-linda/g1.jpg", caption: "Main Salon", interior: true },
      { src: "/listings/playa-linda/g2.jpg", caption: "Nav Station", interior: true },
      { src: "/listings/playa-linda/g3.jpg", caption: "Cockpit & Tender" },
      { src: "/listings/playa-linda/i1.jpg", caption: "Master Cabin", interior: true },
      { src: "/listings/playa-linda/i2.jpg", caption: "Galley Storage", interior: true },
      { src: "/listings/playa-linda/i3.jpg", caption: "Engine Room", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    name: "S/V Seawulff",
    slug: "seawulff",
    year: 1981,
    make: "Wood Sloop",
    length: "34.5'",
    location: "Port Townsend, WA",
    price: "$35,000 OBO",
    image: "/listings/seawulff/hero.jpg",
    gallery: [
      { src: "/listings/seawulff/hero.jpg", caption: "Boat Haven Marina" },
    ],
    href: "/listings/seawulff.pdf",
    badge: "NEW LISTING",
  },
  {
    name: "M/Y Dub Sea",
    slug: "dub-sea",
    year: 2016,
    make: "Cobalt 293",
    length: "29'",
    location: "Seattle, WA",
    price: "$30,000",
    image: "/listings/dub-sea/hero.jpg",
    gallery: [
      { src: "/listings/dub-sea/hero.jpg", caption: "Dockside" },
      { src: "/listings/dub-sea/g1.jpg", caption: "At Sunset" },
      { src: "/listings/dub-sea/g2.jpg", caption: "Cockpit" },
      { src: "/listings/dub-sea/g3.jpg", caption: "Stern at Marina" },
    ],
    href: "/listings/dub-sea.pdf",
    badge: "NEW LISTING",
  },
  {
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10242450), $65,000 — was $100,000.
    name: "Yamaha 252SE",
    slug: "yamaha-252se",
    year: 2022,
    make: "Yamaha 252SE",
    length: "25'",
    location: "Renton, WA",
    price: "$65,000",
    href: "/listings/yamaha-252se.pdf",
    image: "/listings/yamaha-252se/hero.jpg",
    gallery: [
      { src: "/listings/yamaha-252se/hero.jpg", caption: "Profile View" },
      { src: "/listings/yamaha-252se/g1.jpg", caption: "Helm Seats" },
      { src: "/listings/yamaha-252se/g2.jpg", caption: "Helm Detail" },
      { src: "/listings/yamaha-252se/g3.jpg", caption: "Stern Quarter" },
    ],
    badge: "NEW LISTING",
  },
  {
    name: "M/Y Moby Dick",
    slug: "moby-dick",
    year: 2023,
    make: "Quicksilver 675 Weekend",
    length: "23'",
    location: "Seattle, WA",
    price: "$68,000",
    image: "/listings/moby-dick/hero.jpg",
    gallery: [
      { src: "/listings/moby-dick/hero.jpg", caption: "Underway" },
      { src: "/listings/moby-dick/g1.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/moby-dick/g2.jpg", caption: "V-Berth", interior: true },
      { src: "/listings/moby-dick/g3.jpg", caption: "From Above" },
      { src: "/listings/moby-dick/i1.jpg", caption: "Pilothouse Lounge", interior: true },
      { src: "/listings/moby-dick/i2.jpg", caption: "Helm View", interior: true },
    ],
    href: "/listings/moby-dick.pdf",
  },
  {
    name: "M/Y Neverland",
    slug: "neverland",
    // ⚠️ UNCONFIRMED — model ran 2012–2022; exact year not yet supplied by the
    // seller. NOT rendered in the brochure PDF, but it IS shown on the public
    // fleet card. Confirm with Connor before merging this vessel to main.
    year: 2019,
    make: "Bénéteau Antares 7",
    length: "24'6\"",
    location: "Seattle, WA",
    price: "$75,000",
    image: "/listings/neverland/hero.jpg",
    href: "/listings/neverland.pdf",
    gallery: [
      { src: "/listings/neverland/hero.jpg", caption: "Underway" },
      { src: "/listings/neverland/g1.jpg", caption: "Stern Quarter" },
      { src: "/listings/neverland/g2.jpg", caption: "Bow Profile" },
      { src: "/listings/neverland/i1.jpg", caption: "Helm & Garmin", interior: true },
      { src: "/listings/neverland/i2.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/neverland/i3.jpg", caption: "Cabin Dinette", interior: true },
      { src: "/listings/neverland/i4.jpg", caption: "Aft Cabin", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // ⚠️ NOT a Gray Yachts listing. This is Union Marine's boat,
    // listed on FB Marketplace. Brochure was built for a buyer-side client
    // presentation. Photos are captures of the seller's own listing images —
    // get originals + permission from Union Marine before any external use,
    // and do NOT publish this vessel to the live fleet as our own inventory.
    name: "Un Reel 2",
    slug: "un-reel-2",
    year: 2023,
    make: "Defiance San Juan 220",
    length: "24'6\"",
    location: "Tacoma, WA",
    price: "$70,000",
    image: "/listings/un-reel-2/hero.jpg",
    href: "/listings/un-reel-2.pdf",
    gallery: [
      { src: "/listings/un-reel-2/hero.jpg", caption: "Dockside, Tacoma" },
      { src: "/listings/un-reel-2/g1.jpg", caption: "Transom & Mercury 175XL" },
      { src: "/listings/un-reel-2/g2.jpg", caption: "Cockpit" },
      { src: "/listings/un-reel-2/i1.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/un-reel-2/i2.jpg", caption: "Dinette Converted", interior: true },
      { src: "/listings/un-reel-2/i3.jpg", caption: "Dinette & Galley", interior: true },
      { src: "/listings/un-reel-2/i4.jpg", caption: "Helm & Forward Berth", interior: true },
    ],
  },
  {
    // ⚠️ NOT a Gray Yachts listing. Victory Boats' boat, listed on FB
    // Marketplace at $64,862; $70,000 here is Connor's
    // presentation figure. Photos are captures of the seller's own listing
    // images — get originals + permission before external use, and do NOT
    // publish this vessel to the live fleet as our own inventory.
    name: "Jeanneau NC 695",
    slug: "jeanneau-nc-695",
    year: 2022,
    make: "Jeanneau NC 695",
    length: "24'5\"",
    location: "Tacoma, WA",
    price: "$70,000",
    image: "/listings/jeanneau-nc-695/hero.jpg",
    href: "/listings/jeanneau-nc-695.pdf",
    gallery: [
      { src: "/listings/jeanneau-nc-695/hero.jpg", caption: "Stern & Mercury 150" },
      { src: "/listings/jeanneau-nc-695/g1.jpg", caption: "Profile" },
      { src: "/listings/jeanneau-nc-695/g2.jpg", caption: "Cockpit & Sliding Door" },
      { src: "/listings/jeanneau-nc-695/i1.jpg", caption: "Helm & Garmin", interior: true },
      { src: "/listings/jeanneau-nc-695/i2.jpg", caption: "Helm Seat & Galley", interior: true },
      { src: "/listings/jeanneau-nc-695/i3.jpg", caption: "Saloon Dinette", interior: true },
      { src: "/listings/jeanneau-nc-695/i4.jpg", caption: "Forward Berths", interior: true },
    ],
  },
  {
    // Gray Yachts listing, Connor listing broker.
    // Specs from the signed listing agreement; beam is the published
    // Back Cove 30 figure. Photos are Connor's own edited set.
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10282368), $299,000 — was $325,000.
    name: "M/V Miss Maggie II",
    slug: "miss-maggie-ii",
    year: 2016,
    make: "Back Cove 30",
    length: "30'5\"",
    location: "Edmonds, WA",
    price: "$299,000",
    image: "/listings/miss-maggie-ii/hero.jpg",
    href: "/listings/miss-maggie-ii.pdf",
    gallery: [
      { src: "/listings/miss-maggie-ii/hero.jpg", caption: "Covered Moorage" },
      { src: "/listings/miss-maggie-ii/g1.jpg", caption: "Bow Profile" },
      { src: "/listings/miss-maggie-ii/g2.jpg", caption: "Starboard Side" },
      { src: "/listings/miss-maggie-ii/g3.jpg", caption: "At Her Slip" },
      { src: "/listings/miss-maggie-ii/g4.jpg", caption: "Transom" },
      { src: "/listings/miss-maggie-ii/g5.jpg", caption: "Cockpit" },
      { src: "/listings/miss-maggie-ii/i1.jpg", caption: "Helm", interior: true },
      { src: "/listings/miss-maggie-ii/i2.jpg", caption: "Salon & Dinette", interior: true },
      { src: "/listings/miss-maggie-ii/i3.jpg", caption: "Settee", interior: true },
      { src: "/listings/miss-maggie-ii/i4.jpg", caption: "Forward Cabin", interior: true },
      { src: "/listings/miss-maggie-ii/i5.jpg", caption: "Galley", interior: true },
      { src: "/listings/miss-maggie-ii/i6.jpg", caption: "Engine Space", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // Gray Yachts listing, signed Jul 10 2026, 180 days.
    // Commercial aluminum shellfish workboat, NOT a pleasure yacht.
    // ⚠️ Outboard make/hp, capacity and tonnage are NOT in the listing
    // agreement and are deliberately not claimed — confirm with Connor.
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10265476), $900,000 — was $1,100,000.
    name: "M/V Jimmie",
    slug: "jimmie",
    year: 1997,
    make: "Rozema 50' Aluminum",
    length: "50'0\"",
    location: "Seabeck, WA",
    price: "$900,000",
    image: "/listings/jimmie/hero.jpg",
    href: "/listings/jimmie.pdf",
    gallery: [
      { src: "/listings/jimmie/hero.jpg", caption: "On the Hook" },
      { src: "/listings/jimmie/g1.jpg", caption: "Working Deck" },
      { src: "/listings/jimmie/g2.jpg", caption: "Foredeck" },
      { src: "/listings/jimmie/g3.jpg", caption: "Deck Davit" },
      { src: "/listings/jimmie/g4.jpg", caption: "Outboard Power" },
      { src: "/listings/jimmie/g5.jpg", caption: "Twin Outboards" },
      { src: "/listings/jimmie/i1.jpg", caption: "Helm", interior: true },
      { src: "/listings/jimmie/i2.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/jimmie/i3.jpg", caption: "Console & Controls", interior: true },
      { src: "/listings/jimmie/i4.jpg", caption: "Forward Sightlines", interior: true },
      { src: "/listings/jimmie/i5.jpg", caption: "Battery Bank", interior: true },
      { src: "/listings/jimmie/i6.jpg", caption: "Hull Compartment", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // Gray Yachts listing, signed Jun 30 2026.
    // Price reduced to $380,000 on Oct 17 2026 (Connor). It was $400,000 per the
    // listing agreement; the older Hampton Yacht Group sheet said $409,995.
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10246337), $379,999.
    // 2026-12-30: Connor set the price to $345,000 everywhere.
    // Equipment detail comes from the seller's own walkthrough write-up.
    name: "M/Y Sau Ping",
    slug: "sau-ping",
    year: 2021,
    make: "Sea Ray Sundancer 350",
    length: "35'0\"",
    location: "Des Moines, WA",
    price: "$345,000",
    image: "/listings/sau-ping/hero.jpg",
    href: "/listings/sau-ping.pdf",
    gallery: [
      { src: "/listings/sau-ping/hero.jpg", caption: "Aerial Profile" },
      { src: "/listings/sau-ping/g1.jpg", caption: "Golden Hour" },
      { src: "/listings/sau-ping/g2.jpg", caption: "Underway" },
      { src: "/listings/sau-ping/g3.jpg", caption: "At Sunset" },
      { src: "/listings/sau-ping/g4.jpg", caption: "Marina Entrance" },
      { src: "/listings/sau-ping/g5.jpg", caption: "On Puget Sound" },
      { src: "/listings/sau-ping/i1.jpg", caption: "Helm", interior: true },
      { src: "/listings/sau-ping/i2.jpg", caption: "Cockpit & Sunroof", interior: true },
      { src: "/listings/sau-ping/i3.jpg", caption: "Salon", interior: true },
      { src: "/listings/sau-ping/i4.jpg", caption: "Galley", interior: true },
      { src: "/listings/sau-ping/i5.jpg", caption: "Forward Berth", interior: true },
      { src: "/listings/sau-ping/i6.jpg", caption: "Head", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // Gray Yachts net listing, Connor sales exec, Jul 6 2026.
    // 21'2" is the hull length from the agreement (LOA w/ pulpit is ~24'5").
    // ⚠️ Registration conflict: agreement says OR 785AJB, but the photos
    // show CA "CF 9179 LE" — older shots, presumably re-registered. Reg is
    // deliberately omitted from the brochure. Engine make/hp not stated.
    // ⚠️ No interior photos exist in the folder — gallery is exteriors only.
    name: "Jeanneau NC 695 Weekender",
    slug: "nc-695-weekender",
    year: 2019,
    make: "Jeanneau NC 695 Weekender",
    length: "21'2\"",
    location: "Portland, OR",
    price: "$72,000",
    image: "/listings/nc-695-weekender/hero.jpg",
    href: "/listings/nc-695-weekender.pdf",
    gallery: [
      { src: "/listings/nc-695-weekender/hero.jpg", caption: "Bow Quarter" },
      { src: "/listings/nc-695-weekender/g1.jpg", caption: "Profile on Trailer" },
      { src: "/listings/nc-695-weekender/g2.jpg", caption: "Stored Ashore" },
      { src: "/listings/nc-695-weekender/i1.jpg", caption: "Wheelhouse Detail" },
      { src: "/listings/nc-695-weekender/i2.jpg", caption: "Hardtop & Glazing" },
      { src: "/listings/nc-695-weekender/i3.jpg", caption: "On Her Trailer" },
    ],
    badge: "NEW LISTING",
  },
  {
    // Gray Yachts listing, signed Jul 10 2026.
    // 181 hours read off the Hobbs meter in the photos (0181.3). Twin
    // MerCruiser confirmed from the engine-bay shot. Beam/fuel are NOT
    // claimed — the window sticker in the photos is too low-res to read.
    // ⚠️ Source photos are small screenshots (max 846px); replace with
    // originals before this goes to print.
    name: "Cobalt 343",
    slug: "cobalt-343",
    year: 2005,
    // Short form: the full "Cobalt 343 Performance Cruiser" wraps to two
    // lines on the fleet card and knocks that row out of alignment.
    make: "Cobalt 343",
    length: "35'4\"",
    location: "Madrona Marina, WA",
    // Reduced from $89,000 to $84,000 on Oct 17 2026 (Connor).
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask (10246059), $85,000 — an increase.
    price: "$85,000",
    image: "/listings/cobalt-343/hero.jpg",
    href: "/listings/cobalt-343.pdf",
    gallery: [
      { src: "/listings/cobalt-343/hero.jpg", caption: "Dockside Profile" },
      { src: "/listings/cobalt-343/g1.jpg", caption: "Bow Quarter" },
      { src: "/listings/cobalt-343/g2.jpg", caption: "Foredeck" },
      { src: "/listings/cobalt-343/i1.jpg", caption: "Engine Bay", interior: true },
      { src: "/listings/cobalt-343/i2.jpg", caption: "Cockpit", interior: true },
      { src: "/listings/cobalt-343/i3.jpg", caption: "Helm", interior: true },
      { src: "/listings/cobalt-343/i4.jpg", caption: "Original Manuals & Keys", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // ⚠️ NO listing agreement exists in the folder —
    // there is no signed price, length or location on file.
    //   price:    $575,000 — supplied directly by Connor 2026-08-05.
    //             2026-11-12: Connor approved matching the public price to
    //             the live YachtWorld ask (10270830), $450,000.
    //   length:   "54'" is still INFERRED from the 548 model designation.
    //   location: Anacortes, WA — confirmed by Connor 2026-09-02
    //             (was a "Puget Sound, WA" placeholder).
    // Model confirmed as an Ocean Alexander 548 from the engraved
    // electrical panel in IMG_3747. Length + location still need confirming.
    name: "Ocean Alexander 548",
    slug: "ocean-alexander-548",
    year: 1996,
    make: "Ocean Alexander 548",
    length: "54'",
    location: "Anacortes, WA",
    price: "$450,000",
    image: "/listings/ocean-alexander-548/hero.jpg",
    href: "/listings/ocean-alexander-548.pdf",
    gallery: [
      { src: "/listings/ocean-alexander-548/hero.jpg", caption: "Dockside" },
      { src: "/listings/ocean-alexander-548/g1.jpg", caption: "Bow Quarter" },
      { src: "/listings/ocean-alexander-548/g2.jpg", caption: "Foredeck" },
      { src: "/listings/ocean-alexander-548/g3.jpg", caption: "Flybridge" },
      { src: "/listings/ocean-alexander-548/g4.jpg", caption: "Flybridge Seating" },
      { src: "/listings/ocean-alexander-548/g5.jpg", caption: "Radar Arch" },
      { src: "/listings/ocean-alexander-548/i1.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/ocean-alexander-548/i2.jpg", caption: "Saloon", interior: true },
      { src: "/listings/ocean-alexander-548/i3.jpg", caption: "Saloon Settee", interior: true },
      { src: "/listings/ocean-alexander-548/i4.jpg", caption: "Galley", interior: true },
      { src: "/listings/ocean-alexander-548/i5.jpg", caption: "Master Stateroom", interior: true },
      { src: "/listings/ocean-alexander-548/i6.jpg", caption: "Guest Cabin", interior: true },
    ],
    badge: "NEW LISTING",
    videoUrl: "/listings/ocean-alexander-548/walkthrough.mp4",
  },
  {
    // Gray Yachts open listing, entered 2026-09-02.
    // Facts supplied directly by Connor: $150,000 · Anacortes WA · twin
    // Crusader 350 hp (7.4L V8) gas, 919 hours, with new exhaust risers,
    // elbows and Ts, plus updated distributors, plugs and wires.
    //   length: 35'5" is DERIVED from the 10.8 metre model designation —
    //           confirm against the signed listing agreement.
    // Price context: comparable 1987 Trojan 10.8M listings sit at $35–36k.
    // The $150,000 ask reflects an owner refit of $400,000+ (rebuilt and
    // upgraded throughout) — per Connor 2026-09-02. Supporting receipts /
    // upgrade schedule should be attached to the survey packet.
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld listed ask (10317092), $139,999. Note the YW description
    // body still mentions $150,000, but the YW page-header listed price is
    // $139,999 — use $139,999.
    name: "M/Y Blue Pearl",
    slug: "blue-pearl",
    year: 1987,
    make: "Trojan 10.8 Meter International",
    length: "35'5\"",
    location: "Anacortes, WA",
    price: "$139,999",
    image: "/listings/blue-pearl/hero.jpg",
    href: "/listings/blue-pearl.pdf",
    gallery: [
      { src: "/listings/blue-pearl/hero.jpg", caption: "Dockside Profile" },
      { src: "/listings/blue-pearl/g1.jpg", caption: "Bow Quarter" },
      { src: "/listings/blue-pearl/g2.jpg", caption: "Starboard Profile" },
      { src: "/listings/blue-pearl/g3.jpg", caption: "Aft Cockpit & Tender" },
      { src: "/listings/blue-pearl/g4.jpg", caption: "Foredeck" },
      { src: "/listings/blue-pearl/g5.jpg", caption: "Engine Room" },
      { src: "/listings/blue-pearl/g6.jpg", caption: "Machinery Space" },
      { src: "/listings/blue-pearl/i1.jpg", caption: "Flybridge Helm", interior: true },
      { src: "/listings/blue-pearl/i2.jpg", caption: "Salon", interior: true },
      { src: "/listings/blue-pearl/i3.jpg", caption: "Salon Dinette", interior: true },
      { src: "/listings/blue-pearl/i4.jpg", caption: "Galley", interior: true },
      { src: "/listings/blue-pearl/i5.jpg", caption: "Stateroom", interior: true },
      { src: "/listings/blue-pearl/i6.jpg", caption: "Head", interior: true },
    ],
    badge: "NEW LISTING",
    videoUrl: "/listings/blue-pearl/walkthrough.mp4",
  },
  {
    // Gray Yachts listing, Connor listing broker; live on
    // YachtWorld 10374232, Seattle. Specs from the owner's Vessel
    // Specification Sheet. CONFLICT: that sheet says 2021, YachtWorld
    // and the listing folder say 2022 — 2022 used here; confirm with Connor.
    // 2026-11-12: Connor approved matching the public price to the live
    // YachtWorld ask, $495,000. The prior note here said YachtWorld was
    // $550,000 — that was stale; live YW re-checked 2026-11-12 is $495,000.
    name: "M/V Kudu",
    slug: "kudu",
    year: 2022,
    make: "KingFisher 3425 GFX Offshore",
    length: "35'1\"",
    location: "Seattle, WA",
    price: "$495,000",
    image: "/listings/kudu/hero.jpg",
    href: "/listings/kudu.pdf",
    gallery: [
      { src: "/listings/kudu/hero.jpg", caption: "Bow Quarter" },
      { src: "/listings/kudu/g1.jpg", caption: "Aft Cockpit" },
      { src: "/listings/kudu/g2.jpg", caption: "Cockpit & Transom" },
      { src: "/listings/kudu/g3.jpg", caption: "Twin Mercury 300s" },
      { src: "/listings/kudu/g4.jpg", caption: "Dockside Profile" },
      { src: "/listings/kudu/i1.jpg", caption: "Pilothouse", interior: true },
      { src: "/listings/kudu/i2.jpg", caption: "Helm", interior: true },
      { src: "/listings/kudu/i3.jpg", caption: "Dinette", interior: true },
      { src: "/listings/kudu/i4.jpg", caption: "Galley", interior: true },
      { src: "/listings/kudu/i5.jpg", caption: "Forward Berth", interior: true },
      { src: "/listings/kudu/i6.jpg", caption: "Head & Shower", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    // Gray Yachts listing, signed Oct 7 2026, 180 days,
    // $299,999 listing agreement; Connor listing broker; live on YachtWorld
    // 10364502. The listing agreement figure is unchanged at $299,999 —
    // 2026-11-12: Connor approved lowering only the public advertised price
    // to match the live YachtWorld ask, $275,000.
    // 2026-12-11: Connor approved lowering the public advertised price
    // further to $200,000. Listing agreement figure remains $299,999.
    // Engines are the 2023 Volvo Penta D4-300 repower, 300hp each, on Volvo
    // duoprop outdrives, 853 hours each. The 2016 Marine Consultants survey
    // (P301216H) predates the repower; its D4-260 reading and hours are not used.
    name: "M/V Journey",
    slug: "journey",
    year: 2005,
    make: "SeaSport Voyager 3000",
    length: "31'",
    location: "Anacortes, WA",
    price: "$200,000",
    image: "/listings/journey/hero.jpg",
    href: "/listings/journey.pdf",
    gallery: [
      { src: "/listings/journey/hero.jpg", caption: "At the Dock" },
      { src: "/listings/journey/g1.jpg", caption: "Stern & Swim Step" },
      { src: "/listings/journey/g2.jpg", caption: "Aft Cockpit" },
      { src: "/listings/journey/g3.jpg", caption: "Foredeck & Windlass" },
      { src: "/listings/journey/g4.jpg", caption: "Twin Volvo D4-300s" },
      { src: "/listings/journey/i1.jpg", caption: "Salon", interior: true },
      { src: "/listings/journey/i2.jpg", caption: "Helm", interior: true },
      { src: "/listings/journey/i3.jpg", caption: "Dinette", interior: true },
      { src: "/listings/journey/i4.jpg", caption: "Galley", interior: true },
      { src: "/listings/journey/i5.jpg", caption: "Forward Berth", interior: true },
      { src: "/listings/journey/i6.jpg", caption: "Head", interior: true },
    ],
    badge: "NEW LISTING",
  },
];

export const vessels: Vessel[] = allVessels.filter((v) => !isHiddenSlug(v.slug));

export type GallerySlide = {
  src: string;
  caption: string;
  vessel: Vessel;
};

// Hero-only slide list — used by the homepage carousel.
// One card per vessel, exterior shots only.
export const heroSlides: GallerySlide[] = vessels.map((v) => ({
  src: v.gallery[0].src,
  caption: v.gallery[0].caption,
  vessel: v,
}));

// Interior-only slide list, round-robin interleaved across vessels.
// Used by the /fleet page's Step Inside carousel.
// Tier 0 = every vessel's first interior shot, tier 1 = second, etc.
// Vessels with no interior photos (Seawulff, Dub Sea, Yamaha 252SE —
// either open boats or no cabin shots in the source folder) are
// silently skipped so the carousel stays on theme.
export const interiorSlides: GallerySlide[] = (() => {
  const buckets = vessels.map((v) => ({
    vessel: v,
    photos: v.gallery.filter((p) => p.interior),
  }));
  const maxLen = Math.max(...buckets.map((b) => b.photos.length));
  const out: GallerySlide[] = [];
  for (let tier = 0; tier < maxLen; tier++) {
    for (const { vessel, photos } of buckets) {
      const photo = photos[tier];
      if (photo) {
        out.push({ src: photo.src, caption: photo.caption, vessel });
      }
    }
  }
  return out;
})();

// Legacy export kept so a stale import wouldn't break the build.
// /fleet now uses interiorSlides instead. Remove once nothing else
// references it.
export const gallerySlides = interiorSlides;
