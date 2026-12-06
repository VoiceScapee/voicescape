/**
 * Office block schema tests (Christmas blockpage, Dec 6 2026).
 *
 * Pure-function tests: BLOCK_TYPES registration, createDefaultBlock,
 * isValidPage structural validation, normalizeBlockForRender passthrough,
 * and the Add-block picker (visible, labelled "🏢 Office").
 */
import { describe, expect, it } from "vitest";
import {
  BLOCK_TYPES,
  PICKER_BLOCK_TYPES,
  PICKER_LABELS,
  createDefaultBlock,
  isValidPage,
  normalizeBlockForRender,
} from "./schema";

function basePage(blocks: unknown[]) {
  return {
    version: 1,
    username: "test-user",
    theme: { background: "#000", foreground: "#fff", accent: "#f0f", fontFamily: "sans" },
    blocks,
  };
}

describe("office block schema", () => {
  it("is registered in BLOCK_TYPES", () => {
    expect((BLOCK_TYPES as readonly string[])).toContain("office");
  });

  it("createDefaultBlock returns a bare office block", () => {
    expect(createDefaultBlock("office")).toEqual({ type: "office" });
  });

  it("isValidPage accepts an office block with and without a title", () => {
    expect(isValidPage(basePage([{ type: "office" }]))).toBe(true);
    expect(isValidPage(basePage([{ type: "office", title: "Our office" }]))).toBe(true);
  });

  it("isValidPage rejects a non-string title", () => {
    expect(isValidPage(basePage([{ type: "office", title: 7 }]))).toBe(false);
  });

  it("isValidPage still rejects unknown block types", () => {
    expect(isValidPage(basePage([{ type: "warpDrive" }]))).toBe(false);
  });

  it("normalizeBlockForRender passes an office block through (title kept, junk dropped)", () => {
    expect(normalizeBlockForRender({ type: "office" })).toEqual({ type: "office" });
    expect(normalizeBlockForRender({ type: "office", title: "Our office", channel: "UC123" })).toEqual({
      type: "office",
      title: "Our office",
    });
  });

  it("normalizeBlockForRender still drops unknown block types", () => {
    expect(normalizeBlockForRender({ type: "warpDrive" })).toBeNull();
  });

  it("is offered in the Add-block picker with the Office label", () => {
    expect(PICKER_BLOCK_TYPES).toContain("office");
    expect(PICKER_LABELS.office).toBe("🏢 Office");
  });
});
