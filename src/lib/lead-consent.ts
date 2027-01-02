/** The paragraph under the Send button on /sell: sending the form is the consent. */
export const SMS_CONSENT_VERSION = 'valuation-consent-on-send-2026-12-29';
/** The earlier checkbox. Still sent by a page someone already had open. */
const SMS_CHECKBOX_VERSION = 'valuation-inquiry-sms-2026-10-18';
export const FAQ_CONSENT_VERSION = 'faq-question-2026-12-09';

export function contactConsent(body: Record<string, unknown>, now = new Date()): Record<string, string> {
  const old = body.sms_consent_version === SMS_CHECKBOX_VERSION;
  const granted = body.sms_opt_in === true && (old || body.sms_consent_version === SMS_CONSENT_VERSION);
  return {
    sms_consent: String(granted),
    sms_consent_at: now.toISOString(),
    sms_consent_source: 'grayyachts.com/sell',
    sms_consent_version: old ? SMS_CHECKBOX_VERSION : SMS_CONSENT_VERSION,
  };
}

export type FaqConsentSource = 'sell_quiz' | 'contact_form';

export type FaqConsent = {
  faq_consent: boolean;
  faq_consent_version: string;
  faq_consent_at: string | null;
  faq_consent_source: 'grayyachts.com/sell' | 'grayyachts.com/contact';
};

/** The sell quiz sends its question as `faq_question`; the contact form reuses `message`. */
function questionText(body: Record<string, unknown>, source: FaqConsentSource): string {
  const raw = body[source === 'sell_quiz' ? 'faq_question' : 'message'];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Consent to reuse a visitor's question for the public FAQ — opt-in, never inferred. */
export function faqConsent(
  body: Record<string, unknown>,
  source: FaqConsentSource,
  now = new Date(),
): FaqConsent {
  const hasQuestion = questionText(body, source).length > 0;
  const granted =
    body.faq_consent === true && body.faq_consent_version === FAQ_CONSENT_VERSION && hasQuestion;
  return {
    faq_consent: granted,
    faq_consent_version: FAQ_CONSENT_VERSION,
    faq_consent_at: granted ? now.toISOString() : null,
    faq_consent_source: source === 'sell_quiz' ? 'grayyachts.com/sell' : 'grayyachts.com/contact',
  };
}
