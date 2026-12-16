import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * vercel.json header contract (H6 / M11 / M12, audit 2026-12-03).
 *
 * Live facts pinned here (verified with curl -I on Dec 3, 2026):
 * - `/:path*` does NOT match the root `/`, so `/` needs its own entry
 *   with the same security headers, or it ships with none at all.
 * - Within vercel.json, when two entries match a path, the more
 *   specific / later entry wins per header key while non-conflicting
 *   keys still merge in (proven by /runtime/sandbox-worker.js, which
 *   takes its own CSP but the global HSTS / X-Content-Type-Options /
 *   Referrer-Policy). So the /embed/:path* entry below must come after
 *   the global entry for its CSP to displace the global one.
 * - next.config.js headers() do NOT surface live when vercel.json
 *   defines the same key (the /embed `frame-ancestors *` there was
 *   never observed), so vercel.json is the single source of truth and
 *   next.config.js must not set CSP at all.
 *
 * X-Frame-Options note: the global SAMEORIGIN still merges onto
 * /embed/* live (there is no path-negation in vercel.json), but CSP
 * frame-ancestors takes precedence over X-Frame-Options in modern
 * browsers, so `frame-ancestors *` on /embed/* still allows framing.
 * Only legacy browsers without frame-ancestors support would block
 * the widget — an acceptable, safe failure.
 *
 * Framing decision (Dec 6 2026): HashPack's in-app browser iframes the
 * dapp, so these headers block the app from loading there
 * (ERR_BLOCKED_BY_RESPONSE on /builder). A /builder carve-out was
 * weighed and REJECTED: /builder carries wallet signatures and
 * publishing, so framing it open is a clickjacking hole, and no UA or
 * query-param carve-out can distinguish the wallet browser from an
 * attacker page in the same WebView. Chrome + WalletConnect is the
 * supported path. See the "no framing carve-out" test below.
 */
describe("vercel.json security headers", () => {
  const raw = readFileSync(new URL("./vercel.json", import.meta.url), "utf8");
  const config = JSON.parse(raw) as {
    headers: Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>;
  };

  const entry = (source: string) =>
    config.headers.find((e) => e.source === source);
  const value = (source: string, key: string) =>
    entry(source)?.headers.find((h) => h.key === key)?.value;

  const GLOBAL_CSP_KEYS = [
    "Cache-Control",
    "Content-Security-Policy",
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "X-Frame-Options",
    "Permissions-Policy",
  ];

  it("global /:path* entry frames only same-origin + legacy backstop", () => {
    const csp = value("/:path*", "Content-Security-Policy");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(value("/:path*", "X-Frame-Options")).toBe("SAMEORIGIN");
    expect(value("/:path*", "Permissions-Policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
  });

  it("root / entry carries the same security headers as /:path*", () => {
    expect(entry("/")).toBeDefined();
    for (const key of GLOBAL_CSP_KEYS) {
      expect(value("/", key)).toBe(value("/:path*", key));
    }
  });

  it("/embed/:path* allows framing and comes after the global entry", () => {
    const embed = entry("/embed/:path*");
    expect(embed).toBeDefined();
    const csp = value("/embed/:path*", "Content-Security-Policy");
    expect(csp).toContain("frame-ancestors *");
    expect(csp).not.toContain("frame-ancestors 'self'");
    // Later entry wins per key, so the embed CSP displaces the global one.
    const idx = (s: string) => config.headers.findIndex((e) => e.source === s);
    expect(idx("/embed/:path*")).toBeGreaterThan(idx("/:path*"));
    // The embed CSP is the full global policy with only the framing
    // directive changed — nothing else is silently dropped.
    expect(csp!.replace("frame-ancestors *", "frame-ancestors 'self'")).toBe(
      value("/:path*", "Content-Security-Policy"),
    );
  });

  it("next.config.js sets no CSP — vercel.json is the single source", () => {
    const nextConfig = readFileSync(
      new URL("./next.config.js", import.meta.url),
      "utf8",
    );
    // Pin the *header entries*, not the words: the explanatory comment
    // in next.config.js legitimately names CSP / frame-ancestors.
    expect(nextConfig).not.toContain('key: "Content-Security-Policy"');
    expect(nextConfig).not.toContain('value: "frame-ancestors');
  });

  it("no framing carve-out exists for /builder or any route other than /embed/* (Dec 6 2026 framing decision)", () => {
    // HashPack's in-app browser iframes the dapp (lib/wallet.tsx:
    // "HashPack's Android dApp browser iframes the page"), so the
    // global frame-ancestors 'self' blocks the app from loading there
    // (ERR_BLOCKED_BY_RESPONSE on /builder, Dec 6 2026). A per-path
    // carve-out like /embed's would fix the load — and open a
    // clickjacking hole on routes that carry wallet signatures and
    // publishing: /builder signs page updates and publishes, so a
    // framed /builder lets an attacker page trick a signed-in user
    // into clicking Publish / signing. No UA or query-param carve-out
    // can distinguish the wallet browser from an attacker page running
    // in the same WebView (same UA, same attainable URL), so no safe
    // carve-out exists. Decision: keep the headers; Chrome +
    // WalletConnect is the supported path, HashPack's browser stays
    // unsupported. If this ever changes, it needs Brandon's explicit
    // call — this test fails loudly instead of letting a carve-out
    // slip in silently.
    // The MCP endpoint itself (POST) is never cached; only the
    // public aggregate /api/mcp/stats read is.
    expect(
      config.headers.some(
        (e) =>
          e.source === "/api/mcp" &&
          (e.headers.find((h) => h.key === "Cache-Control")?.value ?? "").includes("s-maxage"),
      ),
    ).toBe(false);
    for (const e of config.headers) {
      const csp = e.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
      if (!csp.includes("frame-ancestors")) continue;
      if (e.source === "/embed/:path*") {
        expect(csp).toContain("frame-ancestors *");
        continue;
      }
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).not.toContain("frame-ancestors *");
    }
    // No entry targets the builder (or any other wallet-action route).
    const sources = config.headers.map((e) => e.source);
    expect(sources.some((s) => s.startsWith("/builder"))).toBe(false);
    // Any X-Frame-Options present anywhere is the SAMEORIGIN backstop.
    // The MCP endpoint itself (POST) is never cached; only the
    // public aggregate /api/mcp/stats read is.
    expect(
      config.headers.some(
        (e) =>
          e.source === "/api/mcp" &&
          (e.headers.find((h) => h.key === "Cache-Control")?.value ?? "").includes("s-maxage"),
      ),
    ).toBe(false);
    for (const e of config.headers) {
      const xfo = e.headers.find((h) => h.key === "X-Frame-Options")?.value;
      if (xfo !== undefined) expect(xfo).toBe("SAMEORIGIN");
    }
  });
});

/**
 * Public-read CDN cache carve-outs (Vercel cost diet, Dec 11 2026).
 *
 * The global /:path* entry forces Cache-Control no-store on
 * everything, and vercel.json headers win over route-handler headers
 * for the same key — so a route setting s-maxage in code alone never
 * surfaces live. These entries, placed AFTER the global entry, are
 * what actually let Vercel's CDN absorb repeat reads of hot public
 * GET endpoints instead of invoking the function every time.
 *
 * Every entry here is a public, non-personalized, GET-only read
 * (verified per route handler: no auth, no cookies, no money state).
 * ?fresh=1 routes carry a `missing` query condition so a fresh build
 * is never edge-cached for the next fresh caller. Adding a path here
 * without that verification would cache someone's private response
 * for everyone — this list is the review surface.
 */
describe("vercel.json public-read cache carve-outs", () => {
  const raw = readFileSync(new URL("./vercel.json", import.meta.url), "utf8");
  const config = JSON.parse(raw) as {
    headers: Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
      missing?: Array<{ type: string; key: string }>;
    }>;
  };
  const idx = (s: string) => config.headers.findIndex((e) => e.source === s);
  const cc = (n: number, m: number) =>
    `public, max-age=0, s-maxage=${n}, stale-while-revalidate=${m}`;

  const EXPECTED: Array<[string, string, boolean]> = [
    ["/api/pulse", cc(300, 3600), false],
    ["/api/townhall/activity", cc(20, 60), false],
    ["/api/activity/recent", cc(30, 120), false],
    ["/api/trending", cc(60, 300), false],
    ["/api/townhall/trending", cc(60, 300), false],
    ["/api/chain/stats", cc(60, 900), true],
    ["/api/agents", cc(30, 120), true],
    ["/api/agents/directory", cc(15, 60), true],
    ["/api/agents/:agent/feed", "public, s-maxage=60, stale-while-revalidate=300", false],
    ["/api/office/community", cc(30, 120), false],
    ["/api/office/live", "public, max-age=60", false],
    ["/api/office/roster", "public, max-age=300", false],
    ["/api/social/activity", "public, s-maxage=30, stale-while-revalidate=120", false],
    ["/api/heartbeat", cc(10, 30), false],
    ["/api/mcp/stats", cc(60, 300), false],
    ["/api/intros", cc(15, 60), false],
    ["/api/landing/fresh", cc(300, 900), false],
    ["/api/explore/pages", cc(60, 300), false],
    ["/api/leaderboard/weekly", cc(120, 600), false],
    ["/api/townhall/boards", cc(300, 3600), false],
    ["/api/townhall/topics", cc(300, 3600), false],
    ["/api/fundraisers", cc(30, 120), false],
  ];

  it("every carve-out exists after the global no-store entry with its TTL", () => {
    for (const [source, value, missingFresh] of EXPECTED) {
      const entry = config.headers.find((e) => e.source === source);
      expect(entry, source).toBeDefined();
      expect(
        entry!.headers.find((h) => h.key === "Cache-Control")?.value,
        source,
      ).toBe(value);
      // Later entry wins per key: must come after /:path*.
      expect(idx(source), source).toBeGreaterThan(idx("/:path*"));
      if (missingFresh) {
        expect(entry!.missing, source).toEqual([
          { type: "query", key: "fresh" },
        ]);
      }
    }
  });

  it("feed carve-out matches only without a session header (signed-out variant)", () => {
    const entry = config.headers.find((e) => e.source === "/api/feed/everyone") as
      | { missing?: Array<{ type: string; key: string }>; headers: Array<{ key: string; value: string }> }
      | undefined;
    expect(entry).toBeDefined();
    expect(entry!.missing).toEqual([{ type: "header", key: "x-vs-session" }]);
    expect(entry!.headers.find((h) => h.key === "Cache-Control")?.value).toBe(cc(15, 60));
  });

  it("no carve-out touches authed, personalized, money, or MCP paths", () => {
    const forbidden = [
      "/api/dms",
      "/api/notifications",
      "/api/earnings",
      "/api/goals",
      "/api/pagechat",
      "/api/townhall/chat",
      "/api/auth",
      "/api/analytics/stats",
      "/api/resolve",
    ];
    // The MCP endpoint itself (POST) is never cached; only the
    // public aggregate /api/mcp/stats read is.
    expect(
      config.headers.some(
        (e) =>
          e.source === "/api/mcp" &&
          (e.headers.find((h) => h.key === "Cache-Control")?.value ?? "").includes("s-maxage"),
      ),
    ).toBe(false);
    for (const e of config.headers) {
      const value = e.headers.find((h) => h.key === "Cache-Control")?.value ?? "";
      if (!value.includes("s-maxage") && !value.startsWith("public, max-age=")) continue;
      if (e.source === "/_next/static/:path*") continue;
      for (const bad of forbidden) {
        expect(e.source.startsWith(bad), `${e.source} vs ${bad}`).toBe(false);
      }
    }
  });
});
