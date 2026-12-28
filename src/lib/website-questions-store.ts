/**
 * Durable copy of a visitor-typed question, for the Stage 7 FAQ agent.
 *
 * Goes to the Website DB when configured (src/lib/website-db.ts), otherwise to
 * Supabase, where `website_questions` does not exist in production yet. So
 * every failure — missing table, unconfigured env, timeout, 4xx/5xx — is
 * caught and swallowed here. This must never throw and never delay or block
 * the lead email; it is a side record, not the lead itself. Plain REST, same
 * pattern as src/lib/valuation-store.ts, to skip supabase-js in the Worker
 * bundle.
 */

import type { FaqConsent } from "@/lib/lead-consent";
import { isWebsiteDbConfigured, websiteDbFetch } from "@/lib/website-db";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

export type WebsiteQuestionSource = "sell_quiz" | "contact_form";

export type WebsiteQuestionInput = {
  source: WebsiteQuestionSource;
  valuationLeadId: string | null;
  question: string;
  consent: FaqConsent;
};

export async function insertWebsiteQuestion(input: WebsiteQuestionInput): Promise<boolean> {
  const question = input.question.trim().slice(0, 1000);
  if (!question) return false;

  const useWebsiteDb = await isWebsiteDbConfigured();
  if (!useWebsiteDb && (!SUPABASE_URL || !SERVICE_KEY)) {
    console.error("[website-questions] not configured — question not saved");
    return false;
  }

  try {
    const headers = { "Content-Type": "application/json", Prefer: "return=minimal" };
    const request = {
      method: "POST",
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        source: input.source,
        valuation_lead_id: input.valuationLeadId,
        question,
        faq_consent: input.consent.faq_consent,
        faq_consent_version: input.consent.faq_consent_version,
        faq_consent_at: input.consent.faq_consent_at,
        faq_consent_source: input.consent.faq_consent_source,
      }),
    };
    const res = useWebsiteDb
      ? await websiteDbFetch("/website_questions", { ...request, headers })
      : await fetch(`${SUPABASE_URL}/rest/v1/website_questions`, {
          ...request,
          headers: { apikey: SERVICE_KEY!, Authorization: `Bearer ${SERVICE_KEY}`, ...headers },
        });
    if (!res.ok) {
      // Status only — the response body is not guaranteed to omit the question.
      console.error("[website-questions] insert failed", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[website-questions] insert failed", err instanceof Error ? err.message : "unknown error");
    return false;
  }
}
