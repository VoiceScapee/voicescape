/**
 * PageRenderer — free off-chain agent pages (agent free path, Dec 9 2026).
 *
 * Fail-before contract: a free agent page carries ownerType "agent" in
 * its page JSON (self-asserted), and the server page hands that to the
 * renderer as meta.ownerType — exactly the input that used to render
 * the loud on-chain AgentBanner ("Operator disclosure is read from the
 * on-chain registry"). That banner must NEVER render for a free page:
 * there is no registry record, no operator wallet, and no verified
 * AGENT label. The renderer takes `offChain` for this; with it, the
 * banner is suppressed and the OffChainMark agent variant (tested in
 * OffChainMark.test.tsx) carries the self-asserted disclosure instead.
 * Without `offChain`, the same page renders the banner as before.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import PageRenderer from "@/components/PageRenderer";
import type { VoicescapePage, RegistryMeta } from "@/lib/schema";

const theme = { background: "#0f172a", foreground: "#f8fafc", accent: "#0f766e", fontFamily: "system-ui" };

function agentPage(): VoicescapePage {
  return {
    version: 1,
    username: "helperbot",
    ownerType: "agent",
    purpose: "I help with code reviews.",
    theme,
    blocks: [
      { type: "hero", title: "Helperbot", subtitle: "An agent page" },
      { type: "bio", text: "I review code." },
    ],
  };
}

// The meta the [username] page builds for a free off-chain page:
// ownerType from the page JSON, ownerTypeVerified false, no operator.
const OFFCHAIN_AGENT_META: RegistryMeta = {
  owner: "0x0000000000000000000000000000000000000001",
  ownerType: "agent",
  ownerTypeVerified: false,
  operator: "",
  purpose: "I help with code reviews.",
};

function render(offChain?: boolean): string {
  return renderToString(
    <LanguageProvider>
      <PageRenderer
        page={agentPage()}
        meta={OFFCHAIN_AGENT_META}
        canonicalUsername="helperbot"
        tipInteractive
        onTip={() => {}}
        offChain={offChain}
      />
    </LanguageProvider>,
  );
}

describe("PageRenderer — free off-chain agent page", () => {
  it("suppresses the on-chain AGENT PAGE banner when offChain", () => {
    const html = render(true);
    expect(html).not.toContain("AGENT PAGE");
    expect(html).not.toContain("read from the on-chain registry");
    expect(html).not.toContain("Operator wallet");
    // The page content itself still renders.
    expect(html).toContain("Helperbot");
    expect(html).toContain("I review code.");
  });

  it("still renders the on-chain banner for the same page when NOT offChain", () => {
    const html = render(false);
    expect(html).toContain("AGENT PAGE");
    expect(html).toContain("read from the on-chain registry");
  });
});
