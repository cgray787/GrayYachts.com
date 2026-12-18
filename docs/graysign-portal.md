# GraySign in the client portal

GraySign is Gray Yachts' in-house e-signature service. This adds a small "Contracts" area to the
client portal. It is **off by default** and stays off until two settings exist.

## What was added

| File | What it does |
|---|---|
| `src/lib/graysign/server.ts` | Server-only GraySign client, the ownership checks, the redirect and download logic. |
| `src/lib/graysign/mock.ts` | In-memory GraySign for tests. |
| `src/lib/graysign/server.test.ts` | Tests: off switch, user scoping, redirect, download 404s. |
| `src/app/(portal)/portal/contracts/page.tsx` | "Contracts": "Waiting for your signature" and "Completed". |
| `.../contracts/[id]/sign/route.ts` | `POST`. Mints a signing link for the signed-in client and redirects to GraySign's signing page. |
| `.../contracts/[id]/signed-pdf/route.ts` | `GET`. Streams the signed PDF (`?doc=` picks one of the envelope's own documents). |
| `.../contracts/[id]/certificate/route.ts` | `GET`. Streams the certificate of completion. |
| `src/components/portal/sidebar.tsx`, `src/app/(portal)/layout.tsx` | "Contracts" nav entry, only when on. |
| `src/app/(portal)/portal/dashboard/page.tsx` | Slim "You have N documents to sign" card, only when N > 0. |

The portal has no signing screens of its own. "Review & Sign" opens GraySign's signing page in a new
tab, so there is one signing experience.

## Switches

| Setting | Meaning |
|---|---|
| `GRAYSIGN_API_URL` | Base URL of the GraySign API (no path). |
| `GRAYSIGN_API_TOKEN` | Service token the portal sends as `Authorization: Bearer`. A secret. |

Both set = on. Either one missing = off: no nav entry, no dashboard card, `/portal/contracts` and its
routes answer 404, and no request is made to GraySign.

## Rules the code keeps

- The client is identified only by `supabase.auth.getUser()` on the server. An id or email in a URL
  or request body is never used to choose whose envelopes are read.
- An envelope id from the URL is looked up in the signed-in client's own list first. Not in the
  list = 404, the same answer as an id that does not exist.
- The signing token travels only in the URL fragment of the redirect. A link from GraySign that has a
  query string, or is not `https`, is refused. Nothing is logged.
- If GraySign is unreachable the Contracts page says so in one sentence and the dashboard card is
  simply not shown.

## What GraySign must provide

The current GraySign API has staff routes and emailed-link signer routes only. The portal needs four
service routes and one new recipient field. The portal code is written against this shape.

1. **`recipients.profile_id`** (nullable uuid): the portal auth user id of a recipient, set by staff
   when adding the recipient (`AddRecipientRequest.profileId`). Matching is by this id, never by email.
2. **Service sign-in**: `Authorization: Bearer <token>` accepted on `/api/v1/portal/*` only, compared
   in constant time. It grants nothing on the staff routes.
3. Routes. Every one filters by `profileId`; an envelope that has no recipient with that
   `profile_id` answers 404 `NOT_FOUND`.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/v1/portal/envelopes?profileId=<uuid>` | | `{ "envelopes": [PortalEnvelope] }`, newest first; drafts and envelopes not yet sent are left out |
| `POST /api/v1/portal/envelopes/{envelopeId}/signing-link` | `{ "profileId": "<uuid>" }` | `{ "url": "<publicBaseUrl>/s#<token>" }` |
| `GET /api/v1/portal/envelopes/{envelopeId}/documents/{documentId}/executed?profileId=<uuid>` | | `application/pdf`; 409 until completed |
| `GET /api/v1/portal/envelopes/{envelopeId}/certificate?profileId=<uuid>` | | `application/pdf`; 409 until completed |

```ts
interface PortalEnvelope {
  id: string;
  title: string;
  status: string;            // the existing envelope status enum
  senderName?: string;
  sentAt?: string;           // ISO date-time
  completedAt?: string;      // ISO date-time
  recipientStatus: string;   // this recipient's own status: pending | invited | viewed | signed | declined
  certificateAvailable: boolean;
  documents: { id: string; name: string }[];
}
```

Assumptions to confirm on the GraySign side:

- A recipient is matched to a portal user by `profile_id` only.
- `signing-link` works like `reissue`: it issues a fresh link for that recipient and returns it
  instead of emailing it. Whether the emailed link stays valid, and whether the email passcode step
  still applies to a client who is already signed in to the portal, is GraySign's decision.
- The link is only issued while that recipient can sign (their turn, envelope open).
- GraySign decides whether the client's certificate copy masks other parties' emails and IP addresses.
- "Waiting for your signature" = envelope status `sent`, `delivered`, `viewed` or `partially_signed`
  and recipient status `invited` or `viewed`. "Completed" = envelope status `completed`.

## Turning it on

1. Build and deploy the GraySign additions above.
2. Give each client recipient their portal `profile_id` when preparing an envelope.
3. Add `GRAYSIGN_API_URL` and the secret `GRAYSIGN_API_TOKEN` to the site's Worker settings.
4. Deploy this branch the normal way (`npm run deploy` from the up-to-date production branch).
5. Sign in as a test client: check the nav entry, the two lists, signing and both downloads; then
   sign in as a second test client and confirm the first client's links return 404.

## Rollback

- Fast: remove either setting. The integration is off on the next request.
- Full: everything lives on the single branch `feat/graysign`. Revert its merge commit and redeploy.
  No database tables, migrations or stored data are involved.
