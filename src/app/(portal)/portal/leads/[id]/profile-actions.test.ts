import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/admin", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/reply-triage-run", () => ({ triageReply: vi.fn() }));

import { isAdmin } from "@/lib/admin";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { scheduleFollowUp } from "./profile-actions";

const ADMIN_EMAIL = "connorgray41@gmail.com";

/** select("...").eq(...).single() — the read path scheduleFollowUp uses. */
function selectReturning(result: { data?: unknown; error?: unknown }) {
  return vi.fn(() => ({ eq: vi.fn(() => ({ single: vi.fn(async () => result) })) }));
}

/** update({...}).eq(...) — the write path, resolving directly without .single(). */
function updateReturning(result: { error?: unknown }) {
  const eq = vi.fn(async () => result);
  return { update: vi.fn(() => ({ eq })), eq };
}

function asAdmin(signedIn = true) {
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: signedIn ? { email: ADMIN_EMAIL } : null } }) },
  } as never);
  vi.mocked(isAdmin).mockImplementation((email) => email === ADMIN_EMAIL);
}

beforeEach(() => {
  asAdmin();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("scheduleFollowUp (Connor's one-email rule, 2026-12-12)", () => {
  const futureIso = () => new Date(Date.now() + 3_600_000).toISOString();

  it("never calls api.resend.com, including the cancel endpoint, even with a prior reminder_email_id", async () => {
    const select = selectReturning({ data: { listing_id: "listing-1" }, error: null });
    const { update } = updateReturning({ error: null });
    vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn(() => ({ select, update })) } as never);
    const fetchSpy = vi.spyOn(global, "fetch");

    await scheduleFollowUp("listing-1", futureIso(), "Call back about the price");

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("still saves the reminder date and reason to fb_leads", async () => {
    const select = selectReturning({ data: { listing_id: "listing-1" }, error: null });
    const { update } = updateReturning({ error: null });
    vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn(() => ({ select, update })) } as never);

    const when = futureIso();
    await scheduleFollowUp("listing-1", when, "Call back about the price");

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        next_touch_at: when,
        touch_reason: "Call back about the price",
        reminder_scheduled_at: when,
        reminder_email_id: null,
      }),
    );
  });

  it("defaults the reason when the note is blank", async () => {
    const select = selectReturning({ data: { listing_id: "listing-1" }, error: null });
    const { update } = updateReturning({ error: null });
    vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn(() => ({ select, update })) } as never);

    await scheduleFollowUp("listing-1", futureIso(), "   ");

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ touch_reason: "Follow up with this seller" }),
    );
  });

  it("rejects a non-admin before touching the database or network", async () => {
    asAdmin(false);
    const fetchSpy = vi.spyOn(global, "fetch");

    await expect(scheduleFollowUp("listing-1", futureIso(), "note")).rejects.toThrow("forbidden");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects a past or too-soon follow-up time before any database call", async () => {
    const db = vi.fn();
    vi.mocked(createAdminClient).mockReturnValue({ from: db } as never);

    await expect(scheduleFollowUp("listing-1", new Date(Date.now() - 1000).toISOString(), "note")).rejects.toThrow(
      "choose a future follow-up time",
    );
    expect(db).not.toHaveBeenCalled();
  });

  it("propagates a database error from the lookup without calling the network", async () => {
    const select = selectReturning({ data: null, error: { message: "not found" } });
    vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn(() => ({ select })) } as never);
    const fetchSpy = vi.spyOn(global, "fetch");

    await expect(scheduleFollowUp("listing-1", futureIso(), "note")).rejects.toThrow("not found");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("propagates a database error from the update without calling the network", async () => {
    const select = selectReturning({ data: { listing_id: "listing-1" }, error: null });
    const { update } = updateReturning({ error: { message: "update failed" } });
    vi.mocked(createAdminClient).mockReturnValue({ from: vi.fn(() => ({ select, update })) } as never);
    const fetchSpy = vi.spyOn(global, "fetch");

    await expect(scheduleFollowUp("listing-1", futureIso(), "note")).rejects.toThrow("update failed");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
