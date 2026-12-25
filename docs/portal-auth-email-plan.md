# Client portal email sending: how Supabase Auth emails can go out from connor@grayyachts.com

Prepared Dec 23, 2026, about 1:10 PM PT. Plan and draft code only. Nothing was changed in Supabase, Google, Cloudflare or Infisical. No login, credential, secret or app password was created, no email was sent, nothing was merged or deployed.

## Short answer

**It can use the existing Google account (connor@grayyachts.com) and it costs nothing extra.** The Send Email hook is available on the Free and Pro plans, and custom SMTP works on every plan including Free (Supabase docs, checked today). Gmail API sending is part of the existing Google Workspace account.

**Recommendation:** a Supabase "Send Email" hook that calls a new route on the existing portal Worker (grayyachts-com), POST /api/portal/auth/send-email-hook. The route checks the Standard Webhooks signature, sends only the invite and recovery emails, using the two approved wordings, through the Gmail API as connor@grayyachts.com with the Gmail credential the portal Worker already has. Supabase never receives a Google credential. It is built and off by default in draft PR #156.

## 1. Facts found today (read only)

| Item | Finding | Source |
| --- | --- | --- |
| Portal Worker Gmail secrets (names) | GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_REFRESH_TOKEN_GRAYYACHTS are bound on grayyachts-com | wrangler secret list |
| Signing Worker Gmail secrets (names) | the same three names on graysign-api | wrangler secret list |
| Auth method | OAuth client id and secret plus a long lived refresh token, Gmail API users/me/messages/send | GrayYachts.com src/lib/gmail-send.ts:9-12, 17-18, 65-72 |
| Account and scopes of the Infisical /google copy | refresh OK, mailbox connor@grayyachts.com, scopes gmail.compose, gmail.readonly, gmail.send (checked 1:02 PM PT today by refresh plus tokeninfo; no secret printed, nothing sent) | /workspace/se63/live-token-check.sh run through secret run --path /google |
| Is the signing service's credential the same? | Probably yes, not proven. A Dec 19 script /workspace/graysign-live-test/cf_gmail_secrets.py:27-31 copies the three /google values onto graysign-api. Worker secret values cannot be read back, so whether the live values still match is UNVERIFIED. The signing code was first written for its own gmail.compose consent (graysign scripts/connect-gmail.py, SCOPE line 13). | as listed |
| Portal sender limits | sendOwnerMail only sends to connor@grayyachts.com (gmail-send.ts:212) and is suppressed unless GY_OWNER_EMAIL=on (gmail-send.ts:315). So it cannot send client emails as written; the hook has its own narrow sender that reuses only the credential reader. | as listed |
| Supabase plan | could not be read: the management token lists no organizations and gets 403 on the organization. Not needed: both options are on Free and Pro. | Management API GET |
| Supabase settings (GET today) | email provider on, magic link NOT disabled (external_email_magic_link_disabled false), signups disabled, mailer_otp_exp 3600, mailer_otp_length 8, password_min_length 6, site_url http://localhost:3000, rate_limit_email_sent 2, rate_limit_verify 30, rate_limit_otp 30, smtp_max_frequency 60, no SMTP host, send email hook disabled with no URI or secret, captcha off | Management API GET config/auth, named non secret fields only |
| Auth users | 1: connorgray41@gmail.com, confirmed, email provider | Auth admin GET |

## 2. Options compared

### Option A: Send Email hook on the portal Worker (recommended)
- Credential: none new. Uses the Gmail secrets already on grayyachts-com. Supabase gets only a hook signing secret, which Supabase generates when the hook is configured.
- If leaked: the hook secret only lets someone forge hook calls to our route. Our route still sends only the two fixed templates, to the address in the payload, with a link only to grayyachts.com. It cannot read mail.
- Where it lives: hook secret on the portal Worker (and in Supabase). Google credential stays where it already is, on the portal Worker.
- Connor steps: none for Google if the existing credential is reused. He approves: deploy of the route, the hook secret being set on the Worker, turning the hook on in Supabase, and the send limit.
- Cost: none.
- Limits: Supabase gives an HTTP hook a 5 second budget in total. Retries happen only for 429 or 503 with a retry-after header (Supabase Auth Hooks docs).
- What breaks: if the route is down or refuses, Supabase reports the email as failed. Password reset requests from the portal still show the same "check your email" answer (see section 4).

### Option A variants: where the hook runs
| Place | Google credential | Notes |
| --- | --- | --- |
| Route on the portal Worker (recommended) | already there, nothing copied | one deploy, same code base as the password screens, logs in the same Worker |
| Separate small Worker | would need a copy of a Gmail credential placed on it | extra Worker to deploy and watch; no benefit unless we want the Google credential away from the site code |
| Supabase Edge Function | a Gmail credential would have to be stored as a Supabase function secret | puts a Google credential into Supabase, which the brief rules out if it is the signing service's credential, and it probably is the same one |

### Option B1: Google SMTP (smtp.gmail.com) with an app password
- Credential: a new 16 character app password for connor@grayyachts.com. Needs 2-Step Verification on; app passwords are revoked when the Google password changes; Google says they are "not recommended" (Google Account Help, app passwords).
- If leaked: an app password signs in to the whole mailbox over SMTP and IMAP, so it can read mail and send as Connor. Wider than sending only.
- Where it lives: stored in Supabase SMTP settings.
- Connor steps: create the app password himself (his Google sign in and 2-Step).
- Limit: smtp.gmail.com counts toward the 2,000 messages a day Workspace limit.
- Cannot be limited to one sender address beyond being that account's password.

### Option B2: Workspace SMTP relay (smtp-relay.gmail.com)
- Credential: either SMTP authentication with a Workspace user's password, or an allowed IP list set by a Workspace admin (Google Workspace Help, SMTP relay). Supabase's outbound IPs are not fixed and known to us (assumption, not checked), so IP allow listing is impractical; that leaves the account password.
- If leaked: the account password is the widest credential of all.
- Connor steps: Workspace admin console change to the relay setting.
- Not suitable.

### Credential scope questions
- Can a Google credential be limited to sending only? Yes, by scope: gmail.send is "Send email on your behalf" (Gmail API scopes page). The existing token also has gmail.compose and gmail.readonly, so it is wider than sending only.
- Can it be limited to one address? Not to one recipient. A user OAuth token acts as that one mailbox, so the From is that mailbox, but it can send to anyone. Service accounts need domain wide delegation granted by a Workspace admin, which is broader to set up, so not recommended.
- New credential needed? No. The portal Worker's existing Gmail credential can send these emails. Narrowest possible would be a new gmail.send only refresh token, which needs Connor to do a Google consent and adds a credential to manage. Trade off: reusing means the portal route holds a token that can also read and draft mail, which the portal Worker already holds today, so the exposure does not grow. If the signing service uses the same token (likely), revoking it would also stop signing emails.

### New secret names
- PORTAL_AUTH_EMAIL_HOOK_SECRET on grayyachts-com: the hook signing secret Supabase generates (format v1,whsec_...). New, but not a Google credential.
- PORTAL_AUTH_EMAIL_HOOK_ENABLED = "on" on grayyachts-com: a plain switch, not a secret.
- No new Google secret if the existing credential is reused.

### Steps only Connor can do
1. Say yes to deploying the hook route (after review).
2. Say yes to creating the hook in Supabase and storing its secret on the Worker.
3. Say yes to turning the hook on in Supabase and to the send limit.
4. Only if he wants a separate send only Google credential: do the Google consent himself.

## 3. Hook security (built in PR #156)
- Standard Webhooks: checks webhook-id, webhook-timestamp and webhook-signature (HMAC SHA256 over id.timestamp.body), constant time compare, supports several signatures and several secrets for rotation (Standard Webhooks spec).
- Timestamp tolerance 5 minutes either way, which limits replay.
- Duplicate key is a SHA256 of the token hash plus the email type, not webhook-id. Supabase retries a dropped connection up to 3 times inside its 5 seconds, each time with a new webhook-id (hookshttp.go), so webhook-id would miss those retries.
- The claim lives in the existing RATE_LIMITER Durable Object, one object per key, through new /portal-email/* paths (src/lib/portal/auth-email-guard.ts). It expires 15 minutes after it is taken (true expiry, not the fixed 10 minute windows of /reserve). Existing /reserve and booking /claim behaviour is unchanged.
- A claim is pending while the first attempt runs, then sent, or failed after a definite failure. A later attempt may claim again over a failed claim. A send timeout keeps it marked sent, because the email may have gone out.
- Duplicate while the first attempt is still pending: the duplicate keeps checking every 150 ms until 3.9 s from its own start. The first attempt's Google work ends by 3.2 s from its start and its result is recorded by 3.7 s, so by 3.9 s the result is recorded unless the first attempt died. The duplicate then answers with that result: sent or send timeout gives 200, definite failure gives 500. The guard client accepts every status the Durable Object returns, including failed. If the claim is gone, it starts a new attempt. Remaining case: if the first attempt never recorded anything (crash or the Worker was stopped), the claim is still pending at 3.9 s and the duplicate answers 200. If that attempt never sent, no email goes out and the person can ask again.
- Waiting duplicate whose status read, or whose new claim after the old one expired, times out or is unavailable: another attempt was already seen for this email, so the duplicate answers 200, never sends, and logs "duplicate: outcome unknown, status unreadable" or "claim unreadable" (no address, no token). If the first attempt sent, the delivered link stays valid. Accepted trade-off: if the first attempt failed, no email went out, Supabase keeps the token, and the person can ask for a new link; there is no dead link. Known sent stays 200 and known failed stays 500. A guard that is unavailable on the very first claim still answers 503 and sends nothing, because no attempt has sent anything.
- Guard unavailable: refuse with 503 and send nothing. Missing RATE_LIMITER binding: 503 not_configured.
- Send caps, in the same Durable Object, counted after the signature, type, recipient and duplicate checks and before Gmail: 30 per hour and 100 per day overall, 5 per hour per recipient (keyed by a hash of the lowercase address), rolling windows. Each class of email, welcome or reset, may use at most 20 per hour and 70 per day of those, so neither class can use up the other's share and each always keeps at least 10 per hour and 30 per day (changed after the security follow-up, see section 9). Over a cap: 503, nothing sent, claim marked failed. Caps unreadable: 503, nothing sent. A definite send failure gives its cap slot back; sent or unknown keeps it. The per recipient cap of 5 allows a first password email and up to four resets in an hour.
- Public reset form: /api/portal/auth/password-reset allows 5 requests per IP per 15 minutes (existing RATE_LIMITER pattern, fixed windows), checked after the email format check and before Supabase is called. The IP is only Cloudflare's cf-connecting-ip, never x-forwarded-for, which a caller can set. A limited request gets the same 200 generic answer as any other, so it reveals nothing. If cf-connecting-ip is missing, or the limiter is unavailable, no reset email is sent and the same generic 200 answer is returned, with a log line that carries no address. The shared rate limiter itself is unchanged.
- Remaining lockout risk: one IP can cause at most 5 resets per 15 minutes, 20 per hour. Resets can use at most 20 per hour and 70 per day, and welcome emails have the same cap of their own, so each class keeps at least 10 per hour and 30 per day. Accepted risk, updated: a limiter outage now pauses resets instead of removing the cap, so during an outage clients cannot request a reset email until the limiter works again. Distributed floods from many IPs and many client addresses can still fill the reset share, but not the welcome share. Since the follow-up, IPv6 callers of the reset form are counted per /64 network, so rotating addresses inside one /64 does not get a fresh allowance.
- Body size: Content-Length is checked first; the body is then read with a 64 KB cap that stops as soon as it is passed. The body read is limited to 1 s and to the work cutoff; a slow body gets 408.
- First name: one word of letters, apostrophes and hyphens only. Anything else, including spaces, periods or a web address, becomes "Hi there,".
- Wording: a recovery email for a user with no last_sign_in_at gets the approved welcome wording, because Command Center creates clients with admin createUser and email_confirm true, so their first password email arrives as a recovery. After a sign in, recovery gets the reset wording. An optional app_metadata marker portal_first_password_pending, if ever set, decides instead. Not built in Command Center.
- Only invite and recovery are sent. magiclink, signup, email (magic link code), email_change, reauthentication and notifications get 422 and nothing is sent. An error reply makes Supabase roll back the new token (supabase/auth internal/api/mail.go:503 restores the old recovery token on send error), so no usable code is left behind. Source read at supabase/auth 513f514.
- Recipient only from the signed payload user.email, checked as one plain address.
- Link built only as https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash=...&type=recovery or type=invite. redirect_to and site_url from the payload are ignored. Token hash must be 16 to 256 letters, digits, _ or -.
- Logs: fixed event, type and status only. Tests check no token, hash, address, link or secret appears.
- No open relay: no caller supplied subject, body, sender or link; only signed Supabase calls pass.
- Off by default: without PORTAL_AUTH_EMAIL_HOOK_ENABLED=on, the hook secret, or the three Gmail secrets, it answers 503 not_configured and sends nothing.

## 4. Send failures
- Person: the portal reset route answers the same for every address and asks Supabase afterwards (password-reset/route.ts:22-91), so a failed send does not change what the person sees. They simply get no email and can ask again after 60 seconds (smtp_max_frequency).
- Supabase: 5 second budget; retries only on 429 or 503 with retry-after. It also retries a dropped connection. The hook never sends 429 or 503 with retry-after.
- Timing from the start of the handler: body read, Durable Object calls and both Google calls end by 3.2 s; recording the result (finish or release, and a cap refund) ends by 3.7 s; a waiting duplicate stops waiting at 3.9 s, and every guard call of a waiting duplicate, including its last status read and a new claim, ends by 3.95 s. Each Durable Object call gets the time left before its cutoff, at most 800 ms. No send starts unless 1.5 seconds remain before 3.2 s. Every answer leaves before 4 s, under Supabase's 5 s.
- Definite failure records the claim as failed, so a waiting duplicate answers 500.
- Definite failure (token refresh failed or timed out, Gmail answered with an error, too little time left): 500, claim released, nothing sent, Supabase rolls the token back.
- Timeout or dropped connection on the Gmail send call itself: 200, log "send outcome unknown", claim kept. The email may have gone out, so the token must stay valid.
- Timeout after Gmail accepted: possible rare duplicate if Gmail is slow but succeeds after we gave up. Not retried by us.
- Finding out without emailing connor@grayyachts.com (hard rule): the route writes "[portal-auth-email] send failed" lines to Worker logs (Cloudflare Workers Logs), and Supabase Auth logs show the hook error. A Command Center health check can read those later. No alert email.
- Google failure cases: revoked refresh token (for example after a Google password change, per Google OAuth docs), daily limit reached, network.

## 5. Send limit
The route enforces its own caps (30/hour, 100/day, 5/hour per recipient), see section 3.
Suggest rate_limit_email_sent = 30 per hour (Supabase sets 30 per hour by default when custom SMTP is enabled in the dashboard). Why: there is one auth user today and a handful of clients expected; 30 covers a burst of invites and resets, while 2 per hour would block normal use. Google Workspace allows 2,000 messages per rolling 24 hours per user (Google Workspace Help, Gmail sending limits), shared with signing emails and Connor's own mail. 30 an hour caps portal mail at 720 a day in a worst case abuse run, which is a lot; abuse is limited because signups are disabled and resets only send for existing users. Keep smtp_max_frequency at 60 seconds per user.

## 6. Rollback and order
| Setting | Current value | Rollback |
| --- | --- | --- |
| hook_send_email_enabled | false | set false |
| hook_send_email_uri | none | clear |
| hook_send_email_secrets | none | clear |
| smtp_host / custom SMTP | none | leave none |
| rate_limit_email_sent | 2 | set 2 |
| site_url | http://localhost:3000 | set http://localhost:3000 |
| password_min_length | 6 | set 6 |
| mailer_otp_exp | 3600 | set 3600 |
| mailer_otp_length | 8 | set 8 |
| mailer_autoconfirm | false (read live) | leave false |
| smtp_max_frequency | 60 | set 60 |
| Worker observability redact_query_string | not set in wrangler.jsonc; live script settings show observability null | remove the block |
| external_email_magic_link_disabled | false | set false |
| recovery and invite templates | default subjects "Reset Your Password", "You have been invited" | restore saved template text (save current content before any change) |
| Worker PORTAL_AUTH_EMAIL_HOOK_ENABLED | not set | delete or set off; route then refuses |
| Worker PORTAL_AUTH_EMAIL_HOOK_SECRET | not set | delete |

Safe to do first (no effect on users): merge and deploy the route while it stays off; review.
Order later, each with Connor's yes: 1 deploy route off, 2 set hook secret and switch on the Worker, 3 test with a signed test call that sends only to connorgray41@gmail.com if he approves a test email, 4 turn on the hook in Supabase, 5 raise send limit, 6 templates, site_url, password length, link lifetime and magic link setting.
Order for the checks before turning the hook on (go live list):
1. mailer_autoconfirm was read live and is false. Keep it false; if true, Supabase skips its hourly email limit.
6. UNVERIFIED until go live: confirm the live project really sends Standard Webhooks signatures. A public supabase/auth issue reports missing signatures; without a valid signature the hook answers 401 and nothing is sent.
7. UNVERIFIED until go live: check what a real payload's last_sign_in_at looks like (missing, null or a date) for a new client, because it picks the welcome or reset wording.
2. Set external_email_magic_link_disabled to true. Refused magic link requests still use the hourly limit, so turn it off in Supabase itself.
3. Set mailer_otp_length 8 to 10. The portal and both emails use links with token_hash only; no portal page asks for a typed code and the emails show no code.
4. Option: smtp_max_frequency 60 to 300. Downside: a person must wait 5 minutes before asking again. If they ask too soon, Supabase refuses the second email, but the portal reset route shows the same "check your email" message either way, so they wait without knowing why. Keep 60 unless abuse shows up.
5. Keep live link tokens out of logs. /auth/callback carries token_hash in its URL. wrangler.jsonc has no observability block, and the live Worker script settings show observability null and logpush false, so Workers Logs appear off. If logs are turned on, add "observability": { "enabled": true, "redact_query_string": true } to wrangler.jsonc; that is a config change in this repo, but it is not added here because it would also turn logging on. Confirm afterwards with a made up token.

Rollback of sending: turn the hook off in Supabase; emails then go back to Supabase's default sender, which only delivers to team addresses, so portal emails to clients would stop. That is the safe failure.

## 7. Other users of this Supabase project's Auth
- GrayYachts.com portal: login with password, reset route, PR #155 link confirm. Uses this project (wrangler.jsonc NEXT_PUBLIC_SUPABASE_URL).
- claude-os (/workspace/se192-portal-remove-access/repo): Command Center client portal provisioning uses the Auth admin API on eorkwxzhtidstznpzlyg: createUser with email_confirm true and no password, getUserById, updateUserById, deleteUser (src/lib/client-portal/provisioning.ts:554, access-control.ts). It never calls inviteUserByEmail, generateLink or resetPasswordForEmail (provisioning.ts:5-8). Its own login pages use the other project pmjqnwvcwnoaothfaxub (src/lib/supabase/config.ts:13) and D1 login.
- graysign: no Supabase Auth use found.
- GrayYachts-n8n (main 6c1d0c8, includes vps/ code): uses rest/v1 and storage/v1 only; no auth/v1 use found. The live VPS file system itself was not read.
- site_url change: affects only links Supabase builds itself. The hook builds its own grayyachts.com links, so no effect. Admin createUser sends no email.
- Minimum length 10: applies when a password is set or changed. Supabase docs say existing users can still sign in with a shorter password. The one existing user is the admin. createUser without a password is unaffected.
- 24 hour links: only affect email link and code lifetime. No other app sends or verifies these links.

## 8. Magic links, emailed codes and 24 hours
- Confirmed: with the email provider on, magic links are on unless disabled (supabase/auth magic_link.go:46-52 checks External.Email.Enabled and MagicLinkEnabled). Anyone who knows an existing user's address can call the public /auth/v1/otp or /auth/v1/magiclink with the public anon key and Supabase emails that user. Signups being disabled stops only new users. On this project magic link is not disabled, and the magic link template is the default one with a link.
- Magic link and recovery share the same stored recovery token (magic_link.go:485-495), and PR #155 accepts a session with amr otp under 30 minutes old for setting a password (password-setup.ts:220-223). So a magic link opened from the mailbox gives a session that can set the portal password. That is not a new hole by itself, because whoever reads the mailbox can also use a reset link, but it is an extra path.
- Code length here is 8 digits (mailer_otp_length 8), not 6. Verify is limited to 30 requests per 5 minutes per IP (rate_limit_verify 30). No per code attempt lockout was found in verify.go.
- Guessing at 24 hours: about 8,640 tries per IP per day against 100,000,000 codes, about 0.009 percent per IP. At 1 hour it is about 360 tries, about 0.0004 percent. Distributed over many IPs the chance grows in proportion. A recovery code is only live after a reset or magic link was requested, and each new request replaces it.
- Forwarded or leaked link: valid for the full lifetime, so 24 hours instead of 1 hour gives a longer window. Links are one time.
- Hook refusing unused types stops the magic link email and rolls the token back when it answers with an error, which the draft does. It does not stop a magic link requested before the hook is on.
- Is 24 hours safe as is? Mostly, with 8 digit codes, but magic links being on adds an unused sign in path.
- Corrected after security review: 1 hour barely reduces guessing. The real cost of 24 hours is that a forwarded or leaked link works longer. The lifetime setting covers reset links too.
- Smallest mitigation: set mailer_otp_length from 8 to 10, and set external_email_magic_link_disabled to true (needs Connor's yes), together with the hook refusing magiclink.
- Recommendation: 24 hours is acceptable with 10 digit codes and magic link sign in turned off.

## Unproven
- Whether the live portal and signing Worker Gmail secrets hold the same value.
- Real Supabase hook timing against Gmail within 5 seconds.
- Supabase plan.
- Duplicate guard behaviour in production Durable Object.
- First password emails: Command Center creates clients with admin createUser and email_confirm true, so the first email is triggered by the reset request and arrives as recovery.
- Email HTML uses the GrayYachts Sign invitation look. Rendered at 390 and 1280 px.
- Whether the live project sends Standard Webhooks signatures, and the real shape of last_sign_in_at.

## Gmail credential
Reusing GMAIL_REFRESH_TOKEN_GRAYYACHTS is acceptable for launch (security review). Later option: a send only token under a separate Google OAuth client, with Connor's consent. Do not revoke the current token. The site code makes no Gmail read call: the only Gmail API calls are messages/send (src/lib/gmail-send.ts:18 and the hook). scripts/ops/gmail_alert.py calls users/me/profile, an ops script, not the site.

## 9. Security follow-up on PR #156 (after 96576e6e)

### Limits as built
- Send caps are counted by what the email is, not by the Supabase email type. welcome: a Supabase invite, or a recovery whose wording is the welcome one because the client has never signed in (the existing recoveryWording() result, worked out before the caps are counted). reset: every other recovery.
- Overall: 30 per hour and 100 per day. Per recipient: 5 per hour, across both classes.
- Per class: welcome at most 20 per hour and 70 per day; reset at most 20 per hour and 70 per day. Neither class can use up the other's share, so each always keeps at least 10 per hour and 30 per day.
- Why: before this change only Supabase recovery emails were capped at 20 per hour and 70 per day. A new client's first password email arrives as a recovery, so reset requests for known client addresses could fill that share and block welcome emails.
- Old stored stamps still load: a stamp saved as invite counts as welcome, one saved as recovery counts as reset. New stamps are saved as welcome or reset.
- A definite send failure gives back the slot it took, which belongs to its own class.
- Log lines may name the class (welcome or reset) and the Supabase type, never an address or token.
- Public reset form, per IP limit of 5 per 15 minutes: IPv6 addresses are grouped by /64 network, compressed forms and upper case included. IPv4-mapped IPv6 addresses count as their IPv4 address. IPv4 stays per address. A missing cf-connecting-ip still sends nothing; a value that is not a valid address is used as the key, as before. Only this route's key changed; the shared rate limiter is unchanged.
- Alert marker: the two "outcome unknown" duplicate paths (status unreadable, claim unreadable after the claim expired) and "first attempt left no result" now log `[portal-auth-email][ALERT] ...`, a fixed searchable marker with no personal data. No notification or email was built; that needs Connor's yes.

### No Supabase invite is ever sent
Command Center creates client logins with the admin createUser call and never sends a Supabase invite. So in normal use every portal email, welcome or reset, arrives at the hook as a recovery, and the wording (and so the class) is decided by whether the client has signed in before. The hook still accepts a real invite and counts it as welcome, in case one is ever sent.

### Turn-on checklist (each item needs Connor's yes where it changes a setting)
1. Magic links off in Supabase (external_email_magic_link_disabled true). #155 accepts a recent otp session for setting a password, which may include magic link sessions.
2. mailer_autoconfirm stays false; record the value.
3. Raise the emailed code length from 8 to 10 (mailer_otp_length).
4. Check the Worker logs with a made-up token and confirm no link token appears.
5. Confirm the live project signs hooks in the Standard Webhooks format.
6. Check what last_sign_in_at shows for a new client, since it decides welcome or reset.
7. Confirm cf-connecting-ip reaches the live reset route. Without it, no reset email goes out.
8. Tell Connor that welcome and reset each have their own 20 per hour and 70 per day share, and that no Supabase invite is ever sent.
9. Get a full security review of #155 before it merges or goes live.
