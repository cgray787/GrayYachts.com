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

describe("sell.html FAQ question + consent (SE-82)", () => {
  it("has the exact textarea label with the optional suffix, maxlength and live counter", () => {
    expect(sellHtml).toContain(QUIZ_QUESTION_LABEL);
    expect(sellHtml).toMatch(/Anything you'd like to ask us\?\s*<span[^>]*>\(optional\)<\/span>/);
    expect(sellHtml).toContain('id="faq_question"');
    expect(sellHtml).toContain('maxlength="1000"');
    expect(sellHtml).toContain('id="faqCount"');
  });

  it("has the exact consent checkbox label and small print, unticked by default", () => {
    expect(sellHtml).toContain(CONSENT_LABEL);
    expect(sellHtml).toContain(CONSENT_SMALL_PRINT);
    // The checkbox markup carries no `checked` attribute.
    expect(sellHtml).toMatch(/<input id="faq-consent" type="checkbox">/);
  });

  it("still submits with the question and consent both empty", () => {
    expect(sellHtml).toMatch(/faq_question:\s*faqQuestion,\s*faq_consent:\s*faqConsent/);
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
