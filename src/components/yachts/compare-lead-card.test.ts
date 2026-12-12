import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CompareLeadCard } from "./compare-lead-card";

const left = {
  year: 2022,
  builder: "Benetti",
  name: "Serenity II",
  url: "https://www.yachtworld.com/yacht/2022-benetti-oasis-40m",
};
const right = {
  year: 2021,
  builder: "Oyster",
  name: "Windchaser",
  url: "https://www.boattrader.com/boat/2021-oyster-745",
};

describe("CompareLeadCard", () => {
  const html = renderToStaticMarkup(createElement(CompareLeadCard, { left, right }));

  it("renders the approved title and a chip for each boat", () => {
    expect(html).toContain("Get Connor&#x27;s take on these two boats");
    expect(html).toContain("2022 Benetti Serenity II");
    expect(html).toContain("2021 Oyster Windchaser");
  });

  it("leaves OK to text me unchecked", () => {
    const box = html.match(/<input[^>]*name="sms_consent"[^>]*>/)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).not.toMatch(/\bchecked\b/);
    expect(html).toContain("OK to text me");
  });

  it("does not mention Jeff Brown Yachts", () => {
    expect(html).not.toMatch(/jeff brown|jby|jeffbrownyachts/i);
  });
});