import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMime,
  fromNameOf,
  gmailCredsFromEnv,
  ownerEmailEnabled,
  resetGmailTokenCache,
  sendOwnerMail,
  GmailSendError,
  OWNER_ADDRESS,
  type GmailCreds,
} from "./gmail-send";

const creds: GmailCreds = {
  clientId: "client-id.apps.googleusercontent.com",
  clientSecret: "super-secret-value",
  refreshToken: "refresh-token-value",
};

/** Token endpoint then send endpoint, in call order. */
function mailer(
  options: { tokenStatus?: number; sendStatus?: number | number[]; expiresIn?: number } = {},
) {
  const sendStatuses = Array.isArray(options.sendStatus)
    ? [...options.sendStatus]
    : [options.sendStatus ?? 200];
  const calls: { url: string; init: RequestInit }[] = [];
  let tokens = 0;
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      tokens++;
      if (options.tokenStatus && options.tokenStatus !== 200) {
        return new Response("token denied", { status: options.tokenStatus });
      }
      return Response.json({
        access_token: `access-token-${tokens}`,
        expires_in: options.expiresIn ?? 3600,
      });
    }
    const status = sendStatuses.length > 1 ? sendStatuses.shift()! : sendStatuses[0];
    return status === 200
      ? Response.json({ id: "gmail-message-1" })
      : new Response("send refused", { status });
  });
  const sends = () => calls.filter((c) => c.url.includes("gmail/v1"));
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, sends, tokenCount: () => tokens };
}

/** The decoded RFC 5322 message a send put on the wire. */
function sentMime(calls: { url: string; init: RequestInit }[]): string {
  const send = calls.find((c) => c.url.includes("gmail/v1"))!;
  const { raw } = JSON.parse(String(send.init.body)) as { raw: string };
  expect(raw).not.toMatch(/[+/=]/); // base64url, not plain base64
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

const basic = { fromName: "Gray Yachts Website", subject: "Alert", html: "<p>hi</p>" };

/** The error a send rejected with. Fails the test if it resolved instead. */
async function rejection(promise: Promise<unknown>): Promise<GmailSendError> {
  try {
    await promise;
  } catch (error) {
    return error as GmailSendError;
  }
  throw new Error("expected the send to reject");
}

// Connor's one-email rule (2026-12-12): sendOwnerMail is suppressed unless
// GY_OWNER_EMAIL=on. Every test below exercises the real Gmail protocol, so
// the switch is on by default here; the "owner email suppression" describe
// block below explicitly unsets it to test the default (off) behavior.
beforeEach(() => {
  resetGmailTokenCache();
  vi.stubEnv("GY_OWNER_EMAIL", "on");
});
afterEach(() => {
  resetGmailTokenCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("gmailCredsFromEnv", () => {
  it("reads the three Worker secret names", () => {
    expect(
      gmailCredsFromEnv({
        GMAIL_OAUTH_CLIENT_ID: " client ",
        GMAIL_OAUTH_CLIENT_SECRET: "secret",
        GMAIL_REFRESH_TOKEN_GRAYYACHTS: "refresh",
      }),
    ).toEqual({ clientId: "client", clientSecret: "secret", refreshToken: "refresh" });
  });

  it("returns null unless all three are present and non-empty", () => {
    expect(gmailCredsFromEnv(undefined)).toBeNull();
    expect(gmailCredsFromEnv({})).toBeNull();
    expect(
      gmailCredsFromEnv({
        GMAIL_OAUTH_CLIENT_ID: "client",
        GMAIL_OAUTH_CLIENT_SECRET: "secret",
        GMAIL_REFRESH_TOKEN_GRAYYACHTS: "   ",
      }),
    ).toBeNull();
    expect(
      gmailCredsFromEnv({ GMAIL_OAUTH_CLIENT_ID: "client", GMAIL_OAUTH_CLIENT_SECRET: "secret" }),
    ).toBeNull();
  });
});

describe("fromNameOf", () => {
  it("keeps the display name and drops the configured address", () => {
    expect(fromNameOf("Gray Yachts <connor@grayyachts.com>")).toBe("Gray Yachts");
    expect(fromNameOf("Gray Yachts")).toBe("Gray Yachts");
    expect(fromNameOf("<connor@grayyachts.com>")).toBe("Gray Yachts");
    expect(fromNameOf(undefined)).toBe("Gray Yachts");
    expect(fromNameOf("", "Fallback")).toBe("Fallback");
  });
});

describe("token refresh and caching", () => {
  it("exchanges the refresh token for an access token, then sends with it", async () => {
    const m = mailer();

    expect(await sendOwnerMail(creds, basic, m.fetchImpl)).toEqual({ id: "gmail-message-1" });

    expect(m.calls[0].url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(String(m.calls[0].init.body));
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe(creds.refreshToken);
    expect(form.get("client_id")).toBe(creds.clientId);
    expect(form.get("client_secret")).toBe(creds.clientSecret);

    expect(m.calls[1].url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect((m.calls[1].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer access-token-1",
    );
    expect(m.calls[1].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("reuses the cached access token across sends", async () => {
    const m = mailer();

    await sendOwnerMail(creds, basic, m.fetchImpl);
    await sendOwnerMail(creds, basic, m.fetchImpl);
    await sendOwnerMail(creds, basic, m.fetchImpl);

    expect(m.tokenCount()).toBe(1);
    expect(m.sends()).toHaveLength(3);
  });

  it("refreshes again once the cached token is inside the expiry headroom", async () => {
    // 30s lifetime is under the 60s headroom, so it is never considered fresh.
    const m = mailer({ expiresIn: 30 });

    await sendOwnerMail(creds, basic, m.fetchImpl);
    await sendOwnerMail(creds, basic, m.fetchImpl);

    expect(m.tokenCount()).toBe(2);
    expect((m.sends()[1].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer access-token-2",
    );
  });

  it("retries once with a fresh token when a cached token is rejected", async () => {
    const m = mailer({ sendStatus: [401, 200] });

    expect(await sendOwnerMail(creds, basic, m.fetchImpl)).toEqual({ id: "gmail-message-1" });

    expect(m.tokenCount()).toBe(2);
    expect(m.sends()).toHaveLength(2);
  });

  it("reports the status when the token refresh itself fails", async () => {
    const m = mailer({ tokenStatus: 400 });

    await expect(sendOwnerMail(creds, basic, m.fetchImpl)).rejects.toThrow(
      "Gmail token refresh failed (400)",
    );
    expect(m.sends()).toHaveLength(0);
  });

  it("surfaces the send status as a GmailSendError", async () => {
    const m = mailer({ sendStatus: 500 });

    const error = await rejection(sendOwnerMail(creds, basic, m.fetchImpl));
    expect(error).toBeInstanceOf(GmailSendError);
    expect(error.status).toBe(500);
    expect(error.message).toContain("Gmail send failed (500)");
  });
});

describe("recipient allowlist", () => {
  it("defaults to the owner address", async () => {
    const m = mailer();
    await sendOwnerMail(creds, basic, m.fetchImpl);
    expect(sentMime(m.calls)).toContain(`To: ${OWNER_ADDRESS}`);
  });

  it("accepts the owner address in any case", async () => {
    const m = mailer();
    await sendOwnerMail(creds, { ...basic, to: "Connor@GrayYachts.com" }, m.fetchImpl);
    expect(m.sends()).toHaveLength(1);
  });

  it("refuses any other recipient without making a request", async () => {
    for (const to of [
      "lead@example.com",
      "connor@grayyachts.com.evil.test",
      "connor@grayyachts.com, lead@example.com",
      "Connor <connor@grayyachts.com>",
      "",
    ]) {
      const m = mailer();
      await expect(sendOwnerMail(creds, { ...basic, to }, m.fetchImpl)).rejects.toThrow(
        GmailSendError,
      );
      expect(m.calls, `no request for ${to}`).toHaveLength(0);
    }
  });

  it("pins the From address to the owner address, keeping only the display name", () => {
    expect(buildMime({ ...basic, fromName: "Gray Yachts Website" })).toContain(
      `From: Gray Yachts Website <${OWNER_ADDRESS}>`,
    );
  });
});

describe("header injection", () => {
  it("strips CR/LF out of the subject rather than starting a new header", () => {
    const mime = buildMime({
      ...basic,
      subject: "Lead\r\nBcc: attacker@example.com\nX-Evil: 1",
    });
    expect(mime).toContain("Subject: Lead Bcc: attacker@example.com X-Evil: 1");
    expect(mime).not.toMatch(/^Bcc:/m);
    expect(mime).not.toMatch(/^X-Evil:/m);
  });

  it("strips the Unicode line separators out of header values", () => {
    const mime = buildMime({ ...basic, subject: "A\u2028B\u2029C\u0085D" });
    expect(mime).toContain("Subject: A B C D");
    expect(mime).not.toMatch(/[\u2028\u2029\u0085]/);
  });

  it("strips CR/LF out of the From display name", () => {
    const mime = buildMime({ ...basic, fromName: "Gray\r\nBcc: attacker@example.com" });
    expect(mime).not.toMatch(/^Bcc:/m);
    expect(mime.split("\r\n")[0]).toContain(`<${OWNER_ADDRESS}>`);
  });

  it("rejects a reply-to that is not a single plain address", () => {
    for (const replyTo of [
      "lead@example.com\r\nBcc: attacker@example.com",
      "a@example.com, b@example.com",
      "Lead <lead@example.com>",
      "not-an-address",
    ]) {
      expect(() => buildMime({ ...basic, replyTo }), replyTo).toThrow(/reply-to/);
    }
  });

  it("keeps a valid reply-to as its own header", () => {
    expect(buildMime({ ...basic, replyTo: "lead@example.com" })).toContain(
      "Reply-To: lead@example.com",
    );
  });

  it("RFC 2047 encodes a non-ASCII subject and display name", () => {
    const mime = buildMime({ ...basic, fromName: "Gray Yachts … Köln", subject: "Täglich — café" });
    const subject = mime.split("\r\n").find((l) => l.startsWith("Subject:"))!;
    expect(subject).toMatch(/^Subject: =\?UTF-8\?B\?/);
    expect(mime.split("\r\n")[0]).toMatch(/^From: =\?UTF-8\?B\?/);
    // Every encoded word stays inside the 75-character RFC 2047 limit.
    for (const word of mime.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []) {
      expect(word.length).toBeLessThanOrEqual(75);
    }
    // The subject round-trips.
    const decoded = (subject.match(/=\?UTF-8\?B\?([^?]*)\?=/g) ?? [])
      .map((w) => Buffer.from(w.slice(10, -2), "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe("Täglich — café");
  });
});

describe("MIME bodies", () => {
  it("sends a single-part message for html only", () => {
    const mime = buildMime(basic);
    expect(mime).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(mime).toContain("Content-Transfer-Encoding: base64");
    expect(mime).not.toContain("multipart");
    const body = mime.split("\r\n\r\n").slice(1).join("\r\n\r\n");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("<p>hi</p>");
  });

  it("uses multipart/alternative when both text and html are given", () => {
    const mime = buildMime({ ...basic, text: "plain body" });
    expect(mime).toMatch(/Content-Type: multipart\/alternative; boundary="=_GY_[0-9a-f-]+"/);
    expect(mime.indexOf("text/plain")).toBeLessThan(mime.indexOf("text/html"));
  });

  it("wraps base64 bodies at 76 columns", () => {
    const mime = buildMime({ ...basic, html: `<p>${"x".repeat(4000)}</p>` });
    const body = mime.split("\r\n\r\n").slice(1).join("\r\n\r\n");
    const lines = body.trimEnd().split("\r\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
    expect(Buffer.from(lines.join(""), "base64").toString("utf8")).toContain("xxxx");
  });

  it("encodes UTF-8 bodies so they round-trip", () => {
    const mime = buildMime({ ...basic, html: "<p>Küste — naïve</p>" });
    const body = mime.split("\r\n\r\n").slice(1).join("\r\n\r\n").split("\r\n").join("");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("<p>Küste — naïve</p>");
  });

  it("throws when there is no body at all", () => {
    expect(() => buildMime({ fromName: "Gray Yachts", subject: "Empty" })).toThrow(
      /no text or html/,
    );
  });
});

describe("attachments", () => {
  const photo = { filename: "yacht-1.jpg", contentType: "image/jpeg", base64: "/9j/4AAQSkZJRg==" };

  it("wraps the message in multipart/mixed with one part per attachment", () => {
    const mime = buildMime({
      ...basic,
      text: "plain",
      attachments: [photo, { ...photo, filename: "yacht-2.jpg" }],
    });

    expect(mime).toMatch(/^Content-Type: multipart\/mixed/m);
    // The bodies stay in an alternative part nested inside the mixed part.
    expect(mime).toContain("Content-Type: multipart/alternative");
    expect(mime).toContain('Content-Disposition: attachment; filename="yacht-1.jpg"');
    expect(mime).toContain('Content-Disposition: attachment; filename="yacht-2.jpg"');
    expect(mime.match(/Content-Type: image\/jpeg; name="yacht-\d\.jpg"/g)).toHaveLength(2);
    expect(mime).toContain("/9j/4AAQSkZJRg==");
  });

  it("closes every multipart boundary", () => {
    const mime = buildMime({ ...basic, text: "plain", attachments: [photo] });
    for (const boundary of new Set(mime.match(/boundary="(=_GY_[0-9a-f-]+)"/g) ?? [])) {
      const value = boundary.slice(10, -1);
      expect(mime).toContain(`--${value}--`);
    }
  });

  it("re-wraps long attachment base64 at 76 columns", () => {
    const long = "/9j/" + "A".repeat(600) + "==";
    const mime = buildMime({ ...basic, attachments: [{ ...photo, base64: long }] });
    const part = mime.slice(mime.indexOf('filename="yacht-1.jpg"'));
    const lines = part.split("\r\n").filter((l) => /^[A-Za-z0-9+/=]+$/.test(l) && l.length > 4);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
  });

  it("strips CR/LF from the attachment filename and content type", () => {
    const mime = buildMime({
      ...basic,
      attachments: [{ ...photo, filename: "a\r\nX-Evil: 1.jpg", contentType: "image/jpeg\r\nBcc: x@y.z" }],
    });
    expect(mime).not.toMatch(/^X-Evil:/m);
    expect(mime).not.toMatch(/^Bcc:/m);
  });

  it("rejects attachment content that is not base64", () => {
    for (const base64 of ["not base64!", "", "%%%%"]) {
      expect(() => buildMime({ ...basic, attachments: [{ ...photo, base64 }] })).toThrow(
        /not base64/,
      );
    }
  });

  it("delivers attachments through a real send", async () => {
    const m = mailer();
    await sendOwnerMail(creds, { ...basic, attachments: [photo] }, m.fetchImpl);
    expect(sentMime(m.calls)).toContain('filename="yacht-1.jpg"');
  });
});

describe("error redaction", () => {
  it("never puts the client secret or refresh token in a thrown message", async () => {
    const m = mailer({ tokenStatus: 401 });

    const error = await rejection(sendOwnerMail(creds, basic, m.fetchImpl));

    expect(error.message).not.toContain(creds.clientSecret);
    expect(error.message).not.toContain(creds.refreshToken);
    expect(error.message).toContain("401");
  });

  it("redacts secrets a transport error echoed back", async () => {
    const leaky = vi.fn(async () => {
      throw new Error(
        `connect failed for client_secret=${creds.clientSecret} refresh_token=${creds.refreshToken}`,
      );
    }) as unknown as typeof fetch;

    const error = await rejection(sendOwnerMail(creds, basic, leaky));

    expect(error.message).not.toContain(creds.clientSecret);
    expect(error.message).not.toContain(creds.refreshToken);
    expect(error.message).toContain("[redacted]");
  });

  it("redacts the access token when a send error quotes it", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("token")) return Response.json({ access_token: "leaky-access-token", expires_in: 3600 });
      throw new Error("Authorization: Bearer leaky-access-token rejected");
    }) as unknown as typeof fetch;

    const error = await rejection(sendOwnerMail(creds, basic, fetchImpl));

    expect(error.message).not.toContain("leaky-access-token");
    expect(error.message).toContain("[redacted]");
  });
});

describe("ownerEmailEnabled", () => {
  it('is on for "on", including with surrounding whitespace', () => {
    expect(ownerEmailEnabled({ GY_OWNER_EMAIL: "on" })).toBe(true);
    expect(ownerEmailEnabled({ GY_OWNER_EMAIL: " on " })).toBe(true);
  });

  it("is off for anything else, including case variants and non-strings", () => {
    for (const value of [undefined, null, "", "off", "true", "ON", "On", 1, true]) {
      expect(ownerEmailEnabled({ GY_OWNER_EMAIL: value } as never), String(value)).toBe(false);
    }
    expect(ownerEmailEnabled({})).toBe(false);
  });

  it("defaults to process.env when no env argument is given", () => {
    // The module-level beforeEach stubs GY_OWNER_EMAIL=on for this file.
    expect(ownerEmailEnabled()).toBe(true);
  });
});

describe("owner email suppression (Connor's one-email rule, 2026-12-12)", () => {
  // Overrides the module-level "GY_OWNER_EMAIL=on" default from beforeEach.
  beforeEach(() => vi.stubEnv("GY_OWNER_EMAIL", ""));

  it("never touches the network and resolves suppressed by default", async () => {
    const fetchImpl = vi.fn();

    const result = await sendOwnerMail(creds, basic, fetchImpl as unknown as typeof fetch);

    expect(result).toEqual({ id: "suppressed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("logs one line that names neither the subject, body, nor any address", async () => {
    const logs: unknown[][] = [];
    vi.spyOn(console, "log").mockImplementation((...a) => { logs.push(a); });

    await sendOwnerMail(
      creds,
      { ...basic, subject: "Secret subject", html: "<p>Secret body</p>", to: "lead@example.com" },
      vi.fn() as unknown as typeof fetch,
    );

    expect(logs).toHaveLength(1);
    const line = logs[0].join(" ");
    expect(line).toContain("[owner-email] suppressed");
    expect(line).not.toContain("Secret subject");
    expect(line).not.toContain("Secret body");
    expect(line).not.toContain("lead@example.com");
    expect(line).not.toContain(OWNER_ADDRESS);
  });

  it("is suppressed with the default env (no explicit third/fourth argument)", async () => {
    const fetchImpl = vi.fn();
    // No env override here — relies on sendOwnerMail defaulting to process.env,
    // which vi.stubEnv("GY_OWNER_EMAIL", "") set for this suite.
    const result = await sendOwnerMail(creds, basic, fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({ id: "suppressed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still suppresses when passed a Worker env object instead of process.env", async () => {
    const fetchImpl = vi.fn();
    const result = await sendOwnerMail(
      creds,
      basic,
      fetchImpl as unknown as typeof fetch,
      { GY_OWNER_EMAIL: "off" },
    );
    expect(result).toEqual({ id: "suppressed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends for real once GY_OWNER_EMAIL=on is passed explicitly", async () => {
    const m = mailer();

    const result = await sendOwnerMail(creds, basic, m.fetchImpl, { GY_OWNER_EMAIL: "on" });

    expect(result).toEqual({ id: "gmail-message-1" });
    expect(m.sends()).toHaveLength(1);
  });

  it("skips the recipient allowlist check too — suppression is a true no-op before validation", async () => {
    // A bad recipient would normally throw before any request; suppressed,
    // it never reaches that check at all and just resolves.
    const fetchImpl = vi.fn();
    await expect(
      sendOwnerMail(creds, { ...basic, to: "lead@example.com" }, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual({ id: "suppressed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("lead save failure alert switch", () => {
  const send = (env: Record<string, unknown>, fetchImpl: typeof fetch) =>
    sendOwnerMail(creds, basic, fetchImpl, env, { lostLeadAlert: true });

  it.each([undefined, null, "", "off", "true", "1", "ON", " on ", true])("never sends with LEAD_SAVE_FAILURE_ALERT=%j, whatever GY_OWNER_EMAIL says", async (value) => {
    for (const owner of ["on", "off", undefined]) {
      const fetchImpl = vi.fn();
      const env = { LEAD_SAVE_FAILURE_ALERT: value, GY_OWNER_EMAIL: owner };
      expect(await send(env, fetchImpl as unknown as typeof fetch)).toEqual({ id: "suppressed" });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("sends with exactly on, without GY_OWNER_EMAIL", async () => {
    const m = mailer();
    expect(await send({ LEAD_SAVE_FAILURE_ALERT: "on" }, m.fetchImpl)).toEqual({ id: "gmail-message-1" });
  });

  it("does not open any other owner mail", async () => {
    const fetchImpl = vi.fn();
    expect(await sendOwnerMail(creds, basic, fetchImpl as unknown as typeof fetch, { LEAD_SAVE_FAILURE_ALERT: "on" })).toEqual({ id: "suppressed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
