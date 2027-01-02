import {listingUrl} from "@/lib/valuation-details";
import {buildPriceGoal} from "@/lib/price-goal";
import {contactConsent, faqConsent} from "@/lib/lead-consent";
import { after, NextResponse } from "next/server";
import { clientIp, rateLimited, rateLimitResponse, VALUATION_LIMIT } from "@/lib/rate-limit";
import {
  attachPhotos,
  insertLead,
  storageConfigured,
  uploadPhoto,
  type StoredPhoto,
} from "@/lib/valuation-store";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { forwardToSellEngine } from "@/lib/sell-engine-forward";
import {
  fromNameOf,
  gmailCredsFromEnv,
  isSingleAddress,
  leadSaveFailureAlertEnabled,
  sendOwnerMail,
  OWNER_ADDRESS,
} from "@/lib/gmail-send";
import { safeErrorName, saveLeadBackup, withTimeout } from "@/lib/valuation-backup";
import { signalNewLead } from "@/lib/valuation-signal";
import { ATTRIBUTION_KEYS as ATTRIBUTION, attributionFromBody } from "@/lib/valuation-attribution";

export const dynamic = "force-dynamic";

/**
 * Lead endpoint for the /sell valuation page.
 *
 * Emails each completed valuation request to Connor. Reply-To is set to the
 * lead's own address, so hitting reply in the inbox goes straight to the owner
 * — speed-to-lead is the single biggest free lever on this funnel and every
 * extra step costs minutes.
 *
 * Sends from the connor@grayyachts.com Gmail login (src/lib/gmail-send.ts),
 * which is also the only address it will deliver to. LEAD_FROM still sets the
 * display name; the address itself is no longer configurable.
 *
 * A lead the database did not save, or did not release to the auto-reply, is
 * backed up to R2 (src/lib/valuation-backup.ts). One alert can go out as well,
 * but only with LEAD_SAVE_FAILURE_ALERT=on, which needs Connor's yes. With no
 * backup and no alert the seller is asked to try again, and a lead left on hold
 * is released later by the hourly check.
 */

const LEAD_TO = process.env.LEAD_TO || OWNER_ADDRESS;
const LEAD_FROM_NAME = fromNameOf(process.env.LEAD_FROM);
/** The seller is waiting on this one; the hourly restore keeps the longer default. */
const INSERT_TIMEOUT_MS = 8_000;
const ALERT_TIMEOUT_MS = 20_000;

/** Fields the quiz collects, in the order they are worth reading. */
const ORDER = [
  ["intent", "Where they are"],
  ["timeframe", "Timeframe"],
  ["length", "Length"],
  ["brand", "Brand"],
  ["year_make_model", "Year, make & model"],
  ["location", "Boat location"],
  ["existing_listing_url", "Existing listing"],
  ["engine_hours", "Engine hours"],
  ["condition", "Condition"],
  ["price_goal", "Price goal"],
] as const;

/** Runs after the response. A bare un-awaited promise can be cut off with the request. */
function afterResponse(task: () => Promise<unknown>) {
  const quiet = async () => {
    try {
      await task();
    } catch (err) {
      console.error("[valuation] follow-up failed", errorLabel(err));
    }
  };
  try {
    after(quiet);
  } catch {
    void quiet();
  }
}

function esc(v: unknown) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Standard error name and status only: anything else can quote what the seller typed. */
function errorLabel(err: unknown) {
  const status = (err as { status?: unknown } | null)?.status;
  const name = safeErrorName(err);
  return typeof status === "number" ? `${name} ${status}` : name;
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    // The database refuses NULs and broken surrogate pairs outright, which would
    // cost us the whole lead. Cleaned here so nested values are covered too.
    body = JSON.parse(await req.text(), (_key, value) =>
      typeof value === "string" ? value.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "") : value,
    );
  } catch {
    return NextResponse.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  // Honeypot: bots fill hidden fields, humans never see them.
  if (body._gotcha || body.hp) {
    return NextResponse.json({ ok: true });
  }

  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim();
  const phone = String(body.phone ?? "").trim();

  if (!name || !email || !phone) {
    return NextResponse.json(
      { ok: false, error: "missing_required" },
      { status: 400 },
    );
  }

  if (name.length > 160 || phone.length > 80 || email.length > 254 ||
      !/^[^\s<>"@]+@[^\s<>"@]+\.[^\s<>"@]+$/.test(email)) {
    return NextResponse.json({ ok: false, error: "invalid_contact" }, { status: 400 });
  }
  for (const [k] of ORDER) if (k !== "existing_listing_url" && body[k]) body[k] = String(body[k]).slice(0, 1500);
  const attributionMap = attributionFromBody(body);
  for (const k of ATTRIBUTION) body[k] = attributionMap[k] ?? "";

  try { body.existing_listing_url=listingUrl(body.existing_listing_url)??''; } catch { return NextResponse.json({ok:false,error:'invalid_listing_url'},{status:400}); }
  body.location=String(body.location??'').trim().slice(0,200);
  const faqQuestion = String(body.faq_question ?? "").trim().slice(0, 1000);
  body.faq_question = faqQuestion;

  // Every accepted lead is a Supabase insert, up to three photo uploads and an
  // email: per-IP limit after the honeypot and validation (so a bot cannot
  // probe the limit with junk), before the first side effect (src/lib/rate-limit.ts).
  const rl = await rateLimited(clientIp(req), VALUATION_LIMIT);
  if (rl.limited) return rateLimitResponse(rl);

  const vessel =
    String(body.year_make_model ?? body.brand ?? "vessel").trim() || "vessel";

  /* Photos arrive already downscaled to ~1600px JPEG by the browser (each
     typically 200-400KB), so ten of them still land well inside Gmail's 25MB
     per-message ceiling — 17MB of decoded bytes is ~22.7MB once re-encoded as
     the base64 the MIME body carries, leaving headroom for the email HTML.
     Re-check here anyway: the client is not a trust boundary, and an oversized
     payload would fail at the provider with a far less obvious error than this
     one. (Resend allowed 40MB; Gmail is the tighter limit of the two.) */
  const MAX_PHOTOS = 10;
  const MAX_PHOTO_BYTES = 17 * 1024 * 1024;
  const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
  const attachments: { filename: string; content: string }[] = [];
  let photoBytes = 0;

  for (const p of rawPhotos.slice(0, MAX_PHOTOS)) {
    if (!p || typeof p !== "object") continue;
    const { filename, content } = p as { filename?: unknown; content?: unknown };
    if (typeof content !== "string" || !content || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(content)) continue;
    // base64 decodes to roughly 3/4 of its own length.
    photoBytes += Math.floor(content.length * 0.75);
    if (photoBytes > MAX_PHOTO_BYTES) {
      console.error("[valuation] photos exceeded size cap — dropping the rest");
      break;
    }
    attachments.push({
      filename:
        typeof filename === "string" && /^[\w.-]{1,64}$/.test(filename)
          ? filename
          : `yacht-${attachments.length + 1}.jpg`,
      content,
    });
  }

  /* Durable copy for the auto-reply pipeline (n8n GY-010 replies to
     valuation_leads with status='new'; signalNewLead wakes it). Runs before the email so a mail
     outage still leaves the lead on file, and never blocks the email if
     Supabase is the one that is down. */
  const chosenId = crypto.randomUUID();
  let leadId: string | null = null;
  let released = false;
  // The database answered and would not take this lead as it is.
  let refused = false;
  // Before the save, so a backup carries the consent even with no database set up.
  Object.assign(attributionMap, contactConsent(body));
  if (storageConfigured()) {
    try {
      const answerMap: Record<string, string> = {};
      for (const [k] of ORDER) if (k !== "existing_listing_url" && body[k]) answerMap[k] = String(body[k]);
      const parsed = buildPriceGoal(body);
      leadId = await insertLead(
        { id: chosenId, name, email, phone, answers: answerMap, attribution: attributionMap, parsed },
        INSERT_TIMEOUT_MS,
      );
      refused = !leadId;
      if (leadId) {
        const stored: StoredPhoto[] = [];
        for (const [i, a] of attachments.entries()) {
          try {
            const p = await uploadPhoto(leadId, i, a.content);
            if (p) stored.push(p);
          } catch {
            console.error("[valuation] one photo upload failed; preserving the lead");
          }
        }
        released = await attachPhotos(leadId, stored);
        if (released) afterResponse(signalNewLead);
        const saved = leadId;
        afterResponse(() => forwardToSellEngine({ lead_id: saved, email, phone, name, vessel }));
        if (faqQuestion) {
          try {
            await insertWebsiteQuestion({
              source: "sell_quiz",
              valuationLeadId: leadId,
              question: faqQuestion,
              consent: faqConsent(body, "sell_quiz"),
            });
          } catch (err) {
            console.error("[valuation] website question insert failed unexpectedly", errorLabel(err));
          }
        }
      }
    } catch (err) {
      console.error("[valuation] storage failed (email still goes out)", errorLabel(err));
    }
  } else {
    console.error("[valuation] storage not configured — lead will not reach the auto-reply queue");
  }

  // Also when it was saved but not released: a held lead is never answered.
  const backedUp = released
    ? false
    : await saveLeadBackup({
        lead_id: leadId ?? chosenId,
        name,
        email,
        phone,
        vessel,
        faq_question: faqQuestion,
        answers: Object.fromEntries(ORDER.filter(([k]) => body[k]).map(([k]) => [k, String(body[k])])),
        attribution: attributionMap,
        parsed: buildPriceGoal(body),
        photos: attachments,
      });

  /** Success only when the lead is in the queue, or something else kept all of it. */
  const answerSeller = (alerted: boolean) => {
    if (released || backedUp || alerted) return NextResponse.json({ ok: true, lead_id: leadId });
    console.error(
      leadId
        ? "[valuation] LEAD STILL ON HOLD: not released, no backup, no alert. The hourly check will try to release it. Lead"
        : "[valuation] LEAD NOT SAVED: no confirmed database row, no backup, no alert. Lead",
      leadId ?? chosenId,
    );
    return NextResponse.json({ ok: false, error: "not_saved" }, { status: 502 });
  };

  const creds = gmailCredsFromEnv(process.env);
  if (!creds) console.error("[valuation] Gmail credentials are not set — no email sent");
  if (!creds || (!released && !leadSaveFailureAlertEnabled(process.env))) return answerSeller(false);

  const answers = ORDER.filter(([k]) => body[k])
    .map(([k, label]) => `<tr><td style="padding:4px 14px 4px 0;color:#8892A5">${label}</td><td style="padding:4px 0;color:#0f172a"><strong>${esc(body[k])}</strong></td></tr>`)
    .join("");

  const attribution = ATTRIBUTION.filter((k) => body[k])
    .map((k) => `<tr><td style="padding:2px 14px 2px 0;color:#8892A5">${k}</td><td style="padding:2px 0;color:#475569">${esc(body[k])}</td></tr>`)
    .join("");

  // Shown only in the alert: what happened to the lead, and what is left of it.
  const problem = leadId
    ? "This lead is on file in Command Center, but it was NOT confirmed as released to the auto-reply."
    : "This lead was NOT confirmed as saved in Command Center.";
  const backupState = !backedUp
    ? `No private backup was confirmed. Keep this email.${leadId ? " The hourly check will also try to release this lead." : ""}`
    : refused
      ? "A private backup is queued for automatic restoration (valuation-leads/ in website storage). The database refused this lead, so if it still does, the backup moves to valuation-leads-refused/ for you to handle."
      : "A private backup is queued for automatic restoration (valuation-leads/ in website storage).";
  // The alert drops a Reply-To that could stop it: non-ASCII fails MIME encoding.
  const alertReplyTo = /^[\x21-\x7E]+$/.test(email) && isSingleAddress(email) ? email : undefined;

  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:640px">
    <p style="font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#C9A96E;margin:0 0 6px">
      Gray Yachts &middot; new valuation request
    </p>
    <h2 style="margin:0 0 4px;font-size:22px;color:#0f172a">${esc(name)}</h2>
    <p style="margin:0 0 18px;color:#475569">${esc(vessel)}</p>
    ${
      released
        ? ""
        : `<p style="margin:0 0 18px;padding:12px;border:2px solid #ef4444;font-size:14px;color:#0f172a">
             <strong>${problem}</strong><br>${backupState}
           </p>`
    }

    <p style="margin:0 0 18px">
      <a href="mailto:${esc(email)}" style="color:#0f172a">${esc(email)}</a><br>
      <a href="tel:${esc(phone.replace(/[^\d+]/g, ""))}" style="color:#0f172a">${esc(phone)}</a>
    </p>

    <table style="border-collapse:collapse;font-size:14px;margin-bottom:20px">${answers}</table>

    ${
      attachments.length
        ? `<p style="margin:0 0 18px;font-size:14px;color:#0f172a">
             <strong>${attachments.length} photo${attachments.length === 1 ? "" : "s"} attached</strong>
             &mdash; they asked for a full market comp.
           </p>`
        : ""
    }

    ${
      faqQuestion
        ? `<p style="margin:0 0 18px;font-size:14px;color:#0f172a"><strong>Question:</strong> ${esc(faqQuestion)}</p>`
        : ""
    }

    ${
      attribution
        ? `<p style="font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:#8892A5;margin:0 0 6px">Where they came from</p>
           <table style="border-collapse:collapse;font-size:12px">${attribution}</table>`
        : ""
    }

    ${
      released || leadId
        ? `<p style="margin:24px 0"><a href="https://command.graycapital.org/valuation-leads" style="display:inline-block;background:#203342;color:white;padding:14px 20px;border-radius:4px;text-decoration:none">Open Seller Inquries</a></p>`
        : ""
    }
    <p style="margin-top:24px;font-size:12px;color:#8892A5">
      ${
        !released && !alertReplyTo
          ? "Replying to this email will not reach the seller. Use the contact details above."
          : `Reply to this email to answer ${esc(name.split(" ")[0] || "them")} directly.`
      }
    </p>
  </div>`;

  const mail = {
    fromName: LEAD_FROM_NAME,
    to: LEAD_TO,
    replyTo: email,
    subject: `New valuation request — ${name} (${vessel})`,
    html,
    ...(attachments.length
      ? {
          attachments: attachments.map((a) => ({
            filename: a.filename,
            contentType: "image/jpeg",
            base64: a.content,
          })),
        }
      : {}),
  };

  if (!released) {
    // Has its own switch, checked above and again in sendOwnerMail. It replaces
    // the normal owner email, so a failed submission never produces two.
    let alerted = false;
    try {
      const sent = await withTimeout(
        sendOwnerMail(
          creds,
          {
            ...mail,
            to: OWNER_ADDRESS,
            replyTo: alertReplyTo,
            subject: `${leadId ? "NOT RELEASED to auto-reply" : "NOT SAVED to Command Center"}: ${mail.subject}`,
          },
          undefined,
          undefined,
          { lostLeadAlert: true },
        ),
        ALERT_TIMEOUT_MS,
      );
      // Gmail can answer 2xx without a message id: not proof it was sent.
      alerted = typeof sent.id === "string" && Boolean(sent.id.trim()) && sent.id !== "suppressed";
      if (!alerted) console.error("[valuation] lost-lead alert not confirmed");
    } catch (err) {
      console.error("[valuation] lost-lead alert failed", errorLabel(err));
    }
    return answerSeller(alerted);
  }

  /* Gmail has no idempotency key, so the `valuation-alert-${leadId}` guard
     that deduplicated Resend retries is gone. A retried request can therefore
     deliver a second copy of the same alert — a duplicate in Connor's inbox is
     an acceptable trade for a lost lead. */
  try {
    await sendOwnerMail(creds, mail);
  } catch (err) {
    // The lead is saved and released, so a mail failure is not the seller's problem.
    console.error("[valuation] gmail send failed", errorLabel(err));
  }

  return answerSeller(false);
}
