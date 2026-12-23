import { describe, expect, it, vi } from "vitest";
import {
  handleSendEmailHook,
  hookConfigFromEnv,
  portalLink,
} from "./auth-email-hook";
import { buildPortalAuthEmail } from "./auth-email-templates";
import { memoryGuard } from "./auth-email-test-guard";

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

let lastGuard: ReturnType<typeof memoryGuard> | null = null;
const guardCalls = () => (lastGuard ? lastGuard.calls.length : -1);
const deps = (fetchImpl: typeof fetch, env: Record<string, unknown> = ENV, extra: Record<string, unknown> = {}) => {
  const guard = (extra.guard as ReturnType<typeof memoryGuard> | undefined) ?? memoryGuard();
  lastGuard = extra.guard === undefined && "guard" in extra ? null : guard;
  return {
    env,
    fetchImpl,
    nowMs: () => NOW,
    guard,
    ...extra,
  };
};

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
    expect(guardCalls()).toBe(0);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects a body changed after signing", async () => {
    const f = googleOk();
    const ts = Math.floor(NOW / 1000);
    const sig = await sign("msg_t", ts, JSON.stringify(payload()));
    const tampered = JSON.stringify(payload("recovery", { user: { email: "attacker@example.com" } }));
    const res = await handleSendEmailHook(await signedRequest(tampered, { id: "msg_t", ts, sig }), deps(f));
    expect(res.status).toBe(401);
    expect(guardCalls()).toBe(0);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects missing signature headers", async () => {
    const f = googleOk();
    const req = new Request("https://grayyachts.com/api/portal/auth/send-email-hook", { method: "POST", body: JSON.stringify(payload()) });
    const res = await handleSendEmailHook(req, deps(f));
    expect(res.status).toBe(401);
    expect(guardCalls()).toBe(0);
    expect(f.mock.calls.length).toBe(0);
  });

  it("rejects an old or future timestamp even with a valid signature", async () => {
    for (const delta of [-301, 301, -86400]) {
      const f = googleOk();
      const res = await handleSendEmailHook(await signedRequest(payload(), { ts: Math.floor(NOW / 1000) + delta }), deps(f));
      expect(res.status).toBe(401);
    expect(guardCalls()).toBe(0);
      expect(f.mock.calls.length).toBe(0);
    }
  });

  it("accepts a timestamp inside the window", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload(), { ts: Math.floor(NOW / 1000) - 200 }), deps(f));
    expect(res.status).toBe(200);
  });

  it("sends the same token only once, even with a new webhook id", async () => {
    const f = googleOk();
    const guard = memoryGuard();
    const a = await handleSendEmailHook(await signedRequest(payload(), { id: "msg_replay" }), deps(f, ENV, { guard }));
    const b = await handleSendEmailHook(await signedRequest(payload(), { id: "msg_new_id" }), deps(f, ENV, { guard }));
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(f.mock.calls.filter((c) => String(c[0]).includes("gmail.googleapis.com")).length).toBe(1);
  });
});

describe("portal auth email hook: content", () => {
  it("sends the approved reset email to the signed recipient with the grayyachts.com link", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(
      await signedRequest(payload("recovery", { user: { last_sign_in_at: "2026-12-01T00:00:00Z" } })),
      deps(f),
    );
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
      expect(e.html.toLowerCase()).toContain("#c9a96e");
    }
  });

  it("escapes the name in HTML", () => {
    const e = buildPortalAuthEmail("recovery", "<b>Jo</b>", link);
    expect(e.html).not.toContain("<b>Jo");
  });
});

const SIGNED_IN = { user: { last_sign_in_at: "2026-12-01T00:00:00Z" } };
function gmailSends(f: { mock: { calls: unknown[][] } }) {
  return f.mock.calls.filter((c) => String(c[0]).includes("gmail.googleapis.com")).length;
}

describe("portal auth email hook: welcome or reset wording", () => {
  it("uses the welcome wording for a recovery when the client never signed in", async () => {
    const f = googleOk();
    await handleSendEmailHook(await signedRequest(payload("recovery")), deps(f));
    expect(decodeMime(f)).toContain("Subject: Set up your Gray Yachts client portal password");
  });
  it("uses the reset wording for a recovery after the client has signed in", async () => {
    const f = googleOk();
    await handleSendEmailHook(await signedRequest(payload("recovery", SIGNED_IN)), deps(f));
    expect(decodeMime(f)).toContain("Subject: Reset your Gray Yachts client portal password");
  });
  it("lets an app_metadata marker decide when present", async () => {
    const f = googleOk();
    await handleSendEmailHook(
      await signedRequest(payload("recovery", { user: { ...SIGNED_IN.user, app_metadata: { portal_first_password_pending: true } } })),
      deps(f),
    );
    expect(decodeMime(f)).toContain("Subject: Set up your Gray Yachts client portal password");
  });
});

describe("portal auth email hook: first name", () => {
  for (const bad of ["www.evil.example", "Jordan Reyes", "Jo.rdan", "Click here", "<b>Jo</b>", "J0rdan"]) {
    it(`falls back to Hi there, for ${JSON.stringify(bad)}`, async () => {
      const f = googleOk();
      await handleSendEmailHook(await signedRequest(payload("invite", { user: { user_metadata: { first_name: bad } } })), deps(f));
      const mime = decodeMime(f);
      expect(mime).toContain("Hi there,");
      expect(mime).not.toContain(`Hi ${bad},`);
    });
  }
  for (const good of ["Jordan", "O'Neil", "Anne-Marie", "José"]) {
    it(`keeps the one word name ${good}`, async () => {
      const f = googleOk();
      await handleSendEmailHook(await signedRequest(payload("invite", { user: { user_metadata: { first_name: good } } })), deps(f));
      expect(decodeMime(f)).toContain(`Hi ${good},`);
    });
  }
});

describe("portal auth email hook: guard, duplicates and caps", () => {
  it("is not configured when the guard binding is missing", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard: undefined }));
    expect(res.status).toBe(503);
    expect(gmailSends(f)).toBe(0);
  });

  it("sends nothing when the guard cannot be read", async () => {
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard: memoryGuard({ unavailable: true }) }));
    expect(res.status).toBe(503);
    expect(gmailSends(f)).toBe(0);
  });

  it("sends nothing when the caps cannot be read, and releases the claim", async () => {
    const f = googleOk();
    const guard = memoryGuard({ capsUnavailable: true });
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(res.status).toBe(503);
    expect(gmailSends(f)).toBe(0);
    expect([...guard.claims.values()]).toEqual(["failed"]);
  });

  it("treats the same token with a different type as a different email", async () => {
    const f = googleOk();
    const guard = memoryGuard();
    await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    await handleSendEmailHook(await signedRequest(payload("recovery")), deps(f, ENV, { guard }));
    expect(gmailSends(f)).toBe(2);
  });

  it("releases the claim on a definite failure so a retry sends", async () => {
    const guard = memoryGuard();
    const bad = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("oauth2") ? Response.json({ access_token: "ya29.x" }) : new Response("no", { status: 500 }),
    ) as unknown as typeof fetch;
    const a = await handleSendEmailHook(await signedRequest(payload("invite")), deps(bad, ENV, { guard }));
    expect(a.status).toBe(500);
    expect([...guard.claims.values()]).toEqual(["failed"]);
    const f = googleOk();
    const b = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(b.status).toBe(200);
    expect(gmailSends(f)).toBe(1);
  });

  it("keeps the claim on a send timeout, answers 200, and a retry does not send again", async () => {
    const guard = memoryGuard();
    const slow = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("oauth2")) return Response.json({ access_token: "ya29.x" });
      throw new DOMException("timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    const a = await handleSendEmailHook(await signedRequest(payload("invite")), deps(slow, ENV, { guard }));
    expect(a.status).toBe(200);
    expect([...guard.claims.values()]).toEqual(["sent"]);
    const f = googleOk();
    const b = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(b.status).toBe(200);
    expect(gmailSends(f)).toBe(0);
  });

  it("waits for a first attempt still in progress and mirrors its success", async () => {
    const guard = memoryGuard();
    const key = await (await import("./auth-email-guard-client")).duplicateKey(TOKEN_HASH, "invite");
    guard.claims.set(key, "pending");
    let polls = 0;
    const sleep = async () => {
      polls++;
      if (polls === 2) guard.claims.set(key, "sent");
    };
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard, sleep, nowMs: () => NOW }));
    expect(res.status).toBe(200);
    expect(gmailSends(f)).toBe(0);
  });

  it("waits for a first attempt still in progress and answers 500 when the first one failed", async () => {
    const guard = memoryGuard();
    const key = await (await import("./auth-email-guard-client")).duplicateKey(TOKEN_HASH, "invite");
    guard.claims.set(key, "pending");
    const sleep = async () => {
      guard.claims.set(key, "failed");
    };
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard, sleep, nowMs: () => NOW }));
    expect(res.status).toBe(500);
    expect(gmailSends(f)).toBe(0);
  });

  it("answers 200 only when the first attempt never recorded a result", async () => {
    const guard = memoryGuard();
    const key = await (await import("./auth-email-guard-client")).duplicateKey(TOKEN_HASH, "invite");
    guard.claims.set(key, "pending");
    let clock = NOW;
    const sleep = async (ms: number) => {
      clock += ms;
    };
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard, sleep, nowMs: () => clock }));
    expect(res.status).toBe(200);
    expect(gmailSends(f)).toBe(0);
    expect(clock - NOW).toBeLessThanOrEqual(4000);
  });

  it("enforces the hourly cap of 30", async () => {
    const guard = memoryGuard();
    for (let i = 0; i < 30; i++) await guard.countCaps(`r${i}`, "invite");
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(res.status).toBe(503);
    expect(gmailSends(f)).toBe(0);
  });

  it("enforces the daily cap of 100", async () => {
    const guard = memoryGuard();
    for (let i = 0; i < 100; i++) await guard.countCaps(`r${i}`, "invite");
    const f = googleOk();
    const res = await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(res.status).toBe(503);
    expect(gmailSends(f)).toBe(0);
  });

  it("allows a first password email and two resets for one client, and stops the sixth in an hour", async () => {
    const guard = memoryGuard();
    const f = googleOk();
    for (let i = 0; i < 5; i++) {
      const body = payload("recovery", { email_data: { token_hash: TOKEN_HASH + i }, ...(i === 0 ? {} : SIGNED_IN) });
      const res = await handleSendEmailHook(await signedRequest(body), deps(f, ENV, { guard }));
      expect(res.status).toBe(200);
    }
    expect(gmailSends(f)).toBe(5);
    const sixth = await handleSendEmailHook(
      await signedRequest(payload("recovery", { email_data: { token_hash: TOKEN_HASH + "9" }, ...SIGNED_IN })),
      deps(f, ENV, { guard }),
    );
    expect(sixth.status).toBe(503);
    expect(gmailSends(f)).toBe(5);
  });
});

describe("portal auth email hook: body size", () => {
  it("refuses a declared Content-Length over the cap without reading", async () => {
    const f = googleOk();
    const req = await signedRequest(payload("invite"));
    const big = new Request(req.url, { method: "POST", headers: { ...Object.fromEntries(req.headers), "content-length": "70000" }, body: await req.text() });
    const res = await handleSendEmailHook(big, deps(f));
    expect(res.status).toBe(413);
    expect(gmailSends(f)).toBe(0);
  });
  it("refuses a streamed body over the cap", async () => {
    const f = googleOk();
    const chunk = new TextEncoder().encode("x".repeat(10000));
    let sent = 0;
    const stream = new ReadableStream({
      pull(c) {
        if (sent++ < 10) c.enqueue(chunk);
        else c.close();
      },
    });
    const req = new Request("https://grayyachts.com/api/portal/auth/send-email-hook", {
      method: "POST",
      body: stream,
      // @ts-expect-error duplex is needed for streaming bodies
      duplex: "half",
    });
    const res = await handleSendEmailHook(req, deps(f));
    expect(res.status).toBe(413);
  });
});

describe("portal auth email hook: overall deadline", () => {
  function slowGoogle(refreshMs: number, sendMs: number) {
    return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const ms = String(url).includes("oauth2") ? refreshMs : sendMs;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("timed out", "TimeoutError"));
        });
      });
      return String(url).includes("oauth2") ? Response.json({ access_token: "ya29.x" }) : Response.json({ id: "m1" });
    }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
  }

  it("a slow token refresh returns 500 inside the deadline, releases the claim and sends nothing", async () => {
    const guard = memoryGuard();
    const f = slowGoogle(10_000, 0);
    const t0 = Date.now();
    const res = await handleSendEmailHook(await signedRequest(payload("invite"), { ts: Math.floor(Date.now() / 1000) }), deps(f, ENV, { guard, nowMs: () => Date.now() }));
    const took = Date.now() - t0;
    expect(res.status).toBe(500);
    expect(took).toBeLessThan(4500);
    expect([...guard.claims.values()]).toEqual(["failed"]);
  });

  it("a slow Gmail send returns 200 inside the deadline and keeps the claim", async () => {
    const guard = memoryGuard();
    const f = slowGoogle(10, 10_000);
    const t0 = Date.now();
    const res = await handleSendEmailHook(await signedRequest(payload("invite"), { ts: Math.floor(Date.now() / 1000) }), deps(f, ENV, { guard, nowMs: () => Date.now() }));
    const took = Date.now() - t0;
    expect(res.status).toBe(200);
    expect(took).toBeLessThan(4500);
    expect([...guard.claims.values()]).toEqual(["sent"]);
  });

  it("does not start sending when too little time is left", async () => {
    const guard = memoryGuard();
    const f = googleOk();
    let calls = 0;
    const clock = () => (calls++ === 0 ? Date.now() : Date.now() + 3000);
    const res = await handleSendEmailHook(await signedRequest(payload("invite"), { ts: Math.floor(Date.now() / 1000) }), deps(f, ENV, { guard, nowMs: clock }));
    expect(res.status).toBe(500);
    expect(gmailSends(f)).toBe(0);
  });
});

describe("portal auth email hook: review additions", () => {
  it("accepts several signatures joined by a space", async () => {
    const f = googleOk();
    const body = JSON.stringify(payload("invite"));
    const ts = Math.floor(NOW / 1000);
    const good = await sign("msg_multi", ts, body);
    const bad = await sign("msg_multi", ts, body, new Uint8Array(32).fill(3));
    const res = await handleSendEmailHook(await signedRequest(body, { id: "msg_multi", ts, sig: `${bad} ${good}` }), deps(f));
    expect(res.status).toBe(200);
    expect(gmailSends(f)).toBe(1);
  });

  it("accepts several signatures joined by comma and space", async () => {
    const f = googleOk();
    const body = JSON.stringify(payload("invite"));
    const ts = Math.floor(NOW / 1000);
    const good = await sign("msg_multi2", ts, body);
    const bad = await sign("msg_multi2", ts, body, new Uint8Array(32).fill(3));
    const res = await handleSendEmailHook(await signedRequest(body, { id: "msg_multi2", ts, sig: `${bad}, ${good}` }), deps(f));
    expect(res.status).toBe(200);
    expect(gmailSends(f)).toBe(1);
  });

  function streamed(text: string, headers: Record<string, string>) {
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
    return new Request("https://grayyachts.com/api/portal/auth/send-email-hook", {
      method: "POST",
      headers,
      body: stream,
      // @ts-expect-error duplex is needed for streaming bodies
      duplex: "half",
    });
  }

  async function signedHeaders(id: string, body: string) {
    const ts = Math.floor(NOW / 1000);
    return { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": await sign(id, ts, body), "content-type": "application/json" };
  }

  it("accepts a body with no Content-Length", async () => {
    const f = googleOk();
    const body = JSON.stringify(payload("invite"));
    const res = await handleSendEmailHook(streamed(body, await signedHeaders("msg_nolen", body)), deps(f));
    expect(res.status).toBe(200);
  });

  it("still caps a body whose Content-Length is falsely small", async () => {
    const f = googleOk();
    const big = JSON.stringify({ pad: "x".repeat(70_000) });
    const res = await handleSendEmailHook(streamed(big, { ...(await signedHeaders("msg_small", big)), "content-length": "10" }), deps(f));
    expect(res.status).toBe(413);
    expect(gmailSends(f)).toBe(0);
  });

  it("gives the cap slot back after a definite send failure, and keeps it when sent", async () => {
    const guard = memoryGuard();
    const bad = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("oauth2") ? Response.json({ access_token: "ya29.x" }) : new Response("no", { status: 500 }),
    ) as unknown as typeof fetch;
    await handleSendEmailHook(await signedRequest(payload("invite")), deps(bad, ENV, { guard }));
    expect(guard.stamps.length).toBe(0);
    const f = googleOk();
    await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard }));
    expect(guard.stamps.length).toBe(1);
  });

  it("gives guard calls the time left, not a fixed 800 ms", async () => {
    const guard = memoryGuard();
    const f = googleOk();
    let calls = 0;
    // After the start, the clock is 2.7 s in, so 0.5 s is left before the 3.2 s cutoff.
    const clock = () => (calls++ === 0 ? NOW : NOW + 2700);
    await handleSendEmailHook(await signedRequest(payload("invite")), deps(f, ENV, { guard, nowMs: clock }));
    const claimAt = guard.calls.indexOf("claim");
    expect(guard.timeouts[claimAt]).toBeLessThanOrEqual(500);
  });

  it("first attempt fails just under the cutoff while a duplicate waits: both answer 500 and the claim is free", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW));
      const guard = memoryGuard();
      // Token refresh hangs until its abort signal fires at the 3.2 s cutoff.
      const hanging = vi.fn(
        (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
          }),
      ) as unknown as typeof fetch;
      const ts = Math.floor(NOW / 1000);
      const first = handleSendEmailHook(await signedRequest(payload("invite"), { ts }), deps(hanging, ENV, { guard, nowMs: () => Date.now() }));
      await vi.advanceTimersByTimeAsync(1000);
      const f = googleOk();
      const dup = handleSendEmailHook(await signedRequest(payload("invite"), { ts }), deps(f, ENV, { guard, nowMs: () => Date.now() }));
      await vi.advanceTimersByTimeAsync(4500);
      const [a, b] = await Promise.all([first, dup]);
      expect(a.status).toBe(500);
      expect(b.status).toBe(500);
      expect(gmailSends(f)).toBe(0);
      expect([...guard.claims.values()]).toEqual(["failed"]);
      // Claim is free: a later retry sends.
      const again = handleSendEmailHook(await signedRequest(payload("invite"), { ts: Math.floor(Date.now() / 1000) }), deps(f, ENV, { guard, nowMs: () => Date.now() }));
      await vi.advanceTimersByTimeAsync(100);
      expect((await again).status).toBe(200);
      expect(gmailSends(f)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
