/**
 * The two client portal auth emails, word for word as Connor approved them
 * (docs/portal-password-email-wording-draft.md). Gray Yachts only, no dashes
 * outside the web address.
 *
 * The approved wording describes a button but no visual design, so the HTML
 * version is the same text in a plain layout with one navy and gold button.
 */

export type PortalEmailKind = "invite" | "recovery";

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

  const p = (s: string) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#1b2333;">${escapeHtml(s)}</p>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(c.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;">
<tr><td style="background:#060a12;padding:20px 28px;font-family:Georgia,'Times New Roman',serif;font-size:22px;color:#C9A96E;">Gray Yachts</td></tr>
<tr><td style="padding:28px;font-family:Arial,Helvetica,sans-serif;">
${p(hi)}
${c.lines.map(p).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td style="background:#060a12;border:1px solid #C9A96E;border-radius:8px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 22px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#C9A96E;text-decoration:none;">${escapeHtml(c.button)}</a></td></tr></table>
${c.after.map(p).join("\n")}
<p style="margin:24px 0 0;font-size:16px;line-height:1.5;color:#1b2333;">Connor Gray<br>Gray Yachts</p>
</td></tr></table>
</td></tr></table>
</body></html>
`;
  return { subject: c.subject, text, html };
}
