import { describe, expect, it, vi } from "vitest";
import {
  handleSendEmailHook,
  hookConfigFromEnv,
  portalLink,
} from "./auth-email-hook";
import { buildPortalAuthEmail } from "./auth-email-templates";

// Test-only values, not real secrets.
const SECRET_BYTES = new Uint8Array(32).map((_, i) => (i * 7 + 3) % 256);
const SECRET = "v1,whsec_" + btoa(String.fromCharCode(...SECRET_BYTES));
const ENV = {
  PORTAL_AUTH_EMAIL_HOOK_ENABLED: "on",
  PORTAL_AUTH_EMAIL_HOOK_SECRET: SECRET,
  GMAIL_OAUTH_CLIENT_ID: "test-client-id",
  GMAIL_OAUTH_CLIENT_SECRET: "test-gmail-client-secret",
  GMAIL_REFRESH_TOKEN_GRAYYACHTS: "test-refresh-token-value",
};
const TOKEN_HASH = "7d5b7b1964cf5d388340a7f04f1dbb5eeb6c7b52ef8270e1737a58d0";
const NOW = 1_800_000_000_000;

function payload(action = "recovery", extra: Record<string, unknown> = {}) {
  return {
    user: {
      id: "u1",
      email: "client@example.com",
      user_metadata: { full_name: "Jordan Reyes" },
      ...((extra.user as object) ?? {}),
    },
    email_data: {
      token: "30580512",
      token_hash: TOKEN_HASH,
      redirect_to: "https://evil.example/",
      email_action_type: action,
      site_url: "http://localhost:3000",
      ...((extra.email_data as object) ?? {}),
    },
  };
}

async function sign(id: string, ts: number, body: string, key = SECRET_BYTES) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return "v1," + btoa(String.fromCharCode(...mac));
}

async function signedRequest(body: unknown, opts: { id?: string; ts?: number; sig?: string; method?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const id = opts.id ?? "msg_" + Math.random().toString(36).slice(2);
  const ts = opts.ts ?? Math.floor(NOW / 1000);
  const sig = opts.sig ?? (await sign(id, ts, raw));
  return new Request("https://grayyachts.com/api/portal/auth/send-email-hook", {
    method: opts.method ?? "POST",
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig, "content-type": "application/json" },
    body: opts.method === "GET" ? undefined : raw,
  });
}

function googleOk() {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test-access", expires_in: 3600 });
    if (u.includes("gmail.googleapis.com")) return Response.json({ id: "m1" });
    return new Response("unexpected", { status: 599 });
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}

function decodeMime(fetchMock: { mock: { calls: unknown[][] } }): string {
  const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("gmail.googleapis.com"));
  if (!call) return "";
  const raw = JSON.parse((call[1] as RequestInit).body as string).raw as string;
  const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
  const mime = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  // decode base64 parts
  return mime.replace(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g, (_m, b: string) =>
    "\r\n" + new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s+/g, "")), (c) => c.charCodeAt(0))) + "\r\n--");
}

function captureLogs() {
  const lines: string[] = [];
  const spies = [
    vi.spyOn(console, "log").mockImplementation((...a) => lines.push(a.map(String).join(" "))),
    vi.spyOn(console, "error").mockImplementation((...a) => lines.push(a.map(String).join(" "))),
    vi.spyOn(console, "warn").mockImplementation((...a) => lines.push(a.map(String).join(" "))),
  ];
  return { lines, restore: () => spies.forEach((s) => s.mockRestore()) };
}

const deps = (fetchImpl: typeof fetch, env: Record<string, unknown> = ENV, extra = {}) => ({
  env,
  fetchImpl,
  nowMs: () => NOW,
  ...extra,
});

describe("portal auth email hook: configuration", () => {
  it("is off by default and with any setting missing", () => {
    expect(hookConfigFromEnv({}).ok).toBe(false);
    expect(hookConfigFromEnv({ ...ENV, PORTAL_AUTH_EMAIL_HOOK_ENABLED: "" }).ok).toBe(false);
    expect(hookConfigFromEnv({ ...ENV, PORTAL_AUTH_EMAIL_HOOK_SECRET: "" }).ok).toBe(false);
    expect(hookConfigFromEnv({ ...ENV, GMAIL_REFRESH_TOKEN_GRAYYACHTS: "" }).ok).toBe(false);
    expect(hookConfigFromEnv({ ...ENV, PORTAL_AUTH_EMAIL_HOOK_SECRET: "not base64!" }).ok).toBe(false);
    expect(hookConfigFromEnv(ENV).ok).toBe(true);
  });

  it("refuses clearly and sends nothing when off or missing settings", async () => {
    for (const env of [{}, { ...ENV, PORTAL_AUTH_EMAIL_HOOK_ENABLED: "off" }, { ...ENV, PORTAL_AUTH_EMAIL_HOOK_SECRET: "" }, { ...ENV, GMAIL_OAUTH_CLIENT_ID: "" }]) {
      const f = googleOk();
      const res = await handleSendEmailHook(await signedRequest(payload()), deps(f, env));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: { http_code: 503, code: "not_configured" } });
      expect(f.mock.calls.length).toBe(0);
    }
  });
});

describe("portal auth email hook: signature", () => {
  it("rejects a bad signature", async () => {
    const f = googleOk();
    const other = new Uint8Array(32).fill(9);
    const body = JSON.stringify(payload());
    const ts = Math.floor(NOW / 1000);
    const res = await handleSendEmailHook(
      await signedRequest(body, { id: "msg_bad", ts, sig: await sign("msg_bad", ts, body, other) }),
      deps(f),
    );
    expect(res.status).toBe(401);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects a body changed after signing", async () => {
    const f = googleOk();
    const ts = Math.floor(NOW / 1000);
    const sig = await sign("msg_t", ts, JSON.stringify(payload()));
    const tampered = JSON.stringify(payload("recovery", { user: { email: "attacker@example.com" } }));
    const res = await handleSendEmailHook(await signedRequest(tampered, { id: "msg_t", ts, sig }), deps(f));
    expect(res.status).toBe(401);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects missing signature headers", async () => {
    const f = googleOk();
    const req = new Request("https://grayyachts.com/api/portal/auth/send-email-hook", { method: "POST", body: JSON.stringify(payload()) });
    const res = await handleSendEmailHook(req, deps(f));
    expect(res.status).toBe(401);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects an old or future timestamp even with a valid signature", async () => {
    for (const delta of [-301, 301, -86400]) {
      const f = googleOk();
      const res = await handleSendEmailHook(await signedRequest(payload(), { ts: Math.floor(NOW / 1000) + delta }), deps(f));
      expect(res.status).toBe(401);
      expect(f.mock.calls.length).toBe(0);
    }
  });

  it("accepts a timestamp inside the window", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload(), { ts: Math.floor(NOW / 1000) - 200 }), deps(f));
    expect(res.status).toBe(200);
  });

  it("ignores a replay of the same webhook id", async () => {
    const f = googleOk();
    const seen = new Set<string>();
    const seenBefore = async (id: string) => (seen.has(id) ? true : (seen.add(id), false));
    const a = await handleSendEmailHook(await signedRequest(payload(), { id: "msg_replay" }), deps(f, ENV, { seenBefore }));
    const b = await handleSendEmailHook(await signedRequest(payload(), { id: "msg_replay" }), deps(f, ENV, { seenBefore }));
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(f.mock.calls.filter((c) => String(c[0]).includes("gmail.googleapis.com")).length).toBe(1);
  });
});

describe("portal auth email hook: content", () => {
  it("sends the approved reset email to the signed recipient with the grayyachts.com link", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("recovery")), deps(f));
    expect(res.status).toBe(200);
    const mime = decodeMime(f);
    expect(mime).toContain("From: Gray Yachts <connor@grayyachts.com>");
    expect(mime).toContain("To: client@example.com");
    expect(mime).toContain("Subject: Reset your Gray Yachts client portal password");
    expect(mime).toContain("Hi Jordan,");
    expect(mime).toContain(`https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash=${TOKEN_HASH}&type=recovery`);
    expect(mime).not.toContain("evil.example");
    expect(mime).not.toContain("localhost");
    expect(mime).not.toContain("30580512");
  });

  it("sends the approved first password email for invite", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f));
    expect(res.status).toBe(200);
    const mime = decodeMime(f);
    expect(mime).toContain("Subject: Set up your Gray Yachts client portal password");
    expect(mime).toContain("type=invite");
  });

  it("uses Hi there, when no usable name is stored", async () => {
    const f = googleOk();
    await handleSendEmailHook(await signedRequest(payload("recovery", { user: { user_metadata: {} } })), deps(f));
    expect(decodeMime(f)).toContain("Hi there,");
  });

  it("refuses every email type the portal does not use and sends nothing", async () => {
    for (const action of ["magiclink", "signup", "email_change", "email", "reauthentication", "password_changed_notification", ""]) {
      const f = googleOk();
      const res = await handleSendEmailHook(await signedRequest(payload(action)), deps(f));
      expect(res.status).toBe(422);
      expect(f.mock.calls.length).toBe(0);
    }
  });

  it("refuses a bad recipient or token hash", async () => {
    for (const extra of [
      { user: { email: "not-an-address" } },
      { user: { email: "a@example.com\r\nBcc: b@example.com" } },
      { email_data: { token_hash: "x&next=https://evil.example" } },
      { email_data: { token_hash: "" } },
    ]) {
      const f = googleOk();
      const res = await handleSendEmailHook(await signedRequest(payload("recovery", extra)), deps(f));
      expect(res.status).toBe(400);
      expect(f.mock.calls.length).toBe(0);
    }
  });

  it("builds links only on https://grayyachts.com", () => {
    expect(portalLink(TOKEN_HASH, "recovery")).toBe(
      `https://grayyachts.com/auth/callback?next=%2Freset-password&token_hash=${TOKEN_HASH}&type=recovery`,
    );
  });
});

describe("portal auth email hook: failures and logs", () => {
  it("answers 500 without retry hints when Google refuses", async () => {
    const f = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("oauth2") ? Response.json({ access_token: "ya29.x" }) : new Response("no", { status: 403 }),
    ) as unknown as typeof fetch;
    const res = await handleSendEmailHook(await signedRequest(payload()), deps(f));
    expect(res.status).toBe(500);
    expect(res.headers.get("retry-after")).toBeNull();
  });

  it("answers 500 when the token refresh fails", async () => {
    const f = vi.fn(async () => new Response("bad", { status: 400 })) as unknown as typeof fetch;
    const res = await handleSendEmailHook(await signedRequest(payload()), deps(f));
    expect(res.status).toBe(500);
  });

  it("answers 500 on a Google timeout", async () => {
    const f = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    const res = await handleSendEmailHook(await signedRequest(payload()), deps(f));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("send_failed");
  });

  it("never logs secrets, tokens, links or addresses", async () => {
    const cap = captureLogs();
    try {
      const ok = googleOk();
      await handleSendEmailHook(await signedRequest(payload()), deps(ok, ENV, { log: (l: string) => console.log(l) }));
      const bad = vi.fn(async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
      await handleSendEmailHook(await signedRequest(payload()), deps(bad, ENV, { log: (l: string) => console.log(l) }));
      await handleSendEmailHook(await signedRequest(payload(), { sig: "v1,AAAA" }), deps(ok, ENV, { log: (l: string) => console.log(l) }));
      await handleSendEmailHook(await signedRequest(payload("magiclink")), deps(ok, ENV, { log: (l: string) => console.log(l) }));
      await handleSendEmailHook(await signedRequest(payload()), deps(ok, {}, { log: (l: string) => console.log(l) }));
      const all = cap.lines.join("\n");
      expect(cap.lines.length).toBeGreaterThan(0);
      for (const s of [TOKEN_HASH, "30580512", "client@example.com", SECRET, "test-refresh-token-value", "test-gmail-client-secret", "ya29", "grayyachts.com/auth/callback"]) {
        expect(all).not.toContain(s);
      }
    } finally {
      cap.restore();
    }
  });
});

describe("approved wording", () => {
  const link = portalLink(TOKEN_HASH, "recovery");
  it("reset email matches the approved text exactly", () => {
    const e = buildPortalAuthEmail("recovery", "Jordan", link);
    expect(e.subject).toBe("Reset your Gray Yachts client portal password");
    expect(e.text).toBe(
      [
        "Hi Jordan,",
        "",
        "We received a request to reset the password for your Gray Yachts client portal.",
        "",
        "Press the button below to choose a new password.",
        "",
        "Choose a New Password",
        link,
        "",
        "This link works once and expires after a short time. If you did not ask for this, you can ignore this email and your password will stay the same.",
        "",
        "Connor Gray",
        "Gray Yachts",
        "",
      ].join("\n"),
    );
  });

  it("first password email matches the approved text exactly", () => {
    const e = buildPortalAuthEmail("invite", null, link);
    expect(e.subject).toBe("Set up your Gray Yachts client portal password");
    expect(e.text).toBe(
      [
        "Hi there,",
        "",
        "Welcome to your Gray Yachts client portal. Your documents, contracts and boat details will be kept there for you.",
        "",
        "Press the button below to choose your password and open your portal.",
        "",
        "Set Up My Password",
        link,
        "",
        "This link works once and expires after a short time. If it has expired, go to grayyachts.com/forgot-password and we will send you a new one.",
        "",
        "If you were not expecting this email, you can ignore it.",
        "",
        "Connor Gray",
        "Gray Yachts",
        "",
      ].join("\n"),
    );
  });

  it("has no dashes in subject or body text and no Jeff Brown Yachts branding", () => {
    for (const kind of ["invite", "recovery"] as const) {
      const e = buildPortalAuthEmail(kind, "Jordan", link);
      expect(e.subject).not.toMatch(/[-\u2013\u2014]/);
      const bodyWithoutLink = e.text.replace(link, "").replace("grayyachts.com/forgot-password", "");
      expect(bodyWithoutLink).not.toMatch(/[-\u2013\u2014]/);
      expect(e.text + e.html).not.toMatch(/jeff\s*brown|JBY/i);
      expect(e.html).toContain("#060a12");
      expect(e.html).toContain("#C9A96E");
    }
  });

  it("escapes the name in HTML", () => {
    const e = buildPortalAuthEmail("recovery", "<b>Jo</b>", link);
    expect(e.html).not.toContain("<b>Jo");
  });
});
