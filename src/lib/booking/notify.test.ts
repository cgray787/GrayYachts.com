import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pacificWhen, sendOwnerAlert } from "./notify";
import type { BookingInput } from "./validate";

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
  vi.stubEnv("RESEND_API_KEY", "test-key");
});
afterEach(() => {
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
  it("sends exactly one Resend email to Connor, replying to the lead", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

    const ok = await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch);

    expect(ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    const body = JSON.parse(String(init.body));
    expect(body.from).toBe("Gray Yachts Website <onboarding@resend.dev>");
    expect(body.to).toEqual(["connor@grayyachts.com"]);
    expect(body.reply_to).toBe("buyer@example.com");
    expect(body.subject).toBe("New booked call: Connor Buyer, selling (Monday, October 26 at 9:00 AM Pacific)");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
  });

  it("includes every lead field in the HTML body", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch);
    const html = JSON.parse(String(fetchImpl.mock.calls[0][1].body)).html;
    for (const value of ["Connor Buyer", "(425) 555-0100", "buyer@example.com", "2018 Boston Whaler 280", "Shilshole Bay Marina", "selling"]) {
      expect(html).toContain(value);
    }
    expect(html).toContain("grayyachts.com/book");
  });

  it("escapes HTML in visitor-supplied values", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await sendOwnerAlert(
      { ...booking, name: "<script>alert(1)</script>", boat: "Whaler & Sons <b>" },
      fetchImpl as unknown as typeof fetch,
    );
    const html = JSON.parse(String(fetchImpl.mock.calls[0][1].body)).html;
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Whaler &amp; Sons &lt;b&gt;");
  });

  it("returns false and logs without the key when Resend rejects", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    const fetchImpl = vi.fn().mockResolvedValue(new Response("bad", { status: 422 }));

    expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(errors.join("\n")).not.toContain("test-key");
  });

  it("returns false when the request throws, without echoing the error", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    const fetchImpl = vi.fn().mockRejectedValue(new Error("Bearer test-key leaked"));

    expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(errors.join("\n")).not.toContain("test-key");
  });

  it("skips sending when RESEND_API_KEY is absent", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi.fn();

    expect(await sendOwnerAlert(booking, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("subject line separators", () => {
  it("keeps U+2028, U+2029 and U+0085 out of the subject", async () => {
    const L = "\u2028";
    const P = "\u2029";
    const N = "\u0085";
    const SEP_RE = /[\u2028\u2029\u0085]/;

    vi.stubEnv("RESEND_API_KEY", "re_test");
    let sent: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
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

    expect(SEP_RE.test(String(sent.subject))).toBe(false);
    expect(String(sent.subject)).toContain("Test Visitor X Y");
    expect(String(sent.subject)).toContain("New booked call");
  });
});
