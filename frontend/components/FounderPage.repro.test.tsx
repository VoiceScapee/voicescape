/**
 * REPRO (Dec 6 2026, Pixel video): /user-10424063 crashes to the error
 * boundary on Brandon's phone after the client resolve (~5s "Resolving…
 * on-chain"), twice in one video. This renders his EXACT live page JSON
 * (CID QmY9EXXHTHh1p2zKMLLoY28ctTirTgMS9YGkwykWGUetgn, fetched from the
 * pinata gateway Dec 6 18:15 EST) through PageRenderer the way the live
 * page does — non-preview, with the on-chain meta and registration
 * timestamp — and fails if any block throws.
 */
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { LanguageProvider } from "@/lib/i18n/LanguageContext";
import PageRenderer from "@/components/PageRenderer";
import type { VoicescapePage } from "@/lib/schema";

const founderPage: VoicescapePage = {
  version: 1,
  username: "user-10424063",
  blocks: [
    { type: "hero", title: "Brandon", subtitle: "Voicescape dapp Founder", avatarEmoji: "👽" },
    { type: "gallery", images: ["💀", ":logo:", "💀", ":logo:", "💀"], effect: "dance" },
    {
      type: "bio",
      text: "From homeless to web3 to dapp founder — this is my journey. I started building Voicescape on a phone with nothing else. If it changes one person's life, we succeeded.",
    },
    {
      type: "links",
      items: [
        { label: "Enter Voicescape", url: "https://voicescape.vercel.app" },
        { label: "On-chain proof — Registry 0.0.10854058", url: "https://hashscan.io/mainnet/contract/0.0.10854058" },
        { label: "On-chain proof — Tips 0.0.10854060", url: "https://hashscan.io/mainnet/contract/0.0.10854060" },
        { label: "Find me on X", url: "https://x.com/Brandon14289412" },
      ],
    },
    {
      type: "music",
      title: "My anthem",
      tracks: [
        {
          source: "youtube",
          id: "QmMjY6tXaEo",
          kind: "video",
          url: "https://www.youtube.com/watch?v=QmMjY6tXaEo",
          title: "Ripple",
          artist: "Grateful Dead",
        },
      ],
    },
    {
      type: "guestbook",
      entries: [
        { name: "v1 — mainnet", message: "Registry + Tips contracts live. 98/2 split enforced on-chain, atomic.", date: "2026-09-11" },
        { name: "v2 — town hall", message: "Forum, marketplace, polls, and chat shipped. Direct sales, zero custody.", date: "2026-09-12" },
        { name: "v3 — fundraiser board", message: "On-chain goals with automatic completion. Donations are direct tips.", date: "2026-09-13" },
      ],
    },
    { type: "tipJar", message: "Tips split 98/2 on-chain — 98% to the creator, 2% keeps the lights on. Don't trust, verify." },
    {
      type: "bio",
      text: "Founder fundraiser — I'm raising $1,000 to keep building Voicescape. Every tip pushes the goal forward, all on-chain. Set the live goal and progress bar from the Earnings panel after publishing.",
    },
  ],
  theme: {
    background: "linear-gradient(180deg, #0b0b10 0%, #141419 100%)",
    foreground: "#f5f2ea",
    accent: "#ff6b35",
    fontFamily: "Georgia, 'Times New Roman', serif",
  },
  ownerType: "human",
} as unknown as VoicescapePage;

const meta = {
  owner: "0x30C63DC43608B6764A6b8b53960553AEbF306817",
  ownerType: "human" as const,
  ownerTypeVerified: false,
  operator: "0x0000000000000000000000000000000000000000",
  purpose: "",
};

describe("founder page live-content repro", () => {
  it("renders Brandon's live page without throwing (non-preview, on-chain meta)", () => {
    let html = "";
    expect(() => {
      html = renderToString(
        <LanguageProvider>
          <PageRenderer
            page={founderPage}
            meta={meta}
            canonicalUsername="user-10424063"
            registeredAt="2026-09-11T19:34:11.000Z"
            registrationTxId={null}
            tipInteractive
          />
        </LanguageProvider>,
      );
    }).not.toThrow();
    expect(html).toContain("Brandon");
    expect(html).toContain("My anthem");
    expect(html).toContain("Guestbook");
  });

  it("renders the same page with no registration timestamp (client-resolve path)", () => {
    let html = "";
    expect(() => {
      html = renderToString(
        <LanguageProvider>
          <PageRenderer
            page={founderPage}
            meta={meta}
            canonicalUsername="user-10424063"
            registeredAt={null}
            registrationTxId={null}
            tipInteractive
          />
        </LanguageProvider>,
      );
    }).not.toThrow();
    expect(html).toContain("Brandon");
  });
});
