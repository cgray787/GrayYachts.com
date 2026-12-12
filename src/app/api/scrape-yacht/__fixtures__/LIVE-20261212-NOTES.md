# Live boats.com Firecrawl captures, Dec 12 2026

Captured locally at about 11:41 AM PT on Dec 12 2026 by calling `https://api.firecrawl.dev/v2/scrape` with the exact body `firecrawlV2Body(url)` builds in `route.ts`: formats `json` (same prompt and schema), `screenshot` fullPage, `html`, `markdown`. Both calls returned HTTP 200. Firecrawl reported `cacheState: "hit"`, with the pages cached at 10:33 PM PT Dec 11. That is earlier than the 11:32 AM PT live imports, so these are the same cached pages the live importer got, unless Firecrawl refreshed them in between.

Files per listing (`boats-com-2000-nordhavn-46`, `boats-com-1988-catalina-34`):
- `.live-20261212.md`: `data.markdown`, exactly as returned
- `.live-20261212.html`: `data.html`, exactly as returned (the route does not request `rawHtml`, and none came back)
- `.live-20261212.response.json`: the full v2 response, including `data.json` (the AI extract), `data.screenshot` (a storage URL) and `data.metadata`

## How they differ from the saved fixtures

**The specs table is missing entirely from the live captures.** It is not reformatted, and it is not hiding in the HTML.

- The saved fixtures (`boats-com-*.md`, plus `boats-com-2000-nordhavn-46.specs.html`) contain the boats.com spec accordions as markdown tables: Boat Details (`| Length | 46 ft |` / `| Length | 34 ft |`), Measurements (`| Beam | 15 ft 5 in |` / `| Beam | 11 ft 9 in |`), and for the Nordhavn Propulsion (`Engine Make | Lugger`, `Engine Model | L-668D`, `Power | 105 hp`, `Engine usage (hours) | 8953`) and Other Specifications (`Guest Cabins | 2`).
- In the live markdown, the page goes straight from the photo gallery ("1 of 54 images") to "### Description". There is no "Boat Details", "Measurements" or spec table.
- The live HTML has no `<table>`, no `spec-table`, no `bdp-specs`, and no "Beam", "Length" or "LOA" anywhere. It has no `<script>` blocks either, so there is no embedded JSON holding the specs.
- So the spec values are **not** only in the HTML. For both boats, length and beam appear nowhere in the live markdown or HTML.
- What survives is only the prose description:
  - Nordhavn: "Lugger 668D main engine (8953 hrs.)" and "Yanmar 3GM 30hp wing engine (311 hrs)". Many photo alt texts and file names say "2001".
  - Catalina: "Universal M-25 XP diesel, 23 hp, 3 cylinder, FWC." and "Sleeps 7."

This matches the live /compare results after #129. Length was dropped as "not stated on the page", and it really is not on the page Firecrawl returned. Nordhavn beam, hours and cabins came back N/A, and the engine fell back to the wing-engine line. Catalina's engine and "Sleeps 7" come from the description.

The Firecrawl `json` extract did contain length 46 / 34 and beam 14 / 11, but those are AI values. The Nordhavn extract also says year 2001, and the beams don't match the listing.

The PR #129 fixture tests pass because they feed the saved copies that include the spec tables. A fix needs to handle boats.com pages that arrive without them, or get the spec data another way.
