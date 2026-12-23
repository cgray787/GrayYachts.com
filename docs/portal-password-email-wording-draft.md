# Gray Yachts client portal: invite and reset email wording (draft for Connor's review)

Draft only. Nothing was changed in Supabase and no email was sent. Both emails would be sent by Supabase Auth from the portal's sending address once portal email is set up (not decided yet).

Notes for review
- Written as Gray Yachts only, with no Jeff Brown Yachts branding.
- No dashes in the subject or body. The only exception is the web address itself (grayyachts.com).
- Supabase fills in the client's first name from the account if it is stored. If no name is stored, the greeting falls back to "Hi there,". Supabase templates can do this with a conditional; to be confirmed when the template is installed.
- Both links point at the token hash link on grayyachts.com, not at Supabase's default link. Opening the link does not use it up; the client presses Continue first, so email security scanners cannot use the link before the client.
- Link lifetime is whatever Supabase "Email OTP expiration" is set to (default 1 hour). The copy says "expires after a short time" unless Connor wants a specific time stated.

---

## 1. First password invite ("Set up your portal password")

Suggested Supabase template: Invite user (or Reset password, if first passwords are sent as reset links; see open point below).

Subject: Set up your Gray Yachts client portal password

Hi {{first name}},

Welcome to your Gray Yachts client portal. Your documents, contracts and boat details will be kept there for you.

Press the button below to choose your password and open your portal.

[ Set Up My Password ]

This link works once and expires after a short time. If it has expired, go to grayyachts.com/forgot-password and we will send you a new one.

If you were not expecting this email, you can ignore it.

Connor Gray
Gray Yachts

Link target:
https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash={{ .TokenHash }}&type=invite
(use type=recovery if first passwords are sent as reset links)

---

## 2. Forgot password ("Reset your portal password")

Supabase template: Reset password. The checked in copy is supabase/templates/recovery.html.

Subject: Reset your Gray Yachts client portal password

Hi {{first name}},

We received a request to reset the password for your Gray Yachts client portal.

Press the button below to choose a new password.

[ Choose a New Password ]

This link works once and expires after a short time. If you did not ask for this, you can ignore this email and your password will stay the same.

Connor Gray
Gray Yachts

Link target:
https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash={{ .TokenHash }}&type=recovery

---

## Open point
Portal accounts are created already confirmed and with no password. A Supabase invite is normally for a new, unconfirmed user, so the first password email will most likely be a reset (recovery) link sent by a staff action, with the invite wording above. The code accepts both invite and recovery links.

---

## Settings to approve before deploy (none changed)
Each needs Connor's yes.
1. Supabase custom SMTP or send hook, then raise the email rate limit.
2. Recovery email wording (and link to the token hash link on grayyachts.com).
3. Invite template, if first passwords are sent as invite links.
4. site_url to https://grayyachts.com.
5. Minimum password length 10.
6. Link lifetime 24 hours: Supabase "Email OTP expiration" (Authentication > Sign In / Providers > Email), in seconds. Default 3600 (1 hour); set 86400 for 24 hours. Supabase advises not to exceed 86400 seconds, and values above that can only be set through the Management API. The same setting applies to password recovery and invitation links, as well as magic, confirmation and email change links.

Wording check: both approved emails say "This link works once and expires after a short time." That does not name a lifetime, so it does not conflict with 24 hours. No wording change is needed. If Connor wants the time stated, the suggested replacement is "This link works once and expires after 24 hours."
