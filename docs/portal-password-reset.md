# Client Portal self-serve password reset (Phase 1 backend)

Status: backend only. The "Forgot password?" link and the set-new-password page
are UI and wait for Connor's approval of the Phase 1 visual mocks.

## Flow
1. `POST /api/portal/auth/password-reset` with `{ "email": "..." }` asks Supabase Auth
   to send a recovery email. The response is always the same generic message, so
   the endpoint cannot reveal which emails have portal logins.
2. The email link must carry the token hash as a query parameter:

   `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery`

   `redirectTo` is `<origin>/auth/callback?next=%2Freset-password`, so the final link is
   `/auth/callback?next=%2Freset-password&token_hash=...&type=recovery`.
   The checked-in template is `supabase/templates/recovery.html`.
3. `GET /auth/callback` verifies the token hash (`verifyOtp`, type `recovery`), which
   creates the recovery session in cookies, then redirects to `/reset-password`.
   A PKCE `?code=` link still works as before.
4. `POST /api/portal/auth/password-update` with `{ "password", "confirm" }` sets the new
   password for that session.

## Required configuration (not changed by this PR)
Supabase's default recovery template sends the user through
`/auth/v1/verify` and back with the tokens in the URL fragment
(`#access_token=...`). Fragments never reach the server, so with the default
template the callback cannot create the recovery session. Before self-serve
reset is turned on for clients, the Supabase Auth "Reset password" email
template for the Gray Yachts project must be changed to the token-hash link
above, and `/reset-password` (and `/auth/callback`) must be in the Auth redirect
allow list. That is a production configuration change and needs Connor's
explicit approval. The reset request uses the implicit flow on purpose so the
email works when it is opened on a different device than the one that asked.
