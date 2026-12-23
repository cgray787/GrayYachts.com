# Client Portal first password and reset password (server side)

Status: server and helper code plus tests only. Screens (the Continue page,
set password, link expired, forgot password sent) wait for Connor's approval of
the mockups. Do not deploy this branch before those screens exist: opening a
password link now redirects to /auth/confirm, which has no page yet.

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

## Unverified
The `amr` values `recovery` and `invite` come from Supabase's JWT claims
documentation. No real recovery session was created in this work (no logins,
no emails). Confirm with a test login before deploy.
