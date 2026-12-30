import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync("public/gy-analytics.js", "utf8");
const sell = readFileSync("public/sell.html", "utf8");
type Event = { event: string; properties?: Record<string, unknown>; $set_once?: Record<string, unknown> };
type Options = { before_send: (e: Event | null) => Event | null; disable_session_recording: boolean; person_profiles: string; session_recording: { maskAllInputs: boolean } };

/** Runs the real file in a stand-in page. `key` replaces whatever key is in it. */
function load(address: string, key = "phc_test") {
  const location = new URL(address);
  const loaded: string[] = [];
  const head = { insertBefore: (el: { src: string }) => void loaded.push(el.src) };
  const document = { createElement: () => ({}) as { src: string }, getElementsByTagName: () => [{ parentNode: head }] };
  const window: { posthog?: { _i: [string, Options][] } } = {};
  const context = vm.createContext({ window, document, location, URL });
  vm.runInContext(source.replace(/var PROJECT_KEY = "[^"]*"/, `var PROJECT_KEY = "${key}"`), context);
  const [usedKey, options] = window.posthog?._i[0] ?? [];
  const send = (e: Event) => options!.before_send(e);
  return { loaded, usedKey, options, send, go: (path: string) => void (location.pathname = path) };
}

describe("PostHog", () => {
  it("does nothing at all without a key", () => {
    expect(load("https://grayyachts.com/", "").loaded).toEqual([]);
  });

  it("only ever holds a public project key", () => {
    expect(source.match(/var PROJECT_KEY = "([^"]*)"/)![1]).toMatch(/^(phc_\w+)?$/);
    expect(source).not.toMatch(/phx_|phs_/);
  });

  it("loads on public pages and /sell, never on private pages or previews", () => {
    for (const path of ["/", "/sell", "/fleet", "/privacy"]) expect(load("https://grayyachts.com" + path).loaded, path).toEqual(["https://us-assets.i.posthog.com/static/array.js"]);
    for (const path of ["/portal", "/portal/dashboard", "/login", "/auth/confirm", "/reset-password", "/forgot-password"]) expect(load("https://grayyachts.com" + path).loaded, path).toEqual([]);
    for (const host of ["http://localhost:3000/", "https://grayyachts-com.example.workers.dev/", "https://notgrayyachts.com/"]) expect(load(host).loaded, host).toEqual([]);
  });

  it("identifies nobody and does not film visits", () => {
    const { options } = load("https://grayyachts.com/");
    expect(options).toMatchObject({ person_profiles: "identified_only", disable_session_recording: true, session_recording: { maskAllInputs: true } });
    expect(load("https://grayyachts.com/").send({ event: "$snapshot" })).toBeNull();
    expect(source + sell).not.toMatch(/posthog\.(identify|alias|setPersonProperties)/);
  });

  it("drops everything once a visit moves on to a private page", () => {
    const page = load("https://grayyachts.com/");
    expect(page.send({ event: "$pageview" })).not.toBeNull();
    page.go("/portal/documents");
    expect(page.send({ event: "$pageview" })).toBeNull();
  });

  it("keeps ad tags and strips every other address detail", () => {
    const out = load("https://grayyachts.com/sell").send({
      event: "$pageview",
      properties: {
        $current_url: "https://grayyachts.com/sell?utm_source=google&gclid=abc&email=a%40b.com&token=secret#name=Pat",
        $referrer: "https://www.google.com/search?q=sell+my+boat",
        $prev: { url: "https://grayyachts.com/auth/confirm?token_hash=secret" },
        step: 2,
      },
      $set_once: { $initial_current_url: "https://grayyachts.com/?phone=2065550100" },
    });
    expect(out!.properties).toEqual({
      $current_url: "https://grayyachts.com/sell?utm_source=google&gclid=abc", $referrer: "https://www.google.com/", $prev: { url: "https://grayyachts.com/private" }, step: 2,
    });
    expect(JSON.stringify(out)).not.toMatch(/secret|2065550100|b\.com|Pat/);
  });
});

describe("PostHog on the site", () => {
  it("is on /sell and the public layout, and not in the root layout the portal shares", () => {
    expect(sell).toContain('<script async src="/gy-analytics.js"></script>');
    expect(readFileSync("src/app/(marketing)/layout.tsx", "utf8")).toContain('src="/gy-analytics.js"');
    for (const file of ["src/app/layout.tsx", "src/app/(portal)/layout.tsx", "src/app/(auth)/layout.tsx"]) expect(readFileSync(file, "utf8"), file).not.toMatch(/posthog|gy-analytics/i);
  });

  it("hides every place /sell shows a name, contact detail, boat answer or photo", () => {
    for (const id of ["shots", "summary", "form", "doneTitle", "doneBody"]) {
      const tag = sell.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))![0];
      expect(tag, id).toContain("ph-no-capture");
      expect(tag.match(/class=/g), id).toHaveLength(1);
    }
  });

  it("sends step names and counts only, and can never break the form", () => {
    const calls = [...sell.matchAll(/stat\('(\w+)'(?:,(\{[^}]*\}))?\)/g)].map((m) => [m[1], m[2] ?? ""]);
    expect(calls).toEqual([
      ["valuation_step_viewed", "{step:step+1, name:id.slice(2)}"],
      ["valuation_started", ""],
      ["valuation_failed", ""],
      ["valuation_submitted", "{photos:shots.length}"],
    ]);
    expect(sell).toMatch(/function stat\(ev,p\)\{ try\{/);
  });

  it("is described in the privacy policy", () => {
    expect(readFileSync("src/app/(marketing)/privacy/page.tsx", "utf8")).toContain("PostHog");
  });
});
