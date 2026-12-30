import {describe, it, expect} from 'vitest';
import {contactConsent, faqConsent, SMS_CONSENT_VERSION, FAQ_CONSENT_VERSION} from './lead-consent';

describe('recorded text consent', () => {
  it('requires an explicit boolean and the displayed version', () => {
    for (const body of [{}, {sms_opt_in:'true'}, {sms_opt_in:true}, {sms_opt_in:true,sms_consent_version:'old'}]) {
      expect(contactConsent(body).sms_consent).toBe('false');
    }
  });
  it('keeps the wording a seller really saw when an older page was still open', () => {
    const old = 'valuation-inquiry-sms-2026-10-18';
    expect(contactConsent({sms_opt_in:true,sms_consent_version:old})).toMatchObject({sms_consent:'true',sms_consent_version:old});
    expect(contactConsent({sms_opt_in:false,sms_consent_version:old}).sms_consent).toBe('false');
  });
  it('uses server time rather than a client supplied timestamp', () => {
    const now=new Date('2026-10-18T22:00:00Z');
    expect(contactConsent({sms_opt_in:true,sms_consent_version:SMS_CONSENT_VERSION,sms_consent_at:'2030-01-01'},now))
      .toEqual({sms_consent:'true',sms_consent_version:SMS_CONSENT_VERSION,
        sms_consent_at:now.toISOString(),sms_consent_source:'grayyachts.com/sell'});
  });
});

describe('faqConsent', () => {
  const now = new Date('2026-12-09T22:00:00Z');

  it('is false by default — unticked, missing version, or no question', () => {
    const cases: Record<string, unknown>[] = [
      {},
      {faq_question: 'How long does a sale take?'}, // not ticked
      {faq_consent: true, faq_question: 'How long does a sale take?'}, // no version
      {faq_consent: true, faq_consent_version: 'old', faq_question: 'How long does a sale take?'},
      {faq_consent: 'true', faq_consent_version: FAQ_CONSENT_VERSION, faq_question: 'How long does a sale take?'},
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION, faq_question: '   '}, // blank question
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION}, // no question at all
    ];
    for (const body of cases) {
      const r = faqConsent(body, 'sell_quiz', now);
      expect(r.faq_consent).toBe(false);
      expect(r.faq_consent_at).toBeNull();
    }
  });

  it('grants consent for the sell quiz when ticked, versioned, and a question exists', () => {
    const r = faqConsent(
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION, faq_question: 'Do you list on YachtWorld?'},
      'sell_quiz',
      now,
    );
    expect(r).toEqual({
      faq_consent: true,
      faq_consent_version: FAQ_CONSENT_VERSION,
      faq_consent_at: now.toISOString(),
      faq_consent_source: 'grayyachts.com/sell',
    });
  });

  it('grants consent for the contact form using `message` as the question field', () => {
    const r = faqConsent(
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION, message: 'Do you handle out-of-state buyers?'},
      'contact_form',
      now,
    );
    expect(r.faq_consent).toBe(true);
    expect(r.faq_consent_source).toBe('grayyachts.com/contact');
  });

  it('does not grant contact-form consent from a `faq_question` key (wrong field for that source)', () => {
    const r = faqConsent(
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION, faq_question: 'Only on the quiz body'},
      'contact_form',
      now,
    );
    expect(r.faq_consent).toBe(false);
  });

  it('uses server time rather than a client supplied timestamp', () => {
    const r = faqConsent(
      {faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION, faq_question: 'q', faq_consent_at: '2030-01-01'},
      'sell_quiz',
      now,
    );
    expect(r.faq_consent_at).toBe(now.toISOString());
  });
});
