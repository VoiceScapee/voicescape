/**
 * Comments load-timeout regression tests (source assertions, repo
 * pattern).
 *
 * Dec 9 2026 human polish: live /danny and /forge could sit on
 * "Loading comments…" forever when the read hung — the error/empty
 * states already in the components could never render. Both read
 * paths now time out at 15s so the error state (with retry) surfaces.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const guestSrc = readFileSync(join(here, "GuestComments.tsx"), "utf8");
const townhallSrc = readFileSync(join(here, "..", "lib", "townhall.ts"), "utf8");
const wallSrc = readFileSync(join(here, "townhall", "CommentWall.tsx"), "utf8");

describe("comments — hung reads time out so the error state can render", () => {
  it("GuestComments (/forge path) caps its read at 15s", () => {
    expect(guestSrc).toContain("AbortSignal.timeout(15_000)");
    // The error + empty states the timeout makes reachable.
    expect(guestSrc).toContain("Couldn&apos;t load comments:");
    expect(guestSrc).toContain("Be the first to say hi.");
  });

  it("Town Hall getJson (CommentWall on /danny) caps its read at 15s", () => {
    expect(townhallSrc).toContain("AbortSignal.timeout(15_000)");
    expect(wallSrc).toContain("Couldn&apos;t load comments:");
    expect(wallSrc).toContain("No comments yet — be the first.");
  });
});
