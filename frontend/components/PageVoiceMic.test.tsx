/**
 * Unified-widget voice test (nav simplification Phase 4, Dec 5 2026).
 *
 * The mic widget and the Buddy widget are ONE widget now: the old
 * PageVoiceMic (docked in-flow) and DappVoiceMicMount are deleted, and
 * voice is an input mode inside AgentChat's panel. What this file pins
 * down (renderToString — the repo's vitest is node-only, no jsdom):
 *
 * - ONE floating entry point: the panel is closed by default, the FAB
 *   is the only button on screen, and there is no second mic mount
 *   anywhere (root layout has no DappVoiceMicMount; blockpages mount
 *   no PageVoiceMic).
 * - The panel carries a mic button with the live transcript line and
 *   speaks replies only for voice-originated messages.
 * - Navigate intents run locally (matchNavigateIntent) from voice AND
 *   typed text; page questions on a blockpage go to /api/page-voice
 *   with the page username.
 * - The widget gates itself off Town Hall routes, /embed, /admin,
 *   /alexa-demo, and short links (the mic's exclusions now apply to
 *   the one widget).
 * The live 375px check (one button, panel fits and scrolls, typed
 * navigate lands on /explore) runs in a real browser against the built
 * page — see the report.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => "/",
}));

import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import AgentChat, { pageChipsFor } from "@/components/AgentChat";

const here = dirname(fileURLToPath(import.meta.url));
const widgetSrc = readFileSync(join(here, "AgentChat.tsx"), "utf8");
const layoutSrc = readFileSync(join(here, "..", "app", "layout.tsx"), "utf8");
const blockpageSrc = readFileSync(
  join(here, "..", "app", "[username]", "BlockpageClient.tsx"),
  "utf8",
);
const voiceHookSrc = readFileSync(join(here, "useVoiceInput.ts"), "utf8");

describe("Unified widget — one floating entry point", () => {
  it("renders the FAB only when closed — no panel, no second mic", () => {
    const html = renderToString(
      <LanguageProvider>
        <AgentChat />
      </LanguageProvider>,
    );
    expect(html).toContain("Open Blockpage Buddy chat");
    // Panel closed by default: no input, no mic button, no transcript.
    expect(html).not.toContain("Speak to Buddy");
    expect(html).not.toContain("Message Blockpage Buddy");
    // The old dock is gone with the combine.
    expect(html).not.toContain("pv-mic-dock");
    expect(html).not.toContain("pv-mic-btn");
  });

  it("has no second mic mount anywhere", () => {
    // No import and no mount of the retired mic (the names may still
    // appear in comments explaining the combine).
    expect(layoutSrc).not.toContain("import DappVoiceMicMount");
    expect(layoutSrc).not.toContain("<DappVoiceMicMount");
    expect(layoutSrc).not.toContain("import PageVoiceMic");
    expect(layoutSrc).not.toContain("<PageVoiceMic");
    expect(blockpageSrc).not.toContain("import PageVoiceMic");
    expect(blockpageSrc).not.toContain("<PageVoiceMic");
    expect(blockpageSrc).not.toContain("import DappVoiceMicMount");
    expect(blockpageSrc).not.toContain("<DappVoiceMicMount");
  });
});

describe("Unified widget — voice is an input mode in the panel", () => {
  it("has a mic button in the input row with a live transcript line", () => {
    expect(widgetSrc).toContain('"Speak to Buddy"');
    expect(widgetSrc).toContain('"Stop listening"');
    expect(widgetSrc).toContain("voice.transcript");
    expect(widgetSrc).toContain("Listening…");
    expect(widgetSrc).toContain("voice.voiceError");
    // The spoken answer lands in the thread as Buddy's reply.
    expect(widgetSrc).toContain("voice.speak");
  });

  it("speaks replies only for voice-originated messages", () => {
    expect(widgetSrc).toContain("viaVoice");
    expect(widgetSrc).toContain("if (viaVoice && !failed) void voice.speak(reply)");
  });

  it("the voice engine is the Web Speech hook (no dependency, $0)", () => {
    expect(voiceHookSrc).toContain("SpeechRecognition");
    expect(voiceHookSrc).toContain("interimResults");
    expect(voiceHookSrc).toContain("resolveVoice");
    expect(voiceHookSrc).toContain("speechSynthesis");
    // The voice language follows the app language.
    expect(widgetSrc).toContain("useVoiceInput({");
    expect(widgetSrc).toContain("useLanguage()");
  });

  it("page questions on a blockpage go to /api/page-voice with the username", () => {
    expect(widgetSrc).toContain('fetch("/api/page-voice"');
    expect(widgetSrc).toContain("username: pageUsername");
    expect(widgetSrc).toContain("isBlockpageRoute(pathname)");
    // Page actions run client-side (scroll, tip, builder AI, navigate).
    expect(widgetSrc).toContain("runPageVoiceAction");
    expect(widgetSrc).toContain("data-pv-block");
  });

  it("navigate intents run locally from voice AND typed text", () => {
    expect(widgetSrc).toContain("matchNavigateIntent(text)");
    expect(widgetSrc).toContain("handleNavigateIntent");
    expect(widgetSrc).toContain("find an agent");
    expect(widgetSrc).toContain("/api/agents/search");
    expect(widgetSrc).toContain("/explore?q=");
  });
});

describe("Unified widget — page chips from the rendered blocks", () => {
  it("derives chips from the block types actually on the page, max 4, in order", () => {
    expect(pageChipsFor(new Set(["bio", "tipJar", "links"]))).toEqual([
      "Tell me about this page",
      "What links do you have?",
      "How do tips work?",
    ]);
    expect(
      pageChipsFor(new Set(["music", "livestream", "bio", "gallery", "links", "booking", "tipJar"])),
    ).toHaveLength(4);
    expect(pageChipsFor(new Set())).toEqual([]);
    // Unknown block types never produce a chip.
    expect(pageChipsFor(new Set(["unknown-block"]))).toEqual([]);
  });
});

describe("Unified widget — path gating", () => {
  it("never mounts on Town Hall routes, /embed, /admin, /alexa-demo, or short links", () => {
    expect(widgetSrc).toContain("widgetVisibleOn(pathname)");
    expect(widgetSrc).toContain('"/embed"');
    expect(widgetSrc).toContain('"/admin"');
    expect(widgetSrc).toContain('"/alexa-demo"');
    expect(widgetSrc).toContain('"/c/"');
    expect(widgetSrc).toContain("TOWNHALL_FIRST_SEGMENTS");
    expect(widgetSrc).toContain('"forum"');
    expect(widgetSrc).toContain('"chat"');
    // The iframe guard survives the combine.
    expect(widgetSrc).toContain("window.self !== window.top");
  });

  it("stays mounted on /builder — the 'Ask Buddy' banner handoff lives there", () => {
    expect(widgetSrc).toContain("vs-open-buddy");
    expect(widgetSrc).toContain('"Build with me"');
  });
});
