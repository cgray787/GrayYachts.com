import {listingUrl} from "@/lib/valuation-details";
import {buildPriceGoal} from "@/lib/price-goal";
import {contactConsent, faqConsent} from "@/lib/lead-consent";
import { NextResponse } from "next/server";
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
  sendOwnerMail,
  OWNER_ADDRESS,
} from "@/lib/gmail-send";
import { ATTRIBUTION_KEYS as ATTRIBUTION, attributionFromBody } from "@/lib/valuation-attribution";
import { safeErrorName, saveLostLead, withTimeout } from "@/lib/lost-lead-store";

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
 * If the lead database fails to save a lead, a private copy goes to R2 and one
 * alert is sent even though owner email is otherwise off. The seller is told it
 * worked only if the alert was confirmed sent or the copy is complete.
 */

const LEAD_TO = process.env.LEAD_TO || OWNER_ADDRESS;
const LEAD_FROM_NAME = fromNameOf(process.env.LEAD_FROM);
const ALERT_TIMEOUT_MS = 20_000;
/** Far above what the form sends; bounds the R2 writes one request can cause. */
const MAX_COPY_PHOTOS = 50;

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

/** A base64 JPEG as sent by the form, or null. */
function validPhoto(p: unknown, position: number) {
  if (!p || typeof p !== "object") return null;
  const { filename, content } = p as { filename?: unknown; content?: unknown };
  if (typeof content !== "string" || !content || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(content)) return null;
  return {
    filename:
      typeof filename === "string" && /^[\w.-]{1,64}$/.test(filename)
        ? filename
        : `yacht-${position}.jpg`,
    content,
  };
}

export async function POST(req: Request) {
  const receivedAt = new Date();
  let body: Record<string, unknown>;
  try {
    body = await req.json();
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
    const photo = validPhoto(p, attachments.length + 1);
    if (!photo) continue;
    // base64 decodes to roughly 3/4 of its own length.
    photoBytes += Math.floor(photo.content.length * 0.75);
    if (photoBytes > MAX_PHOTO_BYTES) {
      console.error("[valuation] photos exceeded size cap — dropping the rest");
      break;
    }
    attachments.push(photo);
  }

  /** Everything the seller sent, for when the database cannot take it. */
  const copyLead = async () => {
    // Every valid photo, not just the ones that fit in the email.
    const photos: { filename: string; content: string }[] = [];
    for (const p of rawPhotos) {
      const photo = validPhoto(p, photos.length + 1);
      if (photo) photos.push(photo);
    }
    const omitted = Math.max(0, photos.length - MAX_COPY_PHOTOS);
    const submitted = { ...body };
    delete submitted.photos; // saved as separate objects
    const saved = await saveLostLead(
      {
        name,
        email,
        phone,
        answers: Object.fromEntries(ORDER.filter(([k]) => body[k]).map(([k]) => [k, body[k]])),
        location: body.location,
        existing_listing_url: body.existing_listing_url,
        faq_question: faqQuestion,
        attribution: attributionMap,
        consent: {
          ...contactConsent(body, receivedAt),
          ...faqConsent(body, "sell_quiz", receivedAt),
        },
        submitted,
        ...(omitted ? { photos_omitted: omitted } : {}),
      },
      photos.slice(0, MAX_COPY_PHOTOS),
      receivedAt,
    );
    return omitted && saved === "complete" ? "partial" : saved;
  };

  /* Durable copy for the auto-reply pipeline (n8n GY-010 polls
     valuation_leads for status='new'). Runs before the email so a mail
     outage still leaves the lead on file, and never blocks the email if
     Supabase is the one that is down. */
  let leadId: string | null = null;
  // True only when the save failed. A duplicate dropped by the database's
  // identity trigger also has no id, but that lead is already on file.
  let notSaved = false;
  if (storageConfigured()) {
    try {
      const answerMap: Record<string, string> = {};
      for (const [k] of ORDER) if (k !== "existing_listing_url" && body[k]) answerMap[k] = String(body[k]);
      const parsed = buildPriceGoal(body);
      leadId = await insertLead({
        name, email, phone, answers: answerMap,
        attribution: { ...attributionMap, ...contactConsent(body) },
        parsed,
      });
    } catch (err) {
      notSaved = true;
      console.error("[valuation] lead insert failed", errorLabel(err));
    }
  } else {
    notSaved = true;
    console.error("[valuation] storage not configured — lead will not reach the auto-reply queue");
  }

  if (leadId) {
    try {
      const stored: StoredPhoto[] = [];
      for (const [i, a] of attachments.entries()) {
        try {
          const p = await uploadPhoto(leadId, i, a.content);
          if (p) stored.push(p);
        } catch {
          console.error("[valuation] one photo upload failed; preserving the lead");
        }
      }
      await attachPhotos(leadId, stored);
      // Fire-and-forget: bound at 3s inside the helper, but do not delay
      // the seller response or Connor's email notification.
      void Promise.resolve(forwardToSellEngine({ lead_id: leadId, email, phone, name, vessel })).catch((err) => {
        console.error("[valuation] sell-engine forward failed unexpectedly", errorLabel(err));
      });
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
    } catch (err) {
      console.error("[valuation] storage failed (email still goes out)", errorLabel(err));
    }
  }

  const copy = notSaved ? await copyLead() : null;

  const creds = gmailCredsFromEnv(process.env);
  if (!creds) {
    console.error("[valuation] Gmail credentials are not set — lead not delivered");
    // No alert can be sent, so only a complete copy can keep an unsaved lead.
    if (copy === "complete") return NextResponse.json({ ok: true, lead_id: null });
    return NextResponse.json(
      { ok: false, error: "mailer_unconfigured" },
      { status: 500 },
    );
  }

  const answers = ORDER.filter(([k]) => body[k])
    .map(([k, label]) => `<tr><td style="padding:4px 14px 4px 0;color:#8892A5">${label}</td><td style="padding:4px 0;color:#0f172a"><strong>${esc(body[k])}</strong></td></tr>`)
    .join("");

  const attribution = ATTRIBUTION.filter((k) => body[k])
    .map((k) => `<tr><td style="padding:2px 14px 2px 0;color:#8892A5">${k}</td><td style="padding:2px 0;color:#475569">${esc(body[k])}</td></tr>`)
    .join("");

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
      copy
        ? `<p style="margin:0 0 18px;padding:12px;border:2px solid #ef4444;font-size:14px;color:#0f172a">
             <strong>This lead was NOT saved to Command Center.</strong><br>
             ${
               copy === "complete"
                 ? "A private copy was saved in website storage (lost-leads/valuation/)."
                 : copy === "partial"
                   ? "The private copy in website storage (lost-leads/valuation/) is incomplete. Keep this email."
                   : "The private copy was NOT saved either. This email may be the only record."
             }
           </p>`
        : ""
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
      copy
        ? ""
        : `<p style="margin:24px 0"><a href="https://command.graycapital.org/valuation-leads" style="display:inline-block;background:#203342;color:white;padding:14px 20px;border-radius:4px;text-decoration:none">Open Seller Inquries</a></p>`
    }
    <p style="margin-top:24px;font-size:12px;color:#8892A5">
      ${
        copy && !alertReplyTo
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

  if (copy) {
    // The one send allowed past the owner-email switch. It is also the only
    // send for this lead when GY_OWNER_EMAIL=on, so there is never a second.
    try {
      const sent = await withTimeout(
        sendOwnerMail(
          creds,
          {
            ...mail,
            to: OWNER_ADDRESS,
            // The address is still in the body and the private copy.
            replyTo: alertReplyTo,
            subject: `NOT SAVED to Command Center: ${mail.subject}`,
          },
          undefined,
          undefined,
          { lostLeadAlert: true },
        ),
        ALERT_TIMEOUT_MS,
      );
      // Gmail can answer 2xx without a message id: not proof it was sent.
      const id: unknown = sent.id;
      if (typeof id !== "string" || !id.trim() || id === "suppressed") {
        throw new Error("alert not confirmed");
      }
    } catch (err) {
      console.error("[valuation] lost-lead alert failed", errorLabel(err));
      if (copy !== "complete") {
        return NextResponse.json({ ok: false, error: "lead_not_saved" }, { status: 503 });
      }
    }
    return NextResponse.json({ ok: true, lead_id: null });
  }

  /* Gmail has no idempotency key, so the `valuation-alert-${leadId}` guard
     that deduplicated Resend retries is gone. A retried request can therefore
     deliver a second copy of the same alert — a duplicate in Connor's inbox is
     an acceptable trade for a lost lead. */
  try {
    await sendOwnerMail(creds, mail);
  } catch (err) {
    console.error("[valuation] gmail send failed", errorLabel(err));
    return NextResponse.json(
      leadId ? { ok: true, lead_id: leadId } : { ok: false, error: "send_failed" },
      { status: leadId ? 200 : 502 },
    );
  }

  return NextResponse.json({ ok: true, lead_id: leadId });
}
