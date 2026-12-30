import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Photos added on /sell stay with this tab's draft. Runs the real page from a
 * local server; every request off that server is blocked and the lead endpoint
 * is a stub, so nothing real is ever sent.
 *
 * SELL_HTML can point at another copy of the page (to compare with an old one).
 * SELL_SHOTS is a folder to write screenshots to.
 */
const HTML = readFileSync(process.env.SELL_HTML ?? path.join(process.cwd(), "public/sell.html"));
const SHOTS = process.env.SELL_SHOTS;
const KEY = "gy_sell_photos";
type Posted = { photos: { filename: string; content: string }[] };

let origin = "";
const server = createServer((req, res) => {
  const p = new URL(req.url ?? "/", "http://x").pathname;
  if (p === "/" || p === "/sell") {
    // no-store turns off the browser's page freeze, so Back is a real new load
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(noStore ? { "cache-control": "no-store" } : {}) });
    res.end(p === "/" ? "<title>Home</title><a href='/sell'>sell</a>" : HTML);
    return;
  }
  const file = /^\/sell\/img\/[\w.-]+$/.test(p) ? path.join(process.cwd(), "public", p) : "";
  try { res.writeHead(200); res.end(readFileSync(file)); } catch { res.end(); }
});
let noStore = true;
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  origin = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
test.afterAll(() => { server.closeAllConnections(); server.close(); });
test.beforeEach(() => { noStore = true; });

async function guard(context: BrowserContext) {
  const posted: Posted[] = [];
  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/valuation") {
      posted.push(req.postDataJSON() as Posted);
      return route.fulfill({ json: { ok: true } });
    }
    if (url.origin === origin && req.method() === "GET") return route.continue();
    if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) return route.continue();
    return route.abort();
  });
  return posted;
}

/** Made-up pictures: a plain color with a number, drawn in the page. */
async function picture(page: Page, n: number, w = 2400, h = 1600) {
  const url = await page.evaluate(([n, w, h]) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d")!;
    g.fillStyle = `hsl(${n * 80},60%,45%)`; g.fillRect(0, 0, w, h);
    g.fillStyle = "#fff"; g.font = `${h / 2}px sans-serif`; g.fillText(String(n), w / 3, h / 1.5);
    return c.toDataURL("image/jpeg", 0.9);
  }, [n, w, h] as const);
  return { name: `made-up-${n}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from(url.split(",")[1], "base64") };
}

const on = (page: Page, id: string) => expect(page.locator(`#${id}`)).toHaveClass(/\bon\b/);
async function toPhotos(page: Page) {
  await page.goto(`${origin}/sell`);
  await page.locator("#startTop").click();
  await page.locator("#boatBrand").fill("Testmake");
  await page.locator("#boatModel").fill("Example 40");
  await page.locator("#boatForm button[type=submit]").click();
  for (const id of ["s-price", "s-when", "s-hours"]) {
    await on(page, id);
    await page.locator(`#${id} .line`).nth(1).click();
  }
  await on(page, "s-photos");
}
async function add(page: Page, ...ns: number[]) {
  const files = [];
  for (const n of ns) files.push(await picture(page, n));
  const before = await thumbs(page).count();
  await page.locator("#photos").setInputFiles(files);
  await expect(thumbs(page)).toHaveCount(before + ns.length, { timeout: 10_000 });
}
const thumbs = (page: Page) => page.locator("#shots .shot img");
const srcs = (page: Page) => thumbs(page).evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
const stored = (page: Page) => page.evaluate((key) => new Promise<string[][]>((resolve) => {
  const open = indexedDB.open(key, 1);
  open.onupgradeneeded = () => open.result.createObjectStore("photos");
  open.onsuccess = () => {
    const req = open.result.transaction("photos").objectStore("photos").getAllKeys();
    req.onsuccess = () => { open.result.close(); resolve(req.result as unknown as string[][]); };
  };
}), KEY);
const storedCount = (page: Page, n: number) => expect.poll(async () => (await stored(page)).length).toBe(n);
async function viaLogo(page: Page) {
  await page.locator(".steptop a.logo").click();
  await expect(page).toHaveTitle("Home");
  await page.getByRole("link", { name: "sell" }).click();
  await on(page, "s-photos");
}
async function send(page: Page) {
  await page.locator("#fname").fill("Test Person");
  await page.locator("#email").fill("test@example.invalid");
  await page.locator("#phone").fill("2065550134");
  await page.locator("#submit").click();
  await on(page, "s-done");
}

for (const width of [1500, 390]) {
  test(`kept through logo, Back, reload and a removal, then sent once and cleared (${width}px)`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    const posted = await guard(context);
    const shot = async (name: string) => { if (!SHOTS) return; await page.waitForTimeout(1200); await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true }); };
    await toPhotos(page);
    await add(page, 1, 2, 3);
    const three = await srcs(page);
    await shot("photos-added");

    await viaLogo(page);
    await expect.poll(() => srcs(page)).toEqual(three);
    await expect(page.locator("#shotCount")).toHaveText("3 of 10 photos added");
    await expect(page.locator("#drop")).toBeHidden();
    await expect(page.locator("#photosSkip")).toBeHidden();
    await shot("photos-after-logo");

    await page.goto(`${origin}/`);
    await page.goBack();
    await expect.poll(() => srcs(page)).toEqual(three);
    await page.reload();
    await expect.poll(() => srcs(page)).toEqual(three);

    await page.getByRole("button", { name: "Remove photo 2" }).click();
    const two = [three[0], three[2]];
    await viaLogo(page);
    await expect.poll(() => srcs(page)).toEqual(two);
    await storedCount(page, 2);
    await shot("photos-one-removed");

    await page.locator("#photosNext").click();
    await on(page, "s-gate");
    await page.reload();
    await expect(page.locator("#summary")).toContainText("2 added");
    await shot("step4-after-reload");
    expect(posted).toHaveLength(0);
    await send(page);
    expect(posted).toHaveLength(1);
    expect(posted[0].photos).toEqual([
      { filename: "yacht-1.jpg", content: two[0].split(",")[1] },
      { filename: "yacht-3.jpg", content: two[1].split(",")[1] },
    ]);
    await storedCount(page, 0);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), KEY)).toBeNull();
  });
}

test("the ten photo limit still counts restored photos, and removing all clears storage", async ({ page, context }) => {
  await guard(context);
  await toPhotos(page);
  await add(page, 1, 2, 3, 4, 5, 6, 7, 8);
  await page.reload();
  await expect(thumbs(page)).toHaveCount(8);
  await page.locator("#photos").setInputFiles([await picture(page, 9), await picture(page, 10), await picture(page, 11)]);
  await expect(page.locator("#e-photos")).toHaveText("1 not added, 10 photos maximum.");
  await expect(thumbs(page)).toHaveCount(10);
  for (let i = 0; i < 10; i++) await page.getByRole("button", { name: "Remove photo 1", exact: true }).click();
  await storedCount(page, 0);
  await page.reload();
  await expect(page.locator("#drop")).toBeVisible();
  await expect(thumbs(page)).toHaveCount(0);
});

test("a submit pressed before slow storage answers still waits for the photos", async ({ page, context }) => {
  const posted = await guard(context);
  await toPhotos(page);
  await add(page, 1, 2);
  const want = (await srcs(page)).map((s) => s.split(",")[1]);
  await page.locator("#photosNext").click();
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    IDBFactory.prototype.open = function (...a: [string, number?]) {
      const fake: { onsuccess?: () => void; result?: IDBDatabase } = {};
      setTimeout(() => { const r = open(...a); r.onsuccess = () => { fake.result = r.result; fake.onsuccess?.(); }; }, 2000);
      return fake as unknown as IDBOpenDBRequest;
    };
  });
  await page.reload();
  await expect(page.locator("#summary")).not.toContainText("added");
  await send(page);
  expect(posted).toHaveLength(1);
  expect(posted[0].photos.map((p) => p.content)).toEqual(want);
});

const BROKEN: Record<string, () => void> = {
  "IndexedDB throws": () => { Object.defineProperty(window, "indexedDB", { get() { throw new DOMException("no", "SecurityError"); } }); },
  "IndexedDB open fails": () => { IDBFactory.prototype.open = () => { throw new DOMException("no", "InvalidStateError"); }; },
  "IndexedDB never answers": () => { IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest; },
  "storage is full": () => { IDBObjectStore.prototype.put = () => { throw new DOMException("full", "QuotaExceededError"); }; },
  "no Web Locks (older Safari)": () => { Object.defineProperty(Navigator.prototype, "locks", { value: undefined }); },
  "sessionStorage blocked": () => { Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("no", "SecurityError"); } }); },
};
for (const [name, breakIt] of Object.entries(BROKEN)) {
  test(`form works as before when ${name}`, async ({ page, context }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const posted = await guard(context);
    await page.addInitScript(breakIt);
    await toPhotos(page);
    await add(page, 1, 2, 3);
    const three = await srcs(page);
    await expect(page.locator("#e-photos")).toHaveText("");
    await page.locator("#photosNext").click();
    await send(page);
    expect(posted[0].photos.map((p) => p.content)).toEqual(three.map((s) => s.split(",")[1]));
    if (name !== "sessionStorage blocked") { // without it a reload starts over, as before
      await toPhotos(page);
      await add(page, 1);
      await page.reload();
      await on(page, "s-photos");
      await add(page, 2);
    }
    expect(errors).toEqual([]);
  });
}

test("a duplicated tab keeps its own photos", async ({ page, context }) => {
  await guard(context);
  await toPhotos(page);
  await add(page, 1, 2, 3);
  const three = await srcs(page);
  // window.open hands the new tab a copy of sessionStorage, as Duplicate Tab does
  const [copy] = await Promise.all([context.waitForEvent("page"), page.evaluate(() => { window.open("/sell"); })]);
  await on(copy, "s-photos");
  await expect.poll(() => srcs(copy)).toEqual(three);
  await storedCount(page, 6);
  await copy.getByRole("button", { name: "Remove photo 1" }).click();
  await add(page, 4);
  await storedCount(page, 6);
  const four = await srcs(page);
  await page.reload();
  await expect.poll(() => srcs(page)).toEqual(four);
  await copy.reload();
  await expect.poll(() => srcs(copy)).toEqual(three.slice(1));
  await copy.locator("#photosNext").click();
  await send(copy);
  await storedCount(page, 4);
  await page.reload();
  await expect.poll(() => srcs(page)).toEqual(four);
});

test("a reload keeps the same draft id, and Back to a frozen page still saves", async ({ page, context }) => {
  noStore = false;
  await guard(context);
  await toPhotos(page);
  await add(page, 1, 2);
  await storedCount(page, 2);
  const id = (await stored(page))[0][0];
  for (let i = 0; i < 5; i++) { await page.reload(); await expect(thumbs(page)).toHaveCount(2); }
  await page.goto(`${origin}/`);
  await page.goBack();
  await expect(thumbs(page)).toHaveCount(2);
  await page.waitForTimeout(1500);
  await add(page, 3);
  await storedCount(page, 3);
  expect(new Set((await stored(page)).map((k) => k[0]))).toEqual(new Set([id]));
});

test("photos left by a closed tab are deleted after 24 hours, open tabs are left alone", async ({ page, context }) => {
  await guard(context);
  await toPhotos(page);
  await add(page, 1, 2);
  await storedCount(page, 2);
  const other = await context.newPage();
  const day = 24 * 60 * 60 * 1000;
  const visit = async (ahead: number) => {
    await other.addInitScript((ms) => { const now = Date.now.bind(Date); Date.now = () => now() + ms; }, ahead);
    await other.goto(`${origin}/sell`);
    await other.waitForTimeout(500);
  };
  await visit(day + 60_000);
  expect(await stored(other)).toHaveLength(2); // still open
  await page.close();
  const fresh = await context.newPage();
  await fresh.goto(`${origin}/sell`);
  await fresh.waitForTimeout(500);
  expect(await stored(fresh)).toHaveLength(2); // closed, but not a day old
  await other.reload();
  await storedCount(other, 0);
});

test("what is stored is the shrunk copy, never the original", async ({ page, context }) => {
  await guard(context);
  await toPhotos(page);
  await page.locator("#photos").setInputFiles(await picture(page, 1, 8000, 6000));
  await expect(thumbs(page)).toHaveCount(1, { timeout: 15_000 });
  await storedCount(page, 1);
  await page.reload();
  await expect(thumbs(page)).toHaveCount(1);
  expect(await thumbs(page).evaluate((i) => [(i as HTMLImageElement).naturalWidth, (i as HTMLImageElement).naturalHeight])).toEqual([1600, 1200]);
});
