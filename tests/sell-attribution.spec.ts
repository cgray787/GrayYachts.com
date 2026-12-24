import { test, expect } from "@playwright/test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Drive the real /sell quiz in Chromium and intercept POST /api/valuation.
 * Never hits production: the lead endpoint is stubbed so no live lead is created.
 */

const SELL_HTML = readFileSync(path.join(process.cwd(), "public/sell.html"));

function startSellServer() {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? "/";
    if (url.startsWith("/sell") || url === "/" || url.startsWith("/?")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(SELL_HTML);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise<{ origin: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("no port");
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r, j) => server.close((err) => (err ? j(err) : r()))),
      });
    });
  });
}

async function completeQuiz(page: import("@playwright/test").Page) {
  await page.locator("#start").click();
  const pick = async (label: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.waitForTimeout(220);
  };
  await pick("Ready to list now");
  await pick("As soon as possible");
  await pick("Under 40'");
  await page.getByRole("button", { name: "Other", exact: true }).click();
  await page.locator("#comboOther").fill("Other");
  await page.locator("#qInput").fill("2020 Other 35 ft powerboat cruiser");
  await page.locator("#qNext").click();
  await pick("Not sure");
  await pick("Used");
  await pick("Not sure yet");
  await page.locator("#fname").fill("Test Owner");
  await page.locator("#email").fill("owner@example.invalid");
  await page.locator("#phone").fill("2065550134");
  await page.locator("#location").fill("Seattle");
}

test.describe("/sell attribution survives the quiz", () => {
  test("video01 tags are posted with the lead", async ({ page }) => {
    const site = await startSellServer();
    const posted: Record<string, unknown>[] = [];
    await page.route("**/api/valuation", async (route) => {
      posted.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    const qs =
      "?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video01";
    try {
      await page.goto(`${site.origin}/sell${qs}`);
      await completeQuiz(page);
      await page.locator("#submit").click();
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).toMatchObject({
        utm_source: "meta",
        utm_medium: "paid_social",
        utm_campaign: "seller_valuation_winter2026",
        utm_content: "video01",
        landing_url: `${site.origin}/sell${qs}`,
      });
    } finally {
      await site.close();
    }
  });

  test("video03 tags are posted with the lead", async ({ page }) => {
    const site = await startSellServer();
    const posted: Record<string, unknown>[] = [];
    await page.route("**/api/valuation", async (route) => {
      posted.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    const qs =
      "?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video03";
    try {
      await page.goto(`${site.origin}/sell${qs}`);
      await completeQuiz(page);
      await page.locator("#submit").click();
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0].utm_content).toBe("video03");
    } finally {
      await site.close();
    }
  });

  test("a visit with no tags still submits", async ({ page }) => {
    const site = await startSellServer();
    const posted: Record<string, unknown>[] = [];
    await page.route("**/api/valuation", async (route) => {
      posted.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    try {
      await page.goto(`${site.origin}/sell`);
      await completeQuiz(page);
      await page.locator("#submit").click();
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0].utm_source).toBe("");
      expect(posted[0].utm_content).toBe("");
      expect(posted[0].landing_url).toBe(`${site.origin}/sell`);
    } finally {
      await site.close();
    }
  });
});
