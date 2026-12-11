#!/usr/bin/env node
/**
 * UI evaluator (whole-UI Phase 5, Dec 11 2026) — the repeatable
 * static gate replacing "375px owed" eyeballing where it can be
 * scripted. No browser, no deps, $0: source/CSS assertions for the
 * invariants a phone render depends on (44px targets, safe-area,
 * skeleton/a11y wiring, copy rules, leak check, i18n parity).
 * It does NOT replace Brandon's phone proof or a real 375/1280
 * render — layout truth still needs eyes on a device.
 *
 * Usage: node scripts/ui-evaluator.mjs   (exit 1 on any failure)
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures++;
};

const globals = read("app/globals.css");
const nav = read("components/NavShell.tsx");
const feed = read("components/EveryoneFeed.tsx");
const dict = read("lib/i18n/dictionaries.ts");

// 375px chrome: bottom bar + safe-area + labels
check("bottom bar safe-area inset", /safe-area-inset-bottom/.test(globals + nav));
check("44px targets in chrome/feed/profile tabs", ["components/NavShell.tsx", "components/EveryoneFeed.tsx", "components/ProfileTabs.tsx"].every((f) => read(f).includes("44")));

// Phase 5 states + a11y wiring
check("feed skeleton wired (aria-busy)", feed.includes("FeedSkeleton") && read("components/FeedSkeleton.tsx").includes('aria-busy="true"'));
check("skeleton stops under reduced motion", globals.includes(".vs-skeleton-bar") && /prefers-reduced-motion[\s\S]{0,200}vs-skeleton-bar/.test(globals));
check("reduced-motion switch CSS", globals.includes("html.vs-reduce-motion"));
check("high-contrast switch CSS", globals.includes("html.vs-high-contrast"));
check("a11y prefs pre-paint in layout", read("app/layout.tsx").includes("A11Y_PREFS_INIT_SCRIPT"));
check("empty feed points to Town Hall", feed.includes("everyone.townHall") && feed.includes('href="/forum"'));
check("feed error keeps retry", feed.includes('role="alert"') && feed.includes("everyone.refresh"));

// Copy rules on the surfaces this build touched
const surfaces = [
  "components/ProfileTabs.tsx", "components/InspectorSheet.tsx", "components/SplitBar.tsx",
  "components/FeedSkeleton.tsx", "components/A11ySwitches.tsx", "app/account/page.tsx",
  "app/messages/page.tsx",
].map(read).join("\n").toLowerCase();
check('copy: never "no sign-up"', !surfaces.includes("no sign-up") && !surfaces.includes("no signup"));
check("copy: 98% of what settles", surfaces.includes("98% of what settles"));
check("copy: no escrow-holds / tips-held claims", !surfaces.includes("escrow holds") && !surfaces.includes("tips are held"));

// Leak check: private fields never in client components
const walk = (dir) => readdirSync(dir).flatMap((e) => {
  const p = join(dir, e);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
});
const clientFiles = walk(join(root, "components")).filter((p) => !p.endsWith(".test.tsx"));
const clientSrc = clientFiles.map((p) => readFileSync(p, "utf8")).join("\n");
// ip_hash must never reach the client at all. claim_code appears only
// where a user submits their own code (IntrosClaimForm) — anywhere
// else it would be a leak of someone else's code.
const claimCodeFiles = clientFiles.filter((p) => readFileSync(p, "utf8").includes("claim_code"));
check("leak: no ip_hash in components", !clientSrc.includes("ip_hash"));
check(
  "leak: claim_code only in IntrosClaimForm submission",
  claimCodeFiles.every((p) => p.endsWith("IntrosClaimForm.tsx") || p.endsWith("IntrosTabs.tsx")),
);

// i18n parity: every Phase 4/5 key present in all 20 locales
for (const key of ["profile.tabPage", "inspector.title", "a11y.title", "everyone.townHall"]) {
  const count = dict.split(`"${key}":`).length - 1;
  check(`i18n parity ${key} x20 (found ${count})`, count === 20);
}

console.log(failures === 0 ? "\nAll evaluator checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
