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
    for (const e of config.headers) {
      const xfo = e.headers.find((h) => h.key === "X-Frame-Options")?.value;
      if (xfo !== undefined) expect(xfo).toBe("SAMEORIGIN");
    }
  });
});
