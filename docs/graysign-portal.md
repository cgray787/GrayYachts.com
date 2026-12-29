# GraySign in the client portal

GraySign is Gray Yachts' in-house e-signature service. This adds a small "Contracts" area to the
client portal. It is **off by default** and stays off until two settings exist.

## What was added

| File | What it does |
|---|---|
| `src/lib/graysign/server.ts` | Server-only GraySign client, the ownership checks, the redirect and download logic. |
| `src/lib/graysign/mock.ts` | In-memory GraySign for tests. |
| `src/lib/graysign/server.test.ts` | Tests: off switch, user scoping, redirect, download 404s, timeouts (10 s JSON, 60 s full-body PDF download, 504 on overrun), 30 MiB download cap (502). |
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

- The client is identified only by `supabase.auth.getUser()` on the server: the auth user id and the
  confirmed auth email. An id or email in a URL, a request body or the editable profiles table is
  never used to choose whose envelopes are read. An account without a confirmed email sees nothing.
- An envelope id from the URL is looked up in the signed-in client's own list first. Not in the
  list = 404, the same answer as an id that does not exist.
- The signing token travels only in the URL fragment of the redirect. A link from GraySign that has a
  query string, or is not `https`, is refused (plain `http` is accepted only for a GraySign running
  on the same machine during development). Nothing is logged.
- If GraySign is unreachable, or answers without a list, the Contracts page says so in one sentence and
  the dashboard card is simply not shown. A download that fails says it failed (502); "Not found" is
  only for a document that is not the client's or not completed.

## The GraySign API it uses

Service sign-in on every call:

    Authorization: Bearer <service token>
    X-GraySign-Acting-User-Id: <the signed-in client's auth user id>
    X-GraySign-Acting-User-Email: <the signed-in client's auth email>

GraySign matches a recipient only when its email (case-insensitive) is the client's and its
`profileId` is the client's or not set; anything else answers 404. The Command Center sets `profileId`
when the client already has an account. A document sent, or signed from the emailed invitation, before
the account existed has no `profileId` and is matched on the confirmed email alone.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/v1/portal/envelopes?profileId=<uuid>` | | `{ "envelopes": [PortalEnvelope] }`, newest first; sent envelopes only |
| `POST /api/v1/portal/envelopes/{envelopeId}/signing-link` | `{ "profileId": "<uuid>" }` | `{ "url": "<signing page>#<token>" }`; 409 when the client has signed or it is not their turn |
| `GET /api/v1/portal/envelopes/{envelopeId}/documents/{documentId}/executed?profileId=<uuid>` | | `application/pdf`; 409 until completed |
| `GET /api/v1/portal/envelopes/{envelopeId}/certificate?profileId=<uuid>` | | `application/pdf` (emails and IP addresses partly hidden); 409 until completed |

```ts
interface PortalEnvelope {
  id: string;
  title: string;
  status: string;            // GraySign's envelope status
  senderName?: string;
  sentAt?: string;           // ISO date-time
  completedAt?: string;      // ISO date-time
  recipientStatus: string;   // this client's own status: pending | invited | viewed | signed | declined
  certificateAvailable: boolean;
  documents: { id: string; name: string }[];
}
```

"Waiting for your signature" = envelope status `sent`, `delivered`, `viewed` or `partially_signed`
and recipient status `invited` or `viewed`. "Signed by you" = the same envelope statuses with recipient
status `signed`. "Completed" = envelope status `completed`. A document that is not yet the client's turn
(`pending`) is not shown.

## Turning it on

1. Deploy GraySign.
2. Send to the same email address the client signs in to the portal with. (`profileId` is set by the
   Command Center when the account already exists; it is not required.)
3. Add `GRAYSIGN_API_URL` and the secret `GRAYSIGN_API_TOKEN` to the site's Worker settings.
4. Deploy this branch the normal way (`npm run deploy` from the up-to-date production branch).
5. Sign in as a test client: check the nav entry, the two lists, signing and both downloads; then
   sign in as a second test client and confirm the first client's links return 404.

## Rollback

- Fast: remove either setting. The integration is off on the next request.
- Full: everything lives on the single branch `feat/graysign`. Revert its merge commit and redeploy.
  No database tables, migrations or stored data are involved.
