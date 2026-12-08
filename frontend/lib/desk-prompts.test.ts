import { describe, expect, it } from "vitest";
import {
  DESK_PROMPT_CHIPS,
  submitDeskPrompt,
  type PromptDocument,
} from "./desk-prompts";

/**
 * Desk example-prompt chips: a tap fills the ask box and submits through
 * the exact same path as a typed question (set #ns-input, click
 * #ns-send). The submit helper is tested against a stub document — no
 * browser, no runtime boot.
 */
function stubDoc(): {
  doc: PromptDocument;
  input: { value: string; clicked: boolean };
  send: { clicked: boolean };
} {
  const input = {
    value: "",
    clicked: false,
    focused: false,
    click() {
      this.clicked = true;
    },
    focus() {
      this.focused = true;
    },
    dispatchEvent() {},
  };
  const send = {
    clicked: false,
    click() {
      this.clicked = true;
    },
  };
  const doc: PromptDocument = {
    querySelector(selector: string) {
      if (selector === "#ns-input") return input;
      if (selector === "#ns-send") return send;
      return null;
    },
  };
  return { doc, input, send };
}

describe("DESK_PROMPT_CHIPS", () => {
  it("is the five questions verified live against the no-key desk", () => {
    expect(DESK_PROMPT_CHIPS).toEqual([
      "Show me the most recent tip and verify it",
      "Check whether a site follows the MVP Profile",
      "How do I claim a username?",
      "Who is in the directory?",
      "What is danny's trust score?",
    ]);
  });
});

describe("submitDeskPrompt", () => {
  it("fills the ask box and clicks send through the runtime's own path", async () => {
    const { doc, input, send } = stubDoc();
    await expect(
      submitDeskPrompt("What is danny's trust score?", doc),
    ).resolves.toBe(true);
    expect(input.value).toBe("What is danny's trust score?");
    expect(send.clicked).toBe(true);
  });

  it("resolves false when the ask box never appears", async () => {
    const empty: PromptDocument = { querySelector: () => null };
    await expect(submitDeskPrompt("hello?", empty, 300)).resolves.toBe(false);
  });
});
