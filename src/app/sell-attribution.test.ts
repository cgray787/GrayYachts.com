import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync("public/sell.html", "utf8");
const attrScript = html.slice(
  html.indexOf("/* ---------- attribution ---------- */"),
  html.indexOf("/* ---------- render config-driven sections ---------- */"),
);
const submitScript = html.slice(
  html.indexOf("/* ---------- submit ---------- */"),
  html.indexOf("function done(name)"),
);

const VIDEO01_QS =
  "?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video01";
const VIDEO03_QS =
  "?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video03";

type Attr = Record<string, string>;

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = String(v);
    },
    data,
  };
}

function capture(opts: {
  search?: string;
  href?: string;
  storage?: ReturnType<typeof memoryStorage> | null;
  cookie?: string;
  referrer?: string;
}): Attr {
  const search = opts.search ?? "";
  const href = opts.href ?? `https://grayyachts.com/sell${search}`;
  const sessionStorage =
    opts.storage === null
      ? {
          getItem() {
            throw new Error("sessionStorage blocked");
          },
          setItem() {
            throw new Error("sessionStorage blocked");
          },
        }
      : (opts.storage ?? memoryStorage());
  const sandbox: Record<string, unknown> = {
    URLSearchParams,
    location: { search, href },
    sessionStorage,
    document: { cookie: opts.cookie ?? "", referrer: opts.referrer ?? "" },
  };
  runInNewContext(`${attrScript}\nthis.attribution = attribution;`, sandbox);
  return sandbox.attribution as Attr;
}

function submitWith(attribution: Attr) {
  let submit: (event: { preventDefault(): void }) => Promise<void>;
  const fields = new Map<string, Record<string, unknown>>();
  const values: Record<string, string> = {
    fname: "Test User",
    email: "test@example.invalid",
    phone: "2065550134",
    hp: "",
    location: "",
    existing_listing_url: "",
    faq_question: "",
  };
  const get = (id: string) => {
    if (!fields.has(id)) {
      fields.set(id, {
        value: values[id] ?? "",
        checked: false,
        classList: { toggle() {}, remove() {}, add() {} },
        setAttribute() {},
        focus() {},
        scrollIntoView() {},
        addEventListener: (_name: string, handler: typeof submit) => {
          submit = handler;
        },
      });
    }
    return fields.get(id);
  };
  const fetch = async () => ({ ok: true, status: 200 });
  const calls: unknown[] = [];
  runInNewContext(submitScript, {
    $: get,
    gtag: () => {},
    readAsks() {},
    done() {},
    fetch: (url: string, init: { body: string }) => {
      calls.push(JSON.parse(init.body));
      return fetch();
    },
    CONFIG: { LEAD_ENDPOINT: "/api/valuation" },
    answers: {
      intent: "Ready to list now",
      timeframe: "As soon as possible",
      length: "Under 40'",
      brand: "Other",
      year_make_model: "2020 Other 35 ft powerboat cruiser",
      engine_hours: "Not sure",
      condition: "Used",
      price_goal: "Not sure yet",
    },
    attribution,
    shots: [],
    photosPending: false,
    photosReady: Promise.resolve(),
    console: { error() {} },
  });
  return {
    submit: () => submit({ preventDefault() {} }),
    payload: () => calls[0] as Record<string, unknown>,
  };
}

describe("/sell ad-tag capture", () => {
  it("reads video01 tags and the full landing URL on page load", () => {
    const href = `https://grayyachts.com/sell${VIDEO01_QS}`;
    const attr = capture({ search: VIDEO01_QS, href });
    expect(attr).toMatchObject({
      utm_source: "meta",
      utm_medium: "paid_social",
      utm_campaign: "seller_valuation_winter2026",
      utm_content: "video01",
      utm_term: "",
      fbclid: "",
      landing_url: href,
      landing_page: href,
    });
  });

  it("reads video03 tags the same way", () => {
    const href = `https://grayyachts.com/sell${VIDEO03_QS}`;
    expect(capture({ search: VIDEO03_QS, href }).utm_content).toBe("video03");
    expect(capture({ search: VIDEO03_QS, href }).landing_url).toBe(href);
  });

  it("sends empty tags when the visitor arrives with none", () => {
    const href = "https://grayyachts.com/sell";
    const attr = capture({ search: "", href });
    expect(attr.utm_source).toBe("");
    expect(attr.utm_medium).toBe("");
    expect(attr.utm_campaign).toBe("");
    expect(attr.utm_content).toBe("");
    expect(attr.utm_term).toBe("");
    expect(attr.fbclid).toBe("");
    expect(attr.landing_url).toBe(href);
  });

  it("keeps first-touch tags in sessionStorage after the query string is gone", () => {
    const storage = memoryStorage();
    const href = `https://grayyachts.com/sell${VIDEO01_QS}`;
    capture({ search: VIDEO01_QS, href, storage });
    const restored = capture({ search: "", href: "https://grayyachts.com/sell", storage });
    expect(restored.utm_content).toBe("video01");
    expect(restored.utm_campaign).toBe("seller_valuation_winter2026");
    expect(restored.landing_url).toBe(href);
  });

  it("still captures tags when sessionStorage is unavailable", () => {
    const href = `https://grayyachts.com/sell${VIDEO01_QS}`;
    const attr = capture({ search: VIDEO01_QS, href, storage: null });
    expect(attr.utm_content).toBe("video01");
    expect(attr.landing_url).toBe(href);
  });

  it("still records a Google Ads gclid when that is the only new tag", () => {
    const storage = memoryStorage();
    capture({ search: "", href: "https://grayyachts.com/sell", storage });
    const attr = capture({
      search: "?gclid=Cj0KCQjwTEST",
      href: "https://grayyachts.com/sell?gclid=Cj0KCQjwTEST",
      storage,
    });
    expect(attr.gclid).toBe("Cj0KCQjwTEST");
  });

  it("puts captured tags on the submission after the seven quiz answers", async () => {
    const href = `https://grayyachts.com/sell${VIDEO01_QS}`;
    const attr = capture({ search: VIDEO01_QS, href });
    const form = submitWith(attr);
    await form.submit();
    expect(form.payload()).toMatchObject({
      intent: "Ready to list now",
      price_goal: "Not sure yet",
      utm_source: "meta",
      utm_medium: "paid_social",
      utm_campaign: "seller_valuation_winter2026",
      utm_content: "video01",
      landing_url: href,
    });
  });

  it("still submits when tags are missing", async () => {
    const form = submitWith(capture({ search: "", href: "https://grayyachts.com/sell" }));
    await form.submit();
    expect(form.payload()).toMatchObject({
      utm_source: "",
      utm_content: "",
      landing_url: "https://grayyachts.com/sell",
    });
  });
});
