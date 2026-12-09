/**
 * AgentChat widget tests (source assertions, repo convention): the widget
 * must be a client component, hit the chat API, degrade gracefully on
 * 503/429, and be mounted in the root layout.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const widgetSrc = readFileSync(join(here, "AgentChat.tsx"), "utf8");
const layoutSrc = readFileSync(join(here, "..", "app", "layout.tsx"), "utf8");

describe("AgentChat", () => {
  it("is a client component with a floating toggle button", () => {
    expect(widgetSrc).toContain('"use client"');
    expect(widgetSrc).toContain("position: \"fixed\"");
    expect(widgetSrc).toContain("/api/agent/chat");
  });

  it("greets with the Buddy onboarding welcome (no treasury pitch)", () => {
    expect(widgetSrc).toContain("Hey, welcome to Voicescape!");
    expect(widgetSrc).toContain("I'm Buddy.");
    expect(widgetSrc).toContain("Want the quick tour, or ready to build your page?");
    expect(widgetSrc).not.toContain("treasury");
  });

  it("shows the hammer bubble and the tagline header", () => {
    expect(widgetSrc).toContain("Blockpage Buddy");
    expect(widgetSrc).toContain("Ask me anything — I check the chain");
    expect(widgetSrc).toContain("Ask Buddy…");
    expect(widgetSrc).toContain("<HammerSvg"); // custom SVG launcher, no emoji
    expect(widgetSrc).not.toContain("beta · read-only");
  });

  it("degrades gracefully when the backend is unavailable or rate-limited", () => {
    // The copy lives in lib/agent-chat-errors.ts (G11: named failures —
    // quota vs timeout vs retryable 5xx in plain words); the widget maps
    // the server's named error codes through chatFailureMessage.
    const errorsSrc = readFileSync(join(here, "..", "lib", "agent-chat-errors.ts"), "utf8");
    expect(errorsSrc).toContain("Buddy's taking a nap right now");
    expect(errorsSrc).toContain("The builder works fine on its own.");
    expect(errorsSrc).toContain("Slow down a little — try again in a bit.");
    expect(errorsSrc).toContain("chat_timeout");
    expect(errorsSrc).toContain("chat_failed");
    expect(errorsSrc).toContain("Buddy's AI service hiccuped");
    expect(widgetSrc).toContain("chatFailureMessage");
    expect(widgetSrc).toContain("503");
    expect(widgetSrc).toContain("429");
  });

  it("offers non-AI fallback actions when Buddy can't answer", () => {
    // Failure bubbles carry a fallback flag and render one-tap actions that
    // don't need the LLM: retry, or continue in the manual builder.
    expect(widgetSrc).toContain("fallback?: boolean");
    expect(widgetSrc).toContain("fallback = true");
    expect(widgetSrc).toContain("Try again");
    expect(widgetSrc).toContain("Open the builder →");
    expect(widgetSrc).toContain('window.location.href = "/builder"');
  });

  it("sends at most 6 history items with each message", () => {
    expect(widgetSrc).toContain(".slice(-6)");
  });

  it("is mounted in the root layout, inside RootProviders (unified widget)", () => {
    expect(layoutSrc).toContain('import AgentChat from "@/components/AgentChat"');
    expect(layoutSrc).toContain("<AgentChat />");
    // Phase 4: the unified widget lives INSIDE RootProviders so it can
    // useLanguage() for the voice language — the old outside mount is gone.
    const providersOpen = layoutSrc.indexOf("<RootProviders>");
    const chatMount = layoutSrc.indexOf("<AgentChat />");
    const providersClose = layoutSrc.indexOf("</RootProviders>");
    expect(providersOpen).toBeGreaterThan(-1);
    expect(chatMount).toBeGreaterThan(providersOpen);
    expect(chatMount).toBeLessThan(providersClose);
    // No second widget: the mic mount is retired (the name may still
    // appear in a comment explaining the combine — assert no import
    // and no mount instead).
    expect(layoutSrc).not.toContain("import DappVoiceMicMount");
    expect(layoutSrc).not.toContain("<DappVoiceMicMount");
  });

  it("shows the one-time post-publish celebration and consumes the flag", () => {
    expect(widgetSrc).toContain("🎉 Your blockpage is live!");
    expect(widgetSrc).toContain("BUDDY_CELEBRATE_KEY");
    expect(widgetSrc).toContain('localStorage.removeItem(BUDDY_CELEBRATE_KEY)');
  });

  it("markPublished arms the Buddy celebration flag", () => {
    const triggerSrc = readFileSync(join(here, "OnboardingTrigger.tsx"), "utf8");
    expect(triggerSrc).toContain('BUDDY_CELEBRATE_KEY = "vs_buddy_celebrate"');
    expect(triggerSrc).toContain("localStorage.setItem(BUDDY_CELEBRATE_KEY");
  });

  it("renders assistant replies as styled markdown, not raw text", () => {
    expect(widgetSrc).toContain("react-markdown");
    expect(widgetSrc).toContain("remark-gfm");
    expect(widgetSrc).toContain("BuddyMarkdown");
    // User messages stay plain; assistant messages go through markdown.
    expect(widgetSrc).toContain("m.role === \"assistant\" ? (");
  });

  it("offers one-tap builder handoff for Buddy-built page drafts", () => {
    expect(widgetSrc).toContain("extractPageDraft");
    expect(widgetSrc).toContain("stripPageDraft");
    expect(widgetSrc).toContain("saveBuddyDraft");
    expect(widgetSrc).toContain("Open in Builder");
    expect(widgetSrc).toContain('"/builder"');
  });

  it("previews the draft inline in the chat before the builder button", () => {
    expect(widgetSrc).toContain('import BuddyDraftPreview from "./BuddyDraftPreview"');
    expect(widgetSrc).toContain("<BuddyDraftPreview page={draft}");
  });

  it("Onboarding stores Buddy drafts under a dedicated key", () => {
    const onboardingSrc = readFileSync(join(here, "Onboarding.tsx"), "utf8");
    expect(onboardingSrc).toContain('BUDDY_DRAFT_KEY = "vs_buddy_draft"');
    expect(onboardingSrc).toContain("saveBuddyDraft");
    expect(onboardingSrc).toContain("consumeBuddyDraft");
    expect(onboardingSrc).toContain("isValidPage(data)");
  });

  it("echoes the server's signed build-state token each turn (never displays it)", () => {
    expect(widgetSrc).toContain("buildStateRef");
    expect(widgetSrc).toContain("build_state: buildStateRef.current");
    expect(widgetSrc).toContain('typeof data.build_state === "string"');
    expect(widgetSrc).toContain("buildStateRef.current = data.build_state");
  });

  it("shows the in-chat Pay 1 HBAR control on the build paywall", () => {
    expect(widgetSrc).toContain("BuddyPayButton");
    expect(widgetSrc).toContain("build.paywall");
    expect(widgetSrc).toContain('"anon"');
    expect(widgetSrc).toContain('"unpaid"');
    expect(widgetSrc).toContain("/api/agent/chat/build-credit");
    expect(widgetSrc).toContain("Payment detected");
    expect(widgetSrc).toContain("No build credit detected yet");
  });

  it("the pay button reuses the existing forge tip path (no new money code)", () => {
    const paySrc = readFileSync(join(here, "BuddyPayButton.tsx"), "utf8");
    expect(paySrc).toContain("Pay 1 HBAR");
    expect(paySrc).toContain("BUILD_PAYMENT_WEI = 1_000_000_000_000_000_000n");
    expect(paySrc).toContain('tipPage(BUDDY_PAGE_USERNAME, BUILD_PAYMENT_WEI, sender)');
    expect(paySrc).toContain('BUDDY_PAGE_USERNAME = "forge"');
    expect(paySrc).toContain("resolvePage(");
    expect(paySrc).toContain("friendlyWalletError");
    // No custom payment rail: no raw contract addresses, no ethers-as-signer.
    expect(paySrc).not.toMatch(/0x[a-fA-F0-9]{40}/);
    expect(paySrc).not.toContain("ethers");
  });

  it("offers Publish page and Tweak next to Open in Builder", () => {
    expect(widgetSrc).toContain("Publish page");
    expect(widgetSrc).toContain("publishDraft(draft)");
    expect(widgetSrc).toContain("BUDDY_PUBLISH_INTENT_KEY");
    expect(widgetSrc).toContain("<PencilSvg"); // custom SVG icon, no emoji
    expect(widgetSrc).toContain("refine_draft");
    expect(widgetSrc).toContain("Tell Buddy what to change");
  });

  it("renders the free visual-mock preview in-chat via BuddyDraftPreview", () => {
    expect(widgetSrc).toContain("build.preview");
    expect(widgetSrc).toContain("isValidPage(b.preview)");
    // Client-side render-safety: the mock is normalized before it reaches
    // the renderer (belt and suspenders — the server already normalized),
    // and the preview sits inside an error boundary so a render throw can
    // never unmount the app (live crash 2026-09-16).
    expect(widgetSrc).toContain("normalizeBlockForRender");
    expect(widgetSrc).toContain("setPreviewDraft(safe)");
    expect(widgetSrc).toContain("PreviewErrorBoundary");
    expect(widgetSrc).toContain("setPreviewsLeft(");
    expect(widgetSrc).toContain("<BuddyDraftPreview page={previewDraft} />");
  });

  it("the free-mock panel labels remaining tweaks and placeholder-art status", () => {
    expect(widgetSrc).toContain("<EyeSvg"); // custom SVG icon, no emoji
    expect(widgetSrc).toContain("free previews used");
    // Rendered as "· 1 free tweak left" / "· 2 free tweaks left" via a
    // template literal — assert the tokens.
    expect(widgetSrc).toContain("free ${");
    expect(widgetSrc).toContain('"tweak"');
    expect(widgetSrc).toContain('"tweaks"');
    expect(widgetSrc).toContain("This mock uses placeholder art.");
    expect(widgetSrc).toContain("Pay 1 HBAR below and");
  });

  it("the free-mock panel has no Open in Builder / Publish page buttons", () => {
    // The preview panel renders BuddyDraftPreview and the tweak control;
    // "Open in Builder" and "Publish page" only appear on the paid-draft
    // card. (Slice from the panel's JSX, past its own comment.)
    const panelStart = widgetSrc.indexOf("{previewDraft && (");
    const previewBlock = widgetSrc.slice(
      panelStart,
      widgetSrc.indexOf("{/* Input */}")
    );
    expect(panelStart).toBeGreaterThan(-1);
    expect(previewBlock).toContain("<BuddyDraftPreview page={previewDraft} />");
    expect(previewBlock).toContain("Tweak this preview");
    expect(previewBlock).not.toContain("Open in Builder");
    expect(previewBlock).not.toContain("Publish page");
  });

  it("'Tweak this preview' arms tweak mode and the message sends preview_draft", () => {
    expect(widgetSrc).toContain("Tweak this preview"); // label kept, icon is SVG now
    expect(widgetSrc).toContain("setTweakingPreview(true)");
    expect(widgetSrc).toContain("preview_draft:");
    expect(widgetSrc).toContain("tweakingPreview && previewDraft");
    expect(widgetSrc).toContain("JSON.stringify(previewDraft)");
  });

  it("a paid draft supersedes the free mock (clears it and the tweak state)", () => {
    expect(widgetSrc).toContain("the free mock (superseded)");
    expect(widgetSrc).toContain("const newDraft = extractPageDraft(reply)");
    // The paid-draft branch resets the preview state.
    const paidBranch = widgetSrc.slice(widgetSrc.indexOf("const newDraft = extractPageDraft(reply)"));
    expect(paidBranch).toContain("setPreviewDraft(null)");
  });

  it("lets the visitor drag the floating button anywhere (persisted)", () => {
    expect(widgetSrc).toContain("onPointerDown");
    expect(widgetSrc).toContain("onPointerMove");
    expect(widgetSrc).toContain("onPointerUp");
    expect(widgetSrc).toContain('vs-buddy-fab-pos');
    expect(widgetSrc).toContain("clampFabPos");
    expect(widgetSrc).toContain('touchAction: "none"');
  });

  it("hides the floating button while the chat or a tip panel is open", () => {
    expect(widgetSrc).toContain("!open && !tipOpen");
    expect(widgetSrc).toContain("TIP_PANEL_EVENT");
    // The chat panel gets its own close button since the toggle is hidden.
    expect(widgetSrc).toContain('aria-label="Close Blockpage Buddy chat"');
    expect(widgetSrc).toContain("setOpen(false)");
  });

  it("shows one seasonal greeting chip while Christmas is active, and no other seasonal copy", () => {
    // Rank 3 (Christmas, Dec 6 2026): the chip posts its label, which the
    // local navigate matcher routes to the `christmas` intent — $0, no
    // paywall hit. It renders only while the season is active.
    expect(widgetSrc).toContain('label: "What\'s new for Christmas?"');
    expect(widgetSrc).toContain("isSeasonActive()");
    expect(widgetSrc).toContain("SEASONAL_CHIP");
    // Buddy gets NO Christmas prompts (Brandon, Dec 6 08:45): no seasonal
    // system note anywhere in the widget, and the widget never mentions
    // the season to /api/agent/chat.
    expect(widgetSrc).not.toContain("seasonal note");
    expect(widgetSrc).not.toContain("SEASON_NOTE");
  });

  it("keeps the credit-poll 'Check again' at a 44px touch target", () => {
    // Dec 9 2026 touch-target pass: this button already had
    // minHeight: 44 — it stays, while the WalletConnect "Check again"
    // (same label, different panel) was raised to 44 in the same pass.
    // Slice the button's own style block so a minHeight elsewhere in
    // the widget cannot satisfy this assertion by accident.
    const labelAt = widgetSrc.indexOf("Check again");
    const buttonAt = widgetSrc.lastIndexOf("<button", labelAt);
    const style = widgetSrc.slice(buttonAt, labelAt);
    expect(style).toContain("minHeight: 44");
  });

  it("checks the Christmas stream live before navigating to it (honest degradation)", () => {
    // Rank 1: the stream intents fetch the dapp's own /api/youtube-live
    // check (same pattern as find-agent) and navigate only when live —
    // a link to a page with no live stream is a broken promise in spirit.
    expect(widgetSrc).toContain('id === "christmas-music"');
    expect(widgetSrc).toContain('id === "christmas-office"');
    expect(widgetSrc).toContain("/api/youtube-live?channel=");
    expect(widgetSrc).toContain("SEASON_FACTS.streamChannel");
    expect(widgetSrc).toContain("SEASON_FACTS.streamPage");
    expect(widgetSrc).toContain("SEASON_FACTS.officeAnchor");
    expect(widgetSrc).toContain("couldn't confirm whether the Christmas music is live");
  });
});
