/**
 * OfficeEmbedLazy regression tests (source assertions, repo pattern).
 *
 * CLS (Dec 9 2026 human polish): the office stage's minHeight only
 * exists after the client import mounts, and the dynamic `loading`
 * renders nothing — the wrapper must reserve the stage's minimum
 * height before mount so the page below it never jumps.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const lazySrc = readFileSync(join(here, "OfficeEmbedLazy.tsx"), "utf8");
const embedSrc = readFileSync(join(here, "OfficeEmbed.tsx"), "utf8");

describe("OfficeEmbedLazy — height reserved before mount", () => {
  it("wraps the lazy embed in a min-height reservation", () => {
    expect(lazySrc).toContain("minHeight: OFFICE_STAGE_MIN_HEIGHT");
    expect(lazySrc).toContain("OFFICE_STAGE_MIN_HEIGHT = 460");
  });

  it("the reservation matches the stage's own minimum height", () => {
    expect(embedSrc).toContain("minHeight: 460");
  });

  it("still loads client-only, with no placeholder of its own", () => {
    expect(lazySrc).toContain("ssr: false");
    expect(lazySrc).toContain("loading: () => null");
  });
});
