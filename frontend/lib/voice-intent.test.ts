/**
 * Page voice mic — deterministic intent router tests.
 *
 * The router is the $0 core of /api/page-voice: it must match intents in
 * en/es, must NEVER offer an intent whose blocks don't exist on the page,
 * and the capability fallback must only list real blocks.
 */
import { describe, expect, it } from "vitest";
import {
  capabilityReply,
  dappCapabilityReply,
  extractFindAgentQuery,
  matchDappIntent,
  matchIntent,
  matchNavigateIntent,
  resolveLang,
  t,
  truncateSentence,
} from "./voice-intent";

const FULL = new Set(["hero", "bio", "music", "livestream", "tipJar", "links", "gallery", "booking"]);
const BARE = new Set(["hero", "bio"]);

describe("matchIntent", () => {
  it("matches music in English and Spanish", () => {
    expect(matchIntent("play their music", FULL)?.id).toBe("music");
    expect(matchIntent("pon su música", FULL)?.id).toBe("music");
    expect(matchIntent("show me the songs", FULL)?.id).toBe("music");
  });

  it("matches livestream and prefers it over music for 'música en vivo'", () => {
    expect(matchIntent("are they live?", FULL)?.id).toBe("livestream");
    expect(matchIntent("¿están en vivo?", FULL)?.id).toBe("livestream");
    expect(matchIntent("quiero ver la música en vivo", FULL)?.id).toBe("livestream");
  });

  it("catches 'play the Christmas music' as livestream once the anthem is gone", () => {
    // Dec 6 2026: the Christmas blockpage build removes the "My anthem"
    // music block, so the music intent can no longer match on Brandon's
    // page — the livestream intent must catch the Christmas-music phrase
    // deterministically instead of falling to the AI fallback.
    const noMusic = new Set(["hero", "bio", "livestream", "tipJar"]);
    expect(matchIntent("play the Christmas music", noMusic)?.id).toBe("livestream");
    expect(matchIntent("pon música navideña", noMusic)?.id).toBe("livestream");
  });

  it("matches tip, bio, gallery, links, booking in both languages", () => {
    expect(matchIntent("leave a tip", FULL)?.id).toBe("tip");
    expect(matchIntent("quiero dar propina", FULL)?.id).toBe("tip");
    expect(matchIntent("tell me their story", FULL)?.id).toBe("bio");
    expect(matchIntent("cuéntame su historia", FULL)?.id).toBe("bio");
    expect(matchIntent("show photos", FULL)?.id).toBe("gallery");
    expect(matchIntent("ver fotos", FULL)?.id).toBe("gallery");
    expect(matchIntent("their links", FULL)?.id).toBe("links");
    expect(matchIntent("sus enlaces", FULL)?.id).toBe("links");
    expect(matchIntent("book them", FULL)?.id).toBe("booking");
    expect(matchIntent("quiero reservar", FULL)?.id).toBe("booking");
  });

  it("never matches an intent whose blocks are missing", () => {
    expect(matchIntent("play their music", BARE)).toBeNull();
    expect(matchIntent("leave a tip", BARE)).toBeNull();
    expect(matchIntent("are they live?", BARE)).toBeNull();
    // bio intent works on the bare page
    expect(matchIntent("their story", BARE)?.id).toBe("bio");
  });

  it("returns null for gibberish", () => {
    expect(matchIntent("blorpt zzz quux", FULL)).toBeNull();
    expect(matchIntent("", FULL)).toBeNull();
  });

  it("socials blocks satisfy the links intent", () => {
    expect(matchIntent("their links", new Set(["socials"]))?.id).toBe("links");
  });
});

describe("resolveLang", () => {
  it("accepts valid codes and falls back sanely", () => {
    expect(resolveLang("es", undefined)).toBe("es");
    expect(resolveLang("xx", undefined)).toBe("en");
    expect(resolveLang(undefined, "es-ES")).toBe("es");
    expect(resolveLang(undefined, "fr-FR")).toBe("fr");
    expect(resolveLang(undefined, "xx")).toBe("en");
    expect(resolveLang(undefined, undefined)).toBe("en");
    expect(resolveLang("", "")).toBe("en");
  });
});

describe("capabilityReply", () => {
  it("lists only blocks the page actually has", () => {
    const { speak } = capabilityReply(FULL, "en");
    expect(speak).toContain("play their music");
    expect(speak).toContain("open the tip box");
    const bare = capabilityReply(BARE, "en");
    expect(bare.speak).toContain("hear their story");
    expect(bare.speak).not.toContain("play their music");
    expect(bare.speak).not.toContain("tip box");
  });

  it("folds hero into the story capability and socials into links", () => {
    const { speak } = capabilityReply(new Set(["hero", "socials"]), "en");
    expect(speak).toContain("hear their story");
    expect(speak).toContain("see their links");
  });

  it("localizes to Spanish", () => {
    const { speak } = capabilityReply(new Set(["music", "tipJar"]), "es");
    expect(speak).toContain("escuchar su música");
    expect(speak).toContain("abrir la caja de propinas");
    expect(speak).toContain(" o ");
  });
});

describe("matchDappIntent", () => {
  it("matches all seven dapp intents in English", () => {
    expect(matchDappIntent("what is voicescape?")?.id).toBe("what-is");
    expect(matchDappIntent("how do I build a page?")?.id).toBe("how-build");
    expect(matchDappIntent("how do tips work?")?.id).toBe("tips");
    expect(matchDappIntent("tell me about AI agents")?.id).toBe("agents");
    expect(matchDappIntent("I want to hire an agent")?.id).toBe("hire");
    expect(matchDappIntent("how much does it cost?")?.id).toBe("cost");
    expect(matchDappIntent("how do I log in?")?.id).toBe("login");
  });

  it("matches dapp intents in Spanish", () => {
    expect(matchDappIntent("¿qué es voicescape?")?.id).toBe("what-is");
    expect(matchDappIntent("¿cómo creo una página?")?.id).toBe("how-build");
    expect(matchDappIntent("quiero dar propina, ¿cómo es el reparto?")?.id).toBe("tips");
    expect(matchDappIntent("quiero contratar un agente")?.id).toBe("hire");
    expect(matchDappIntent("¿cuánto cuesta?")?.id).toBe("cost");
    expect(matchDappIntent("cómo conecto mi billetera")?.id).toBe("login");
  });

  it("prefers the more specific intent (hire over agents, tips over cost)", () => {
    expect(matchDappIntent("hire an AI agent")?.id).toBe("hire");
    // "tips" is checked before "cost" so fee questions land on the 98/2 split
    expect(matchDappIntent("what's the fee on tips?")?.id).toBe("tips");
  });

  it("matches the builder two-path intents in English and Spanish", () => {
    // Chips from the builder surface.
    expect(matchDappIntent("Build it myself (free)")?.id).toBe("build-self");
    expect(matchDappIntent("Help me build it")?.id).toBe("build-help");
    expect(matchDappIntent("Lo hago yo (gratis)")?.id).toBe("build-self");
    expect(matchDappIntent("Ayúdame a construirla")?.id).toBe("build-help");
    // Free speech variants.
    expect(matchDappIntent("can I do it myself?")?.id).toBe("build-self");
    expect(matchDappIntent("quiero hacerlo por mi cuenta")?.id).toBe("build-self");
  });

  it("keeps how-build for the general builder question", () => {
    // The two-path intents are more specific, but a plain "how do I
    // build a page" must still land on the general builder answer.
    expect(matchDappIntent("How do I build a page?")?.id).toBe("how-build");
    expect(matchDappIntent("¿Cómo creo una página?")?.id).toBe("how-build");
  });

  it("matches Spanish hire conjugations for the agents chips", () => {
    expect(matchDappIntent("¿Cómo contrato un agente?")?.id).toBe("hire");
    expect(matchDappIntent("¿Cómo ganan los agentes?")?.id).toBe("agents");
    expect(matchDappIntent("¿Cuánto cuesta?")?.id).toBe("cost");
  });

  it("returns null for gibberish", () => {
    expect(matchDappIntent("blorpt zzz quux")).toBeNull();
    expect(matchDappIntent("")).toBeNull();
  });

  it("matches navigate intents first — they beat the generic agents intent", () => {
    expect(matchDappIntent("take me to Agents")?.id).toBe("nav-agents");
    expect(matchDappIntent("take me to Explore")?.id).toBe("nav-explore");
    expect(matchDappIntent("take me home")?.id).toBe("nav-home");
    expect(matchDappIntent("find an agent who builds websites")?.id).toBe("find-agent");
    expect(matchDappIntent("llévame a explorar")?.id).toBe("nav-explore");
    expect(matchDappIntent("buscar un agente que diseñe logos")?.id).toBe("find-agent");
  });

  it("does not mistake a plain agents question for navigation", () => {
    expect(matchDappIntent("tell me about AI agents")?.id).toBe("agents");
    expect(matchNavigateIntent("tell me about AI agents")).toBeNull();
    expect(matchNavigateIntent("take me to Explore")?.id).toBe("nav-explore");
    expect(matchNavigateIntent("how do I hire an agent")).toBeNull();
  });
});

describe("matchDappIntent — seasonal retired (Dec 11 2026)", () => {
  const BEFORE_END = new Date("2026-12-20T12:00:00");
  const AFTER_END = new Date("2027-01-02T12:00:00");

  it("Christmas intents never match after the retirement, any date", () => {
    for (const now of [BEFORE_END, AFTER_END]) {
      expect(matchDappIntent("what's new for Christmas?", now)).toBeNull();
      expect(matchDappIntent("play the Christmas music", now)).toBeNull();
      expect(matchDappIntent("when does Christmas end?", now)).toBeNull();
      expect(matchNavigateIntent("show me Christmas", now)).toBeNull();
    }
  });

  it("office navigation survives year-round (bottom-bar middle slot)", () => {
    expect(matchDappIntent("take me to the office", BEFORE_END)?.id).toBe("christmas-office");
    expect(matchDappIntent("llévame a la oficina", AFTER_END)?.id).toBe("christmas-office");
    expect(matchNavigateIntent("take me to the office", AFTER_END)?.id).toBe("christmas-office");
  });

  it("non-seasonal intents keep working", () => {
    expect(matchDappIntent("take me to Explore", AFTER_END)?.id).toBe("nav-explore");
  });
});

describe("find-agent query extraction", () => {
  it("takes the phrase after the trigger as the query", () => {
    expect(extractFindAgentQuery("find an agent who builds websites")).toBe("builds websites");
    expect(extractFindAgentQuery("find me an agent that writes smart contracts")).toBe(
      "writes smart contracts",
    );
    expect(extractFindAgentQuery("find an agent to design my logo")).toBe("design my logo");
    expect(extractFindAgentQuery("buscar un agente que diseñe logos")).toBe("diseñe logos");
  });

  it("returns empty when there is no query after the trigger", () => {
    expect(extractFindAgentQuery("find an agent")).toBe("");
    expect(extractFindAgentQuery("hello there")).toBe("");
  });
});

describe("dapp helpers", () => {
  it("dappCapabilityReply lists dapp capabilities honestly", () => {
    const { speak } = dappCapabilityReply("en");
    expect(speak).toContain("98/2");
    expect(speak).toContain("hire");
    const es = dappCapabilityReply("es").speak;
    expect(es).toContain("98/2");
  });
});

describe("helpers", () => {
  it("t() falls back to English", () => {
    expect(t("es", "en!", "es!")).toBe("es!");
    expect(t("en", "en!", "es!")).toBe("en!");
    expect(t("ja", "en!", "es!")).toBe("en!");
  });

  it("truncateSentence prefers sentence boundaries", () => {
    expect(truncateSentence("Hello world.")).toBe("Hello world.");
    const long = "First sentence here. " + "x".repeat(300);
    expect(truncateSentence(long, 60)).toBe("First sentence here.");
  });
});
