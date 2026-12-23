# Client Portal first password and reset password (server side)

Status: server code plus the approved screens (Continue page, set password,
weak password, link expired, signed in to another account, reset link sent).
Connor approved the screens and both email wordings on Dec 23, 2026. Merge and
deploy still need Connor's yes, and the production settings listed below must be
in place before deploy.

Needs Connor's yes before merge and before deploy.

## Flow
1. The email link is
   `https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash={{ .TokenHash }}&type=recovery`
   (or `type=invite` for an invite link).
2. `GET /auth/callback` does not verify the token. It stores it in the
   HttpOnly, SameSite=Lax cookie `gy_portal_pw_link` (15 minutes) and redirects
   to `/auth/confirm?type=...` with no token in the URL. `HEAD` behaves the
   same. Email scanners that open or prefetch links cannot use the token.
3. The Continue button on `/auth/confirm` (screen pending) posts to
   `POST /api/portal/auth/confirm-link`. That route requires a same-site Origin
   or Referer, reads the parked token, verifies it with Supabase, clears the
   cookie and redirects to `/reset-password`. Expired, used, missing or
   tampered links all redirect to `/reset-password?link=invalid`.
4. `POST /api/portal/auth/password-update` sets the password only when:
   - the POST is same site,
   - a session exists,
   - the verified JWT `amr` claim shows a `recovery` or `invite` sign in
     within the last 30 minutes, for the same user.
   A normal password session (for example another account signed in on the same
   browser) gets 403 `link_session_required`. Weak passwords are rejected with
   `password_too_weak`. After success, other sessions of that account are
   ended.
5. After saving, the client goes to `/portal/dashboard`.

Forgot password: `POST /api/portal/auth/password-reset` still answers 200 with
the same message for every well formed email, including when Supabase reports
an unknown user or rate limiting. Its emailed link uses only grayyachts.com
(or www), or localhost outside production.

## Redirect safety
`safeNextPath` now also rejects backslashes anywhere, encoded slashes or
backslashes, and whitespace. The password flow only lands on
`/reset-password`, `/portal/dashboard`, `/login` or `/forgot-password`.
Redirect origins are limited to https://grayyachts.com and
https://www.grayyachts.com.

## Screens
- `/auth/confirm`: "Welcome to Your Portal" with a Continue form that POSTs to
  `/api/portal/auth/confirm-link`. With no valid parked link it redirects to
  `/reset-password?link=invalid`.
- `/reset-password`: chooses the screen on the server. `?link=invalid` or no
  session shows "Link Expired" with an email form for a new link. A signed in
  session that did not come from a recent recovery or invite link shows
  "Signed In to Another Account". A recent link session shows "Set Your
  Password" with the three rule checklist.
- `/forgot-password`: after a request it shows "Check Your Email" with the same
  text for every address.

## Link tokens and analytics
The site loads Google Ads and Google Analytics through `/gymeasure/`. The root
layout leaves that tag out on `/auth/callback`, `/auth/confirm`,
`/reset-password` and `/forgot-password` (middleware passes the path in the
`x-gy-pathname` request header). Those pages also send `Referrer-Policy:
no-referrer`, and an inline script moves any `token_hash` or `code` in the
address to `/auth/callback` before other scripts run and drops tokens in the
`#fragment`.

Because of `no-referrer`, browsers send `Origin: null` on the Continue form
POST. `isSameSitePost` accepts `Origin: null` only when the browser's
`Sec-Fetch-Site` header is `same-origin`.

## Link lifetime
Plan: 24 hours. Supabase setting "Email OTP expiration" (Authentication >
Sign In / Providers > Email), in seconds, default 3600. Supabase advises not
to go above 86400 seconds (one day), and longer values can only be set through
the Management API. The same setting controls password recovery and invitation
links. The link parked by `/auth/callback` is kept for 15 minutes, so Continue
must be pressed within 15 minutes of opening the email link; reopening the
email link parks it again while the link itself is still valid. Not changed.

## Unverified
The `amr` values `recovery` and `invite` come from Supabase's JWT claims
documentation. No real recovery session was created in this work (no logins,
no emails). Confirm with a test login before deploy.

## Production changes needed before deploy (each needs Connor's yes, none made)
- Supabase custom SMTP or send hook, then raise the email rate limit.
- Recovery email wording and link to the token hash link on grayyachts.com.
- Invite template, if invite links are used.
- site_url to https://grayyachts.com.
- Minimum password length 10.
- Email OTP expiration 86400 seconds (24 hours).
