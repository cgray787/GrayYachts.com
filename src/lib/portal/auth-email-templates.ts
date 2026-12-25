/**
 * The two client portal auth emails, word for word as Connor approved them
 * (docs/portal-password-email-wording-draft.md). Gray Yachts only, no dashes
 * outside the web address.
 *
 * The approved wording describes a button but no visual design. The HTML
 * version uses the look of the GrayYachts Sign invitation email, which Connor
 * preferred, with the approved words unchanged.
 */

export type PortalEmailKind = "invite" | "recovery";

export const LOGO_URL = "https://grayyachts.com/brand/logo-nav-gold.png";
/** Copied from the signing service into this site public/brand. */
export const DOC_ICON_URL = "https://grayyachts.com/brand/email-doc-icon.png";

export type PortalAuthEmail = { subject: string; text: string; html: string };

export const INVITE_SUBJECT = "Set up your Gray Yachts client portal password";
export const RECOVERY_SUBJECT = "Reset your Gray Yachts client portal password";

function greeting(firstName: string | null): string {
  return firstName ? `Hi ${firstName},` : "Hi there,";
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type Copy = { subject: string; lines: string[]; button: string; after: string[]; };

function copyFor(kind: PortalEmailKind): Copy {
  if (kind === "invite") {
    return {
      subject: INVITE_SUBJECT,
      lines: [
        "Welcome to your Gray Yachts client portal. Your documents, contracts and boat details will be kept there for you.",
        "Press the button below to choose your password and open your portal.",
      ],
      button: "Set Up My Password",
      after: [
        "This link works once and expires after a short time. If it has expired, go to grayyachts.com/forgot-password and we will send you a new one.",
        "If you were not expecting this email, you can ignore it.",
      ],
    };
  }
  return {
    subject: RECOVERY_SUBJECT,
    lines: [
      "We received a request to reset the password for your Gray Yachts client portal.",
      "Press the button below to choose a new password.",
    ],
    button: "Choose a New Password",
    after: [
      "This link works once and expires after a short time. If you did not ask for this, you can ignore this email and your password will stay the same.",
    ],
  };
}

export function buildPortalAuthEmail(kind: PortalEmailKind, firstName: string | null, link: string): PortalAuthEmail {
  const c = copyFor(kind);
  const hi = greeting(firstName);
  const text = [
    hi,
    "",
    ...c.lines.flatMap((l) => [l, ""]),
    c.button,
    link,
    "",
    ...c.after.flatMap((l) => [l, ""]),
    "Connor Gray",
    "Gray Yachts",
    "",
  ].join("\n");

  // Look copied from the GrayYachts Sign invitation email (graysign apps/api/src/mail.ts,
  // renderEmail): navy header with the centered gold logo, white card with the gold
  // document icon, gold button, cream "Sent by" panel. Tables and inline styles only.
  const greetingHtml = `<p style="margin:0 0 14px;text-align:center;font-size:16px;line-height:23px;color:#0b1220;">${escapeHtml(hi)}</p>`;
  const line = (t: string) =>
    `<p style="margin:0 0 14px;text-align:center;font-size:14px;line-height:21px;color:#55607a;">${escapeHtml(t)}</p>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(c.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;"><tr><td align="center" style="padding:0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
<tr><td style="background:#060a12;padding:26px 12px;" align="center">
<img src="${LOGO_URL}" width="57" height="64" alt="Gray Yachts" style="display:block;border:0;margin:0 auto;">
</td></tr>
<tr><td style="padding:24px 16px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" style="max-width:560px;width:100%;background:#ffffff;border:1px solid #dfe2e8;border-radius:6px;">
<tr><td style="padding:30px 24px 26px;text-align:center;">
<img src="${DOC_ICON_URL}" width="48" height="48" alt="" style="display:block;border:0;margin:0 auto 18px;">
${greetingHtml}
${c.lines.map(line).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:8px auto 22px;"><tr><td style="background:#c9a96e;border-radius:4px;" align="center"><a href="${escapeHtml(link)}" style="display:inline-block;padding:13px 32px;font-size:15px;font-weight:600;color:#060a12;text-decoration:none;">${escapeHtml(c.button)}</a></td></tr></table>
${c.after.map(line).join("\n")}
</td></tr>
</table>
</td></tr>
<tr><td style="padding:16px 16px 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" style="max-width:560px;width:100%;background:#f8f6f1;border:1px solid #e7e0d2;border-radius:6px;"><tr><td style="padding:18px 24px;">
<p style="margin:0 0 4px;font-size:12px;line-height:18px;color:#55607a;">Sent by</p>
<p style="margin:0;font-size:15px;line-height:21px;font-weight:600;color:#0b1220;">Connor Gray</p>
<p style="margin:4px 0 0;font-size:13px;line-height:19px;color:#55607a;">Gray Yachts</p>
</td></tr></table></td></tr>
</table>
</td></tr></table>
</body></html>
`;
  return { subject: c.subject, text, html };
}
