import { afterEach, describe, expect, it, vi } from "vitest";
import { clearBoatPhotoCache, loadBoatPhoto } from "./yacht-image";

afterEach(() => {
  clearBoatPhotoCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadBoatPhoto", () => {
  it("loads each boat photo once when several cards ask for the same URL", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");

    const [first, second] = await Promise.all([
      loadBoatPhoto("/api/yacht-image?id=abc"),
      loadBoatPhoto("/api/yacht-image?id=abc"),
    ]);
    await loadBoatPhoto("/api/yacht-image?id=abc");

    expect(first).toBe("blob:photo");
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
