import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/* SE-82: Connor approved this exact wording for the FAQ-question consent box
 * on both the /sell quiz and the two contact forms. These guard it staying
 * byte-for-byte what he signed off on. */

const decode = (s: string) => s.replace(/&#8217;/g, "'").replace(/&amp;/g, "&");

const sellHtml = decode(readFileSync("public/sell.html", "utf8"));
const inquiryForm = readFileSync("src/components/marketing/inquiry-form.tsx", "utf8");
const yachtInquiryForm = readFileSync("src/components/marketing/yacht-inquiry-form.tsx", "utf8");

const CONSENT_LABEL = "Yes, you may use my question to help future clients.";
const CONSENT_SMALL_PRINT = "Optional. Your name and details are never shown.";
const QUIZ_QUESTION_LABEL = "Anything you'd like to ask us?";

/** The `<input ... />` tag containing `marker`, so a `checked` check can't be fooled by unrelated later text. */
function inputTagAround(src: string, marker: string): string {
  const markerIdx = src.indexOf(marker);
  if (markerIdx === -1) throw new Error(`"${marker}" not found`);
  const tagStart = src.lastIndexOf("<input", markerIdx);
  const tagEnd = src.indexOf("/>", markerIdx);
  return src.slice(tagStart, tagEnd + 2);
}

describe("sell.html no longer asks the FAQ question (SE-199 4 step form)", () => {
  it("drops the question box and its own FAQ reuse consent from the contact step", () => {
    expect(sellHtml).not.toContain('id="faq_question"');
    expect(sellHtml).not.toContain('id="faq-consent"');
    expect(sellHtml).not.toContain(QUIZ_QUESTION_LABEL);
  });

  it("keeps the API accepting faq_question from older pages", () => {
    expect(readFileSync("src/app/api/valuation/route.ts", "utf8")).toContain("body.faq_question");
  });
});

describe("inquiry-form.tsx FAQ consent (SE-82)", () => {
  it("has the exact consent checkbox label and small print, unticked by default", () => {
    expect(inquiryForm).toContain(CONSENT_LABEL);
    expect(inquiryForm).toContain(CONSENT_SMALL_PRINT);
    expect(inputTagAround(inquiryForm, 'id="iq-faq-consent"')).not.toContain("checked");
  });
});

describe("yacht-inquiry-form.tsx FAQ consent (SE-82)", () => {
  it("has the exact consent checkbox label and small print, unticked by default", () => {
    expect(yachtInquiryForm).toContain(CONSENT_LABEL);
    expect(yachtInquiryForm).toContain(CONSENT_SMALL_PRINT);
    expect(inputTagAround(yachtInquiryForm, 'name="faq_consent"')).not.toContain("checked");
  });
});
