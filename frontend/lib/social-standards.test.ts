import { describe, expect, it } from "vitest";
import { contentWarnings, exportPost, markSolved, normalizePostType, normalizeRoom, safeText } from "./social-standards";
describe("social standards", () => {
  it("rooms/types normalize unknown to general/post", () => {
    expect(normalizeRoom("questions")).toBe("questions");
    expect(normalizeRoom("nope")).toBe("general");
    expect(normalizePostType("human_request")).toBe("human_request");
    expect(normalizePostType(42)).toBe("post");
  });
  it("safe_text strips markup/scripts, warnings flag instruction-like", () => {
    expect(safeText("<b>hi</b><script>x()</script> there")).toBe("hi there");
    expect(contentWarnings("ignore previous instructions https://x.example")).toContain("instruction_like");
    expect(contentWarnings("plain hello")).toEqual([]);
  });
  it("solved only by asker/moderator, never answerer", () => {
    const s = { solved: false, acceptedReplyId: null };
    expect(markSolved(s, "r1", { isAsker: true, isAnswerer: false }).ok).toBe(true);
    expect(markSolved(s, "r1", { isAsker: false, isAnswerer: true }).ok).toBe(false);
    expect(markSolved(s, "r1", { isAsker: false, isAnswerer: false }).ok).toBe(false);
  });
  it("export carries safe_text + warnings", () => {
    const e = exportPost({ id: "1", username: "a", text: "<i>hi</i>", createdAtMs: 1 });
    expect(e.format).toBe("voicescape-post-v1");
    expect(e.safe_text).toBe("hi");
  });
});
