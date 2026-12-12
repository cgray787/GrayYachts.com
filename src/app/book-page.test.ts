import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// public/book.html is served at /book by the Cloudflare asset handler, the same
// way public/sell.html is served at /sell. It is built from an approved mockup,
// so these assertions pin the things that must survive that copy: Gray Yachts
// branding only, no mockup leftovers, and the real API wired up.

const html = readFileSync("public/book.html", "utf8");

describe("branding", () => {
  it.each([
    [/jeff\s*brown/i, "Jeff Brown"],
    [/jeffbrownyachts/i, "jeffbrownyachts"],
    [/\bjby\b/i, "JBY"],
  ])("contains no %s branding", pattern => {
    expect(html).not.toMatch(pattern);
  });

  it("is Gray Yachts branded and uses the shared logo asset", () => {
    expect(html).toContain("Gray Yachts");
    expect(html).toContain("/sell/img/logo-gy.png");
    expect(html).not.toContain("data:image/png;base64");
  });
});

describe("mockup leftovers are gone", () => {
  it("has no EXAMPLE DATA comment or example availability object", () => {
    expect(html).not.toContain("EXAMPLE DATA");
    expect(html).not.toContain("EXAMPLE_BUSY");
  });

  it("has no Mockup badge", () => {
    expect(html).not.toMatch(/Mockup/i);
  });

  it("does not promise a confirmation email", () => {
    expect(html).not.toMatch(/confirmation email/i);
  });

  it("has no crossed-out busy slot style or legend", () => {
    expect(html).not.toContain(".slot.busy");
    expect(html).not.toMatch(/already booked/i);
    expect(html).not.toContain("slotsLegend");
  });
});

describe("wiring", () => {
  it("stays out of search results", () => {
    expect(html).toContain('<meta name="robots" content="noindex">');
  });

  it("reads availability from the API for a date range", () => {
    expect(html).toContain('fetch("/api/booking/availability?from=');
    expect(html).toContain("&to=");
  });

  it("posts the booking to the API", () => {
    expect(html).toContain('fetch("/api/booking"');
    expect(html).toContain('method: "POST"');
  });

  it("carries the phone fallback text and a tel: link", () => {
    // The sentence wraps the number in the tel: anchor, so assert the parts.
    expect(html).toContain("Booking is temporarily unavailable");
    expect(html).toContain("please call");
    expect(html).toContain("(425) 671-8474");
    expect(html).toContain('href="tel:+14256718474"');
    // Stripping tags must leave the exact sentence the API also returns.
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("Booking is temporarily unavailable, please call (425) 671-8474.");
  });

  it("handles the taken, busy and rate-limited responses", () => {
    expect(html).toContain("That time was just taken. Please choose another time.");
    expect(html).toContain("res.status === 409");
    expect(html).toContain("res.status === 429");
    expect(html).toContain("res.status === 503");
  });

  it("shows the call-to-book fallback on a 502 from either route", () => {
    // Both routes fail closed with 502 booking_upstream when the calendar
    // cannot be read, when discovery returns no calendars, or when the
    // configured calendar is missing. The page must not render that as "no
    // times available" — it has to send the visitor to the phone.
    const branches = html.match(/res\.status === 502/g) ?? [];
    expect(branches).toHaveLength(2); // the availability fetch and the booking POST
    for (const line of html.split("\n")) {
      if (!line.includes("res.status === 502")) continue;
      expect(line).toContain("showUnavailable()");
    }
    // showUnavailable() is what reveals the panel carrying the phone sentence.
    expect(html).toMatch(/function showUnavailable\(\)/);
  });

  it("formats times in Pacific with Intl", () => {
    expect(html).toContain('timeZone:TZ');
    expect(html).toContain('"America/Los_Angeles"');
  });

  it("includes a hidden honeypot named company", () => {
    expect(html).toMatch(/name="company"/);
    expect(html).toMatch(/tabindex="-1"/);
    expect(html).toMatch(/aria-hidden="true"/);
    expect(html).toMatch(/autocomplete="off"/);
  });

  it("marks every lead field required", () => {
    for (const id of ["name", "phone", "email", "boat", "location"]) {
      expect(html).toContain(`id="${id}"`);
    }
    // Six gold asterisks: name, phone, email, boat, location, intent.
    expect(html.match(/<span class="req">\*<\/span>/g) ?? []).toHaveLength(6);
  });

  it("confirms with the booked wording and no email promise", () => {
    expect(html).toContain("You're booked, Connor will call you at ");
    expect(html).toContain("Pacific");
  });

  it("has a top-left home link back to the main site", () => {
    const bodyIndex = html.indexOf("<body>");
    const homeIndex = html.indexOf('class="home"');
    expect(bodyIndex).toBeGreaterThan(-1);
    expect(homeIndex).toBeGreaterThan(bodyIndex);
    expect(html).toContain('<a class="home" href="/" aria-label="Back to Gray Yachts home">');
  });
});
