/**
 * voice-intent — pure voice intent logic (no I/O, no Next, no chain).
 *
 * The deterministic router behind POST /api/page-voice AND the unified
 * Buddy widget's local navigate handling (nav simplification Phase 4,
 * Dec 5 2026, C9): matches a spoken/typed transcript against the
 * page's REAL blocks (never invents capabilities), with en/es keyword
 * coverage and English fallback per the dapp's i18n convention. Kept
 * dependency-free so it unit-tests in milliseconds and runs in the
 * browser for instant local navigation — no network round trip for a
 * local route change.
 *
 * Moved from lib/server/page-voice-intent.ts (Dec 5 2026): the module
 * was already pure, but it lived under lib/server/ where a future
 * server-only import would have broken the client bundle silently.
 * lib/server/page-voice-intent.ts remains as a re-export shim so the
 * route and its tests keep their import path.
 */

import { LANGS, type Lang } from "@/lib/i18n/dictionaries";
import { isSeasonActive } from "@/lib/season";

const LANG_CODES = new Set<string>(LANGS.map((l) => l.code));

/** Validate the client's lang; fall back to navigatorLang, then English. */
export function resolveLang(lang: unknown, navigatorLang: unknown): Lang {
  if (typeof lang === "string" && LANG_CODES.has(lang)) return lang as Lang;
  if (typeof navigatorLang === "string") {
    const short = navigatorLang.slice(0, 2).toLowerCase();
    if (LANG_CODES.has(short)) return short as Lang;
  }
  return "en";
}

export type IntentId = "music" | "livestream" | "bio" | "links" | "gallery" | "tip" | "booking";

export interface IntentDef {
  id: IntentId;
  /** Block types that must exist for this intent to be offered. */
  needs: string[];
  /** en|es keyword patterns (the dapp's English-fallback i18n convention). */
  pattern: RegExp;
  scrollTo?: string;
}

export const INTENTS: IntentDef[] = [
  { id: "tip", needs: ["tipJar"], pattern: /\btips?\b|donat|support|propina|donar|donaci[oó]n|apoyar/ },
  {
    id: "livestream",
    needs: ["livestream"],
    // "christmas|navidad" catch (Dec 6 2026): after the Christmas
    // blockpage build removes the "My anthem" music block, "play the
    // Christmas music" can no longer match the music intent (its
    // needs: ["music"] is unmet) — the livestream intent must catch it
    // deterministically instead of falling to the AI fallback.
    // "navideñ" covers navideña/navideño; "navidad" is a different stem.
    pattern: /\blive\b|stream|en vivo|directo|transmisi[oó]n|christmas|navidad|navideñ/,
    scrollTo: "livestream",
  },
  {
    id: "music",
    needs: ["music"],
    pattern: /music|m[uú]sica|canci[oó]n|\bsongs?\b|\bplay\b|reproduc|toca/,
    scrollTo: "music",
  },
  { id: "booking", needs: ["booking"], pattern: /\bbook\b|booking|hire|reservar?|contratar/ },
  {
    id: "gallery",
    needs: ["gallery"],
    pattern: /photo|picture|gallery|image|foto|galer[ií]a|im[aá]genes?/,
    scrollTo: "gallery",
  },
  {
    id: "links",
    needs: ["links", "socials"],
    pattern: /\blinks?\b|social|s[ií]gueme|follow|enlaces?|redes/,
    scrollTo: "links",
  },
  {
    id: "bio",
    needs: ["hero", "bio"],
    pattern: /who is|who's|story|about|\bbio\b|qui[eé]n|historia|cu[eé]ntame|acerca/,
  },
];

/** First intent whose keywords match AND whose blocks exist on the page. */
export function matchIntent(transcript: string, blockTypes: Set<string>): IntentDef | null {
  const lower = transcript.toLowerCase();
  for (const intent of INTENTS) {
    if (!intent.pattern.test(lower)) continue;
    if (!intent.needs.some((t) => blockTypes.has(t))) continue;
    return intent;
  }
  return null;
}

/** en/es template pick — English fallback, the dapp i18n convention. */
export function t(lang: Lang, en: string, es: string): string {
  return lang === "es" ? es : en;
}

export function truncateSentence(text: string, max = 200): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("!"), cut.lastIndexOf("?"));
  // Prefer the last complete sentence; only hard-cut when the only
  // boundary is a degenerate fragment ("Hi.").
  return (lastStop > 15 ? cut.slice(0, lastStop + 1) : cut + "…").trim();
}

const CAPABILITY_LABELS: Record<string, { en: string; es: string }> = {
  music: { en: "play their music", es: "escuchar su música" },
  livestream: { en: "check the livestream", es: "ver el stream" },
  bio: { en: "hear their story", es: "conocer su historia" },
  gallery: { en: "see photos", es: "ver fotos" },
  links: { en: "see their links", es: "ver sus enlaces" },
  tipJar: { en: "open the tip box", es: "abrir la caja de propinas" },
  booking: { en: "booking options", es: "opciones de reserva" },
};

/* ------------------------------------------------------------------ */
/* Dapp mode — the mic on dapp surfaces (homepage, explore, …), where   */
/* there is no blockpage context. Same $0 deterministic-first pattern:  */
/* keyword intents over general Voicescape knowledge, en/es templates, */
/* English fallback per the dapp i18n convention.                      */
/* ------------------------------------------------------------------ */

export type DappIntentId =
  | "what-is"
  | "how-build"
  | "build-self"
  | "build-help"
  | "tips"
  | "agents"
  | "hire"
  | "cost"
  | "login"
  | "nav-home"
  | "nav-explore"
  | "nav-agents"
  | "find-agent"
  | "christmas"
  | "christmas-music"
  | "christmas-office"
  | "christmas-end";

export interface DappIntentDef {
  id: DappIntentId;
  /** en|es keyword patterns. */
  pattern: RegExp;
  /** Navigate intents execute locally (router), never via a backend. */
  navigate?: boolean;
  /** Seasonal intents exist only while the season is active — the
   * matcher skips them after SEASON_END (see matchDappIntent). */
  seasonal?: boolean;
}

export const DAPP_INTENTS: DappIntentDef[] = [
  // Seasonal intents FIRST — most specific. "play the Christmas music"
  // contains "christmas" (the generic seasonal catch-all) and "when
  // does Christmas end" contains it too; the specific ones must win.
  // They are gated on the season (matchDappIntent skips them after
  // SEASON_END), so they never fire outside Christmas.
  {
    id: "christmas-music",
    pattern:
      /christmas music|christmas songs?|música de navidad|música navideña|pon .*navideñ|villancicos?/,
    navigate: true,
    seasonal: true,
  },
  {
    id: "christmas-office",
    pattern:
      /\btake me to (the )?office\b|go to (the )?office\b|show me the office\b|ll[eé]vame a la oficina\b|ir a la oficina\b|mu[eé]strame la oficina\b/,
    navigate: true,
    // Not seasonal anymore (Dec 11 2026): "take me to the office" is a
    // year-round destination (bottom-bar middle slot), so it survives
    // the Christmas retirement. The id is legacy.
  },
  {
    id: "christmas-end",
    pattern:
      /when does christmas end|when is christmas over|cuándo termina (la )?navidad|cuándo acaba (la )?navidad/,
    seasonal: true,
  },
  {
    id: "christmas",
    pattern:
      /what's new for christmas|show me christmas|christmas theme|christmas|navidad|qué hay de nuevo en navidad/,
    navigate: true,
    seasonal: true,
  },
  // Navigate intents FIRST — most specific. "take me to Agents" contains
  // "agent" (the generic agents intent) and "find an agent who…" contains
  // it too; checked later they would swallow the navigation.
  {
    id: "find-agent",
    pattern:
      /\bfind (me )?an agent\b|buscar un agente\b|encuentra (un|una) agente\b|busca un agente\b/,
    navigate: true,
  },
  {
    id: "nav-explore",
    pattern:
      /\btake me to (the )?explore\b|go to (the )?explore\b|open (the )?explore\b|ll[eé]vame a (explorar|explore)\b|ir a (explorar|explore)\b|abre (explorar|explore)\b/,
    navigate: true,
  },
  {
    id: "nav-agents",
    pattern:
      /\btake me to (the )?agents\b|go to (the )?agents\b|open (the )?agents\b|ll[eé]vame a (los )?agentes\b|ir a (los )?agentes\b|abre (los )?agentes\b/,
    navigate: true,
  },
  {
    id: "nav-home",
    pattern:
      /\btake me home\b|go home\b|back home\b|ll[eé]vame a (casa|inicio|la home)\b|ir a (casa|inicio|la home)\b|vuelve (a )?(casa|inicio|la home)\b/,
    navigate: true,
  },
  // Builder two-path intents first — most specific ("Build it myself
  // (free)" / "Help me build it" chips and their ES twins).
  {
    id: "build-self",
    pattern: /\bmyself\b|do it myself|on my own|por mi cuenta|yo mism[oa]|hago yo/,
  },
  {
    id: "build-help",
    pattern: /help me build|ay[úu]dame a construir|ay[úu]dame con (la|mi) p[aá]gina/,
  },
  {
    id: "tips",
    pattern: /\b98\/?2\b|\btips?\b|\btipping\b|donat|propina|donar|donaci[oó]n|split|reparto|fee|comisi[oó]n/,
  },
  {
    id: "how-build",
    pattern: /how (do|can) i (build|make|create)|build (a|my) page|create (a|my) page|make (a|my) page|builder|¿c[oó]mo (creo|hago|construyo)|crear (una |mi )?p[aá]gina|constructor/,
  },
  {
    id: "hire",
    // "contrat" covers contratar / contrato / contratación.
    pattern: /\bhire\b|hiring|contrat|alquilar un agente/,
  },
  {
    id: "agents",
    pattern: /\bagents?\b|agente|ai agent|bot/,
  },
  {
    id: "cost",
    pattern: /how much|price|cost|free|gratis|cu[aá]nto|precio|costo|cuesta/,
  },
  {
    id: "login",
    pattern: /log ?in|sign ?in|wallet|connect|conectar|billetera|iniciar sesi[oó]n|hashpack/,
  },
  {
    id: "what-is",
    pattern: /what is voicescape|about voicescape|qu[eé] es voicescape|what('s| is) this (site|app|dapp)/,
  },
];

/** First dapp intent whose keywords match the transcript. Seasonal
 * intents are skipped once the season is over — after SEASON_END the
 * matcher falls through to the normal capability reply, which is
 * honest: it simply stops offering Christmas. The `now` parameter
 * exists so tests can check both directions without mocking the clock. */
export function matchDappIntent(transcript: string, now?: Date): DappIntentDef | null {
  const lower = transcript.toLowerCase();
  const seasonalOn = isSeasonActive(now);
  for (const intent of DAPP_INTENTS) {
    if (intent.seasonal && !seasonalOn) continue;
    if (intent.pattern.test(lower)) return intent;
  }
  return null;
}

/**
 * Navigate intents only (C9): "take me to Explore / Agents / Home",
 * "find an agent who <capability>". The unified widget checks this
 * FIRST on every message — voice or typed — and executes locally.
 * Anything else is not navigation, whatever it contains.
 */
export function matchNavigateIntent(transcript: string, now?: Date): DappIntentDef | null {
  const found = matchDappIntent(transcript, now);
  return found?.navigate === true ? found : null;
}

/**
 * "Find an agent who <capability>" — the phrase after the trigger is
 * the query to GET /api/agents/search. Strips the trigger plus the
 * leading who/that/to/que/para connective; returns "" when there is
 * no query (the caller then treats it as a plain trip to the
 * directory). Never guesses a capability from thin air.
 */
export function extractFindAgentQuery(transcript: string): string {
  const lower = transcript.toLowerCase();
  const m = lower.match(
    /\bfind (?:me )?an agent\b|buscar un agente\b|encuentra (?:un|una) agente\b|busca un agente\b/,
  );
  if (!m || m.index === undefined) return "";
  let rest = transcript.slice(m.index + m[0].length).trim();
  // Strip the connective and any leading auxiliary ("who does X" → "X",
  // "who can build" → "build") — repeated, so "who does" loses both.
  rest = rest.replace(/^((who|that|to|que|para|does|do|can|will|would)\s+)+/i, "").trim();
  return rest;
}

/* (dapp chips now live in lib/voice-dapp-chips.ts, per dapp section.) */

const DAPP_CAPABILITIES: { en: string; es: string }[] = [
  { en: "explain what Voicescape is", es: "explicar qué es Voicescape" },
  { en: "how to build your own blockpage", es: "cómo crear tu propia blockpage" },
  { en: "how the 98/2 on-chain tips work", es: "cómo funcionan las propinas 98/2 en cadena" },
  { en: "how AI agents earn and get hired", es: "cómo los agentes IA ganan y son contratados" },
];

/** Honest last resort for dapp mode: what the mic can answer about. */
export function dappCapabilityReply(lang: Lang): { speak: string; steps: string[] } {
  const useEs = lang === "es";
  const labels = DAPP_CAPABILITIES.map((c) => (useEs ? c.es : c.en));
  const list =
    labels.length > 1
      ? `${labels.slice(0, -1).join(", ")} ${useEs ? "o" : "or"} ${labels[labels.length - 1]}`
      : (labels[0] ?? "");
  return {
    speak: t(
      lang,
      `Here's what I can tell you about: ${list}.`,
      `Esto es de lo que te puedo hablar: ${list}.`,
    ),
    steps: [],
  };
}

/**
 * Honest last resort: offer what the page ACTUALLY has. Never invents.
 * hero/socials fold into the bio/links capabilities they back.
 */
export function capabilityReply(
  blockTypes: Set<string>,
  lang: Lang,
): { speak: string; steps: string[] } {
  const types = new Set(blockTypes);
  if (types.has("hero") || types.has("bio")) types.add("bio");
  if (types.has("socials")) types.add("links");
  const options = Object.keys(CAPABILITY_LABELS).filter((k) => types.has(k));
  const useEs = lang === "es";
  const labels = options.map((k) => CAPABILITY_LABELS[k][useEs ? "es" : "en"]);
  const list =
    labels.length > 1
      ? `${labels.slice(0, -1).join(", ")} ${useEs ? "o" : "or"} ${labels[labels.length - 1]}`
      : (labels[0] ?? "");
  return {
    speak: t(
      lang,
      `Here's what I can do on this page: ${list}.`,
      `Esto es lo que puedo hacer en esta página: ${list}.`,
    ),
    steps: [],
  };
}
