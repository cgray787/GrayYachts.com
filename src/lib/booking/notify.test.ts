import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pacificWhen, sendOwnerAlert } from "./notify";
import { resetGmailTokenCache } from "../gmail-send";
import type { BookingInput } from "./validate";

/** Decode the MIME message a Gmail send put on the wire. */
function sentMime(fetchImpl: { mock: { calls: unknown[][] } }): string {
  const send = fetchImpl.mock.calls.find((c) => String(c[0]).includes("gmail/v1"))!;
  const { raw } = JSON.parse(String((send[1] as RequestInit).body)) as { raw: string };
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

/** Token endpoint then send endpoint; the send status is configurable. */
function gmail(sendStatus = 200) {
  return vi.fn(async (url: string) => {
    if (String(url).includes("oauth2.googleapis.com")) {
      return Response.json({ access_token: "access-token", expires_in: 3600 });
    }
    return sendStatus === 200
      ? Response.json({ id: "gmail-message-1" })
      : new Response("refused", { status: sendStatus });
  });
}

const booking: BookingInput = {
  name: "Connor Buyer",
  phone: "(425) 555-0100",
  email: "buyer@example.com",
  boat: "2018 Boston Whaler 280",
  location: "Shilshole Bay Marina",
  intent: "selling",
  slot_start: "2026-10-26T16:00:00.000Z", // 9:00 AM PDT, a Monday
};

beforeEach(() => {
  resetGmailTokenCache();
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
  // Connor's one-email rule (2026-12-12) suppresses sendOwnerMail by default;
  // every existing test below wants a real Gmail call, so opt back in.
  vi.stubEnv("GY_OWNER_EMAIL", "on");
});
afterEach(() => {
  resetGmailTokenCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("pacificWhen", () => {
  it("formats the instant in Pacific regardless of the host zone", () => {
    expect(pacificWhen("2026-10-26T16:00:00.000Z")).toBe("Monday, October 26 at 9:00 AM");
    // PST side of the change: 17:00Z is 9 AM.
    expect(pacificWhen("2026-11-02T17:00:00.000Z")).toBe("Monday, November 2 at 9:00 AM");
  });

  it("passes a malformed value through rather than throwing", () => {
    expect(pacificWhen("nope")).toBe("nope");
  });
});

describe("sendOwnerAlert", () => {
  it("sends exactly one Gmail message to Connor, replying to the lead", async () => {
    const fetchImpl = gmail();

    const ok = await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch);

    expect(ok).toBe(true);
    // One token refresh plus one send.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toBe("https://oauth2.googleapis.com/token");
    const sends = fetchImpl.mock.calls.filter((c) => String(c[0]).includes("gmail/v1"));
    expect(sends).toHaveLength(1);
    expect(String(sends[0][0])).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");

    const mime = sentMime(fetchImpl);
    expect(mime).toContain("From: Gray Yachts Website <connor@grayyachts.com>");
    expect(mime).toContain("To: connor@grayyachts.com");
    expect(mime).toContain("Reply-To: buyer@example.com");
    expect(mime).toContain(
      "Subject: New booked call: Connor Buyer, selling (Monday, October 26 at 9:00 AM Pacific)",
    );
  });

  it("includes every lead field in the HTML body", async () => {
    const fetchImpl = gmail();
    await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch);
    const html = Buffer.from(
      sentMime(fetchImpl).split("\r\n\r\n").slice(1).join("").replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    for (const value of ["Connor Buyer", "(425) 555-0100", "buyer@example.com", "2018 Boston Whaler 280", "Shilshole Bay Marina", "selling"]) {
      expect(html).toContain(value);
    }
    expect(html).toContain("grayyachts.com/book");
  });

  it("escapes HTML in visitor-supplied values", async () => {
    const fetchImpl = gmail();
    await sendOwnerAlert(
      { ...booking, name: "<script>alert(1)</script>", boat: "Whaler & Sons <b>" },
      fetchImpl as unknown as typeof fetch,
    );
    const html = Buffer.from(
      sentMime(fetchImpl).split("\r\n\r\n").slice(1).join("").replace(/\r\n/g, ""),
      "base64",
    ).toString("utf8");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Whaler &amp; Sons &lt;b&gt;");
  });

  it("returns false and logs the status without the credentials when Gmail rejects", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    const fetchImpl = gmail(422);

    expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch)).toBe(false);
    const logged = errors.join("\n");
    expect(logged).toContain("422");
    for (const secret of ["test-client-secret", "test-refresh-token", "access-token"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("returns false when the request throws, without echoing the error", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    const fetchImpl = vi.fn().mockRejectedValue(new Error("Bearer test-refresh-token leaked"));

    expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(errors.join("\n")).not.toContain("test-refresh-token");
  });

  it("skips sending when the Gmail credentials are absent", async () => {
    for (const missing of [
      "GMAIL_OAUTH_CLIENT_ID",
      "GMAIL_OAUTH_CLIENT_SECRET",
      "GMAIL_REFRESH_TOKEN_GRAYYACHTS",
    ]) {
      vi.stubEnv(missing, "");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const fetchImpl = vi.fn();

      expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch), missing).toBe(false);
      expect(fetchImpl, missing).not.toHaveBeenCalled();
      vi.stubEnv(missing, "restored");
    }
  });
});

describe("subject line separators", () => {
  it("keeps U+2028, U+2029 and U+0085 out of the subject", async () => {
    const L = "\u2028";
    const P = "\u2029";
    const N = "\u0085";
    const SEP_RE = /[\u2028\u2029\u0085]/;

    let subject = "";
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return Response.json({ access_token: "access-token", expires_in: 3600 });
      }
      const { raw } = JSON.parse(String(init?.body)) as { raw: string };
      const mime = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      subject = mime.split("\r\n").find((l: string) => l.startsWith("Subject:"))!;
      return Response.json({ id: "gmail-message-1" });
    }) as unknown as typeof fetch;

    await sendOwnerAlert(
      {
        name: `Test${L}Visitor${P}X${N}Y`,
        phone: "(425) 555-0102",
        email: "test@example.com",
        boat: "2018 Boston Whaler 280",
        location: "Shilshole Bay Marina",
        intent: "selling",
        slot_start: "2026-10-26T16:00:00.000Z",
      },
      fetchImpl,
    );

    expect(SEP_RE.test(subject)).toBe(false);
    expect(subject).toContain("Test Visitor X Y");
    expect(subject).toContain("New booked call");
  });
});

describe("owner email suppression (Connor's one-email rule, 2026-12-12)", () => {
  it("still returns true when the owner email is suppressed, without calling Gmail", async () => {
    vi.stubEnv("GY_OWNER_EMAIL", ""); // override the module beforeEach's "on"
    const fetchImpl = vi.fn();

    const ok = await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch);

    expect(ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
