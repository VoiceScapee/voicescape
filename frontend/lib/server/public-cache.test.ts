import { describe, expect, it } from "vitest";
import { publicCacheControl, publicCacheHeaders } from "./public-cache";

describe("publicCacheControl (Vercel cost diet, Dec 11 2026)", () => {
  it("browsers revalidate (max-age=0), CDN holds s-maxage + SWR", () => {
    expect(publicCacheControl(30, 120)).toBe(
      "public, max-age=0, s-maxage=30, stale-while-revalidate=120",
    );
    expect(publicCacheHeaders(10, 30)).toEqual({
      "Cache-Control":
        "public, max-age=0, s-maxage=10, stale-while-revalidate=30",
    });
  });
});
