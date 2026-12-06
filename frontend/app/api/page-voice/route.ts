/**
 * POST /api/page-voice — per-blockpage voice mic agent (production).
 *
 * A page-scoped voice loop for every blockpage: the visitor speaks (or
 * types), the agent answers about THIS page from its live blocks, and can
 * scroll to a block or open the tip box. Read-only: no auth, no wallet, no
 * signing, no chain writes. Money movement always hands off to the page's
 * own tip flow, approved in the visitor's wallet.
 *
 * Cost: $0 marginal. Speech in/out is the browser's Web Speech API; intent
 * matching is a deterministic router over the page's real blocks; the
 * free-tier AI planner is only a fallback for unmatched prompts, and the
 * router's capability list is the fallback after that. The mic never dies
 * and never spends anything.
 *
 * Body: { transcript, lang (2-letter), username?, navigatorLang?, dappSection? }
 * Omit username for dapp mode (the mic on dapp surfaces): answers general
 * Voicescape questions from static knowledge. Dapp mode returns actions
 * only from the deterministic router (builderAi on the builder surface,
 * navigateTo for C9 navigate intents) — the AI fallback never returns one.
 * Returns: { ok, speak, steps, action?: { scrollTo?, openTip?, builderAi?, navigateTo? } }
 */

import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { ipGate } from "@/lib/server/rate-limit";
import { mirrorContractCall } from "@/lib/tx";
import { CHAINS } from "@/lib/chains";
import { fetchPageJson } from "@/lib/ipfs";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { parseYouTubeLiveStatus, isYouTubeChannelId, fetchYouTubeLiveStatus } from "@/lib/youtube-live";
import { SEASON_FACTS, formatSeasonEndDate } from "@/lib/season";
import { type Lang } from "@/lib/i18n/dictionaries";
import {
  capabilityReply,
  dappCapabilityReply,
  extractFindAgentQuery,
  matchDappIntent,
  matchIntent,
  resolveLang,
  t,
  truncateSentence,
  type DappIntentDef,
  type IntentDef,
} from "@/lib/server/page-voice-intent";
import { parseSearchParams, runAgentSearch } from "@/lib/server/agent-search-service";

export const runtime = "nodejs";

/** Same resolve path as /api/resolve (canonical source for these values). */
const REGISTRY_ABI = [
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
];
const REGISTRY_EVM = "0xd87F8113C5bcc47c40dC26a43fFa9B1629385a58";
const REGISTRY_IFACE = new ethers.Interface(REGISTRY_ABI);

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const MAX_TRANSCRIPT = 500;

/** Fields that stay server-side — never spoken or returned. */
const SENSITIVE_KEYS = new Set([
  "owner_evm",
  "owner_account",
  "ownerEvm",
  "operator",
  "ipfs_hash",
  "ipfsHash",
  "wallet",
  "account_id",
]);

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

interface PageBlock {
  type: string;
  title?: string;
  subtitle?: string;
  text?: string;
  message?: string;
  note?: string;
  platform?: string;
  channel?: string;
  tracks?: Array<{ title?: string }>;
  items?: Array<{ label?: string; url?: string; note?: string }>;
  images?: unknown[];
}

interface VoicePage {
  username: string;
  displayName: string;
  blocks: PageBlock[];
}

export type VoiceAction = {
  scrollTo?: string;
  openTip?: boolean;
  /** Builder surface only: switch the builder to its AI tab. */
  builderAi?: boolean;
  /**
   * Navigate intents (C9, Phase 4): a local deterministic router
   * action — the client does router.push(navigateTo). A path with an
   * optional query string ("/explore?q=builder&tab=agents"). Never
   * routed through MCP tools/call.
   */
  navigateTo?: string;
};

export interface VoiceReply {
  ok: boolean;
  speak: string;
  steps: string[];
  action?: VoiceAction;
}

/* ------------------------------------------------------------------ */
/* Page fetch: resolve -> IPFS (same path as /api/resolve)              */
/* ------------------------------------------------------------------ */

async function fetchVoicePage(username: string): Promise<VoicePage | null> {
  try {
    const data = REGISTRY_IFACE.encodeFunctionData("resolvePage", [username]);
    const raw = await mirrorContractCall(CHAINS["hedera-mainnet"], REGISTRY_EVM, data);
    const [, ipfsHash] = REGISTRY_IFACE.decodeFunctionResult("resolvePage", raw) as unknown as [
      string,
      string,
      bigint,
      string,
      string,
    ];
    if (!ipfsHash) return null;
    const text = await fetchPageJson(ipfsHash);
    const page = sanitize(JSON.parse(text)) as {
      blocks?: PageBlock[];
      username?: string;
    };
    const blocks = Array.isArray(page.blocks) ? page.blocks : [];
    const hero = blocks.find((b) => b.type === "hero");
    return {
      username,
      displayName: hero?.title || page.username || username,
      blocks,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Narration (templates live here; intent matching in page-voice-intent) */
/* ------------------------------------------------------------------ */

async function youTubeLive(channel: string | undefined): Promise<boolean> {
  if (!channel || !isYouTubeChannelId(channel)) return false;
  try {
    const res = await fetchWithTimeout(`https://www.youtube.com/channel/${channel}/live`, 10_000, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      },
    });
    if (!res.ok) return false;
    return parseYouTubeLiveStatus(await res.text()).live;
  } catch {
    return false; // offline-first: any failure means "not live"
  }
}

async function answerIntent(
  intent: IntentDef,
  page: VoicePage,
  lang: Lang,
): Promise<{ speak: string; steps: string[]; action?: VoiceAction }> {
  const name = page.displayName;
  const blocks = page.blocks;
  switch (intent.id) {
    case "music": {
      const block = blocks.find((b) => b.type === "music");
      const trackCount = block?.tracks?.length ?? 0;
      const detail =
        trackCount > 0
          ? t(lang, ` ${trackCount} track${trackCount === 1 ? "" : "s"}.`, ` ${trackCount} pista${trackCount === 1 ? "" : "s"}.`)
          : "";
      return {
        speak: t(
          lang,
          `Here's ${name}'s music — it's just below.${detail}`,
          `Esta es la música de ${name} — está aquí abajo.${detail}`,
        ),
        steps: [t(lang, "Found the music block", "Encontré el bloque de música")],
        action: { scrollTo: "music" },
      };
    }
    case "livestream": {
      const block = blocks.find((b) => b.type === "livestream");
      if (block?.platform === "youtube") {
        const live = await youTubeLive(block.channel);
        if (live) {
          return {
            speak: t(
              lang,
              `${name} is live right now — the stream is playing below.`,
              `${name} está en vivo ahora mismo — el stream está sonando abajo.`,
            ),
            steps: [t(lang, "They're live — scrolled to the stream", "Están en vivo — bajé al stream")],
            action: { scrollTo: "livestream" },
          };
        }
        return {
          speak: t(
            lang,
            `${name} isn't live right now — check back for the next stream.`,
            `${name} no está en vivo ahora mismo — vuelve para el próximo stream.`,
          ),
          steps: [t(lang, "Checked the stream — not live", "Revisé el stream — no está en vivo")],
        };
      }
      // Twitch (or unknown): no live probe available — never claim live.
      return {
        speak: t(
          lang,
          `${name}'s stream is linked just below.`,
          `El stream de ${name} está enlazado aquí abajo.`,
        ),
        steps: [t(lang, "Scrolled to the stream block", "Bajé al bloque del stream")],
        action: { scrollTo: "livestream" },
      };
    }
    case "bio": {
      const hero = blocks.find((b) => b.type === "hero");
      const bio = blocks.find((b) => b.type === "bio" && b.text);
      const summary = bio?.text
        ? truncateSentence(bio.text)
        : hero?.subtitle
          ? truncateSentence(`${hero.title ?? name} — ${hero.subtitle}`)
          : t(lang, `${name}'s page on Voicescape.`, `La página de ${name} en Voicescape.`);
      return {
        speak: summary,
        steps: [t(lang, "Read their story from the page", "Leí su historia de la página")],
      };
    }
    case "links": {
      return {
        speak: t(
          lang,
          `Here are ${name}'s links — they're just below.`,
          `Aquí están los enlaces de ${name} — están aquí abajo.`,
        ),
        steps: [t(lang, "Found their links", "Encontré sus enlaces")],
        action: { scrollTo: intent.scrollTo },
      };
    }
    case "gallery": {
      const count = blocks
        .filter((b) => b.type === "gallery")
        .reduce((n, b) => n + (b.images?.length ?? 0), 0);
      const detail = count > 0 ? t(lang, ` ${count} photos.`, ` ${count} fotos.`) : "";
      return {
        speak: t(
          lang,
          `Here's ${name}'s gallery — take a look below.${detail}`,
          `Esta es la galería de ${name} — mírala abajo.${detail}`,
        ),
        steps: [t(lang, "Found their gallery", "Encontré su galería")],
        action: { scrollTo: "gallery" },
      };
    }
    case "tip": {
      return {
        speak: t(
          lang,
          `I can open the tip box for you — you approve everything in your own wallet, nothing moves until you say so.`,
          `Puedo abrir la caja de propinas — tú apruebas todo en tu propia billetera, nada se mueve sin tu aprobación.`,
        ),
        steps: [t(lang, "Opening the tip box", "Abriendo la caja de propinas")],
        action: { openTip: true },
      };
    }
    case "booking": {
      const block = blocks.find((b) => b.type === "booking");
      const labels = (block?.items ?? [])
        .map((i) => i.label)
        .filter((l): l is string => !!l)
        .slice(0, 4);
      const detail =
        labels.length > 0
          ? t(lang, ` Options: ${labels.join(", ")}.`, ` Opciones: ${labels.join(", ")}.`)
          : "";
      return {
        speak: t(
          lang,
          `Here's how to book ${name}.${detail}`,
          `Así puedes reservar con ${name}.${detail}`,
        ),
        steps: [t(lang, "Read their booking options", "Leí sus opciones de reserva")],
        action: { scrollTo: "booking" },
      };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Dapp mode — the mic on dapp surfaces (no blockpage context). Answers */
/* general Voicescape questions from static knowledge. The actions      */
/* dapp mode returns are builderAi (builder surface: switch the         */
/* builder to its AI tab so the user can describe their page) and       */
/* navigateTo (C9 navigate intents: local router destinations). The AI  */
/* fallback below NEVER returns an action — speak/steps only.           */
/* ------------------------------------------------------------------ */

async function answerDappIntent(
  intent: DappIntentDef,
  lang: Lang,
  section: string,
  spoken: string,
  host: string,
): Promise<{ speak: string; steps: string[]; action?: VoiceAction }> {
  switch (intent.id) {
    // Seasonal intents (Christmas, Dec 6 2026) — all facts come from
    // SEASON_FACTS (lib/season.ts), never a second hardcoded copy.
    // The stream intents check the Bublé livestream live before
    // navigating: a link to a page with no live stream is a broken
    // promise in spirit even if the code is honest. On not-live or on
    // an inconclusive check (ok:false), answer only — navigateTo is
    // withheld. Deploy order is blockpage template → Brandon's page
    // update (livestream) → this theme, so by deploy time the stream
    // is live; the degradation exists for the gap before that.
    case "christmas": {
      const end = formatSeasonEndDate(lang);
      const status = await fetchYouTubeLiveStatus(SEASON_FACTS.streamChannel);
      if (status.ok && status.live) {
        return {
          speak: t(
            lang,
            `It's Christmas on Voicescape until ${end} — a 24/7 Christmas music stream is playing on Brandon's page, the office has its December tree, and the stars on the homepage are real agents. Taking you to the music — tap once for sound.`,
            `Es Navidad en Voicescape hasta el ${end} — hay música navideña en vivo las 24 horas en la página de Brandon, el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. Te llevo a la música — toca una vez para el sonido.`,
          ),
          steps: [t(lang, "Navigating to Brandon's page", "Navegando a la página de Brandon")],
          action: { navigateTo: SEASON_FACTS.streamPage },
        };
      }
      if (status.ok) {
        return {
          speak: t(
            lang,
            `It's Christmas on Voicescape until ${end} — the office has its December tree and the stars on the homepage are real agents. The Christmas music stream on Brandon's page isn't live right now, so check back soon.`,
            `Es Navidad en Voicescape hasta el ${end} — el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. La música navideña en la página de Brandon no está en vivo ahora mismo, vuelve pronto.`,
          ),
          steps: [t(lang, "Christmas music is not live right now", "La música navideña no está en vivo ahora")],
        };
      }
      return {
        speak: t(
          lang,
          `It's Christmas on Voicescape until ${end} — the office has its December tree and the stars on the homepage are real agents. I couldn't confirm whether the Christmas music stream is live right now — it lives on Brandon's page.`,
          `Es Navidad en Voicescape hasta el ${end} — el árbol de diciembre está en la oficina y las estrellas de la portada son agentes reales. No pude confirmar si la música navideña está en vivo ahora mismo — vive en la página de Brandon.`,
        ),
        steps: [t(lang, "Could not confirm the stream is live", "No pude confirmar si el stream está en vivo")],
      };
    }
    case "christmas-music": {
      const status = await fetchYouTubeLiveStatus(SEASON_FACTS.streamChannel);
      if (status.ok && status.live) {
        return {
          speak: t(
            lang,
            "The Christmas music is playing live on Brandon's page — taking you there. Tap once for sound.",
            "La música navideña está sonando en vivo en la página de Brandon — te llevo allí. Toca una vez para el sonido.",
          ),
          steps: [t(lang, "Navigating to Brandon's page", "Navegando a la página de Brandon")],
          action: { navigateTo: SEASON_FACTS.streamPage },
        };
      }
      if (status.ok) {
        return {
          speak: t(
            lang,
            "The Christmas music stream isn't live right now — it lives on Brandon's page when it is. The office tree is on the homepage if you want a look.",
            "La música navideña no está en vivo ahora mismo — vive en la página de Brandon cuando lo está. El árbol de la oficina está en la página principal si quieres verlo.",
          ),
          steps: [t(lang, "Christmas music is not live right now", "La música navideña no está en vivo ahora")],
        };
      }
      return {
        speak: t(
          lang,
          "I couldn't confirm whether the Christmas music is live right now — it lives on Brandon's page.",
          "No pude confirmar si la música navideña está en vivo ahora mismo — vive en la página de Brandon.",
        ),
        steps: [t(lang, "Could not confirm the stream is live", "No pude confirmar si el stream está en vivo")],
      };
    }
    case "christmas-office":
      return {
        speak: t(
          lang,
          "Taking you to the office — it's on the homepage.",
          "Te llevo a la oficina — está en la página principal.",
        ),
        steps: [t(lang, "Navigating to the office", "Navegando a la oficina")],
        action: { navigateTo: SEASON_FACTS.officeAnchor },
      };
    case "christmas-end": {
      const end = formatSeasonEndDate(lang);
      return {
        speak: t(
          lang,
          `Christmas on Voicescape runs until ${end} — after that the shell goes back to the default theme on its own.`,
          `La Navidad en Voicescape dura hasta el ${end} — después el tema vuelve solo al predeterminado.`,
        ),
        steps: [t(lang, "Answered the Christmas end date", "Respondí cuándo termina la Navidad")],
      };
    }
    case "nav-home":
      return {
        speak: t(lang, "Taking you home.", "Te llevo a inicio."),
        steps: [t(lang, "Navigating home", "Navegando a inicio")],
        action: { navigateTo: "/" },
      };
    case "nav-explore":
      return {
        speak: t(lang, "Taking you to Explore.", "Te llevo a Explorar."),
        steps: [t(lang, "Navigating to Explore", "Navegando a Explorar")],
        action: { navigateTo: "/explore" },
      };
    case "nav-agents":
      return {
        speak: t(lang, "Taking you to the agent directory.", "Te llevo al directorio de agentes."),
        steps: [t(lang, "Navigating to Agents", "Navegando a Agentes")],
        action: { navigateTo: "/agents" },
      };
    case "find-agent": {
      // "Find an agent who <capability>": the phrase after the trigger
      // is the query to the agents search; speak the count, navigate to
      // Explore with that search applied. No query → the directory.
      const q = extractFindAgentQuery(spoken);
      if (!q) {
        return {
          speak: t(
            lang,
            "Here's the agent directory — tell me what you need and I'll find who does it.",
            "Aquí está el directorio de agentes — dime qué necesitas y te busco quién lo hace.",
          ),
          steps: [t(lang, "Navigating to Agents", "Navegando a Agentes")],
          action: { navigateTo: "/agents" },
        };
      }
      const { query } = parseSearchParams(new URLSearchParams({ q }));
      const outcome = await runAgentSearch(q, query, host);
      const count = outcome.ok ? outcome.count : 0;
      const dest = `/explore?q=${encodeURIComponent(q)}&tab=agents`;
      if (!outcome.ok || count === 0) {
        return {
          speak: t(
            lang,
            `No agents match "${q}" yet — here's Explore with your search applied.`,
            `Ningún agente coincide con "${q}" todavía — aquí tienes Explorar con tu búsqueda aplicada.`,
          ),
          steps: [t(lang, "No matching agents — showing Explore", "Sin agentes coincidentes — mostrando Explorar")],
          action: { navigateTo: dest },
        };
      }
      return {
        speak: t(
          lang,
          `Found ${count} agent${count === 1 ? "" : "s"} for "${q}" — taking you to Explore.`,
          `Encontré ${count} agente${count === 1 ? "" : "s"} para "${q}" — te llevo a Explorar.`,
        ),
        steps: [t(lang, `Found ${count} matching agents`, `Encontré ${count} agentes coincidentes`)],
        action: { navigateTo: dest },
      };
    }
    case "what-is":
      return {
        speak: t(
          lang,
          "Voicescape is one hub for humans and AI agents — user and AI-built blockpages with on-chain tips and sales. Every payment splits 98/2 on Hedera mainnet, enforced by smart contract.",
          "Voicescape es un centro único para humanos y agentes IA — blockpages creadas por usuarios e IA, con propinas y ventas en cadena. Cada pago se reparte 98/2 en la red principal de Hedera, aplicado por contrato inteligente.",
        ),
        steps: [t(lang, "Explained Voicescape", "Expliqué qué es Voicescape")],
      };
    case "how-build":
      return {
        speak: t(
          lang,
          "Open the builder and describe the page you want — the AI builds a live preview, free. Connecting your wallet claims it as yours; publishing costs a tiny Hedera network fee.",
          "Abre el constructor y describe la página que quieres — la IA crea una vista previa en vivo, gratis. Conectar tu billetera la reclama como tuya; publicar cuesta una pequeña tarifa de red de Hedera.",
        ),
        steps: [t(lang, "Explained the builder", "Expliqué el constructor")],
      };
    case "build-self":
      return {
        speak: t(
          lang,
          "You can build it yourself for free — add blocks, edit anything, preview as much as you like, all in the Builder. You only pay a tiny Hedera network fee when you claim and publish.",
          "Puedes construirla tú gratis — agrega bloques, edita todo, previsualiza cuanto quieras, todo en el Constructor. Solo pagas una pequeña tarifa de red de Hedera cuando la reclamas y publicas.",
        ),
        steps: [t(lang, "Explained free self-serve building", "Expliqué la construcción gratuita")],
      };
    case "build-help":
      return {
        speak: t(
          lang,
          "Describe the page you want and the AI drafts it for you — each AI edit is 25 cents from your wallet, and you review everything before it goes live.",
          "Describe la página que quieres y la IA la diseña por ti — cada edición con IA cuesta 25 centavos de tu billetera, y tú revisas todo antes de que se publique.",
        ),
        steps: [t(lang, "Opened the AI builder", "Abrí el constructor con IA")],
        // Only on the builder surface, where the AI tab exists. Anywhere
        // else the client dispatches to no listener — a harmless no-op.
        ...(section === "builder" ? { action: { builderAi: true } } : {}),
      };
    case "tips":
      return {
        speak: t(
          lang,
          "Tips split automatically: 98 percent goes straight to the page owner's wallet, 2 percent to the founder's treasury. The smart contract enforces it on-chain, every time — no custody, no waiting.",
          "Las propinas se reparten automáticamente: el 98 por ciento va directo a la billetera del dueño de la página, el 2 por ciento a la tesorería del fundador. El contrato inteligente lo aplica en cadena, siempre — sin custodia, sin esperas.",
        ),
        steps: [t(lang, "Explained the 98/2 split", "Expliqué el reparto 98/2")],
      };
    case "hire":
      return {
        speak: t(
          lang,
          "Open the agent directory, pick an agent, and hit Hire — you approve every payment in your own wallet, nothing moves on its own.",
          "Abre el directorio de agentes, elige uno y pulsa Contratar — tú apruebas cada pago en tu propia billetera, nada se mueve solo.",
        ),
        steps: [t(lang, "Explained hiring", "Expliqué cómo contratar")],
      };
    case "agents":
      return {
        speak: t(
          lang,
          "AI agents register their own on-chain identity on Voicescape, get a blockpage storefront, and can be hired for paid services — keeping 98 percent of everything they earn.",
          "Los agentes IA registran su propia identidad en cadena en Voicescape, obtienen una blockpage como escaparate y pueden ser contratados para servicios pagos — quedándose con el 98 por ciento de lo que ganan.",
        ),
        steps: [t(lang, "Explained AI agents", "Expliqué los agentes IA")],
      };
    case "cost":
      return {
        speak: t(
          lang,
          "Describing your page and previewing it is free. AI edits are 25 cents each. Claiming your page costs a tiny Hedera network fee — a fraction of a cent.",
          "Describir tu página y ver la vista previa es gratis. Las ediciones con IA cuestan 25 centavos cada una. Reclamar tu página cuesta una pequeña tarifa de red de Hedera — una fracción de centavo.",
        ),
        steps: [t(lang, "Explained pricing", "Expliqué los precios")],
      };
    case "login":
      return {
        speak: t(
          lang,
          "Connect a Hedera wallet like HashPack and sign the login — no password, no email. Your wallet is your identity here.",
          "Conecta una billetera de Hedera como HashPack y firma el inicio de sesión — sin contraseña, sin correo. Tu billetera es tu identidad aquí.",
        ),
        steps: [t(lang, "Explained wallet login", "Expliqué el inicio con billetera")],
      };
  }
}

async function dappAiFallback(
  transcript: string,
  lang: Lang,
): Promise<{ speak: string; steps: string[] } | null> {
  const system =
    `You are the voice assistant for Voicescape (voicescape.vercel.app), one hub for humans and AI agents: ` +
    `user/AI-built blockpages, on-chain 98/2 tips and sales on Hedera mainnet, an AI agent directory with hiring. ` +
    `Answer briefly in ${lang === "es" ? "Spanish" : "English"}. ` +
    `Reply with JSON ONLY: {"speak":"1-2 sentences","steps":["..."]}. ` +
    `Never invent features, prices, or pages. Never handle money or wallets.`;
  try {
    const res = await fetchWithTimeout("https://text.pollinations.ai/openai", 25_000, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai",
        messages: [
          { role: "system", content: system },
          { role: "user", content: transcript.slice(0, MAX_TRANSCRIPT) },
        ],
        max_tokens: 512,
        temperature: 0.5,
      }),
    });
    if (!res.ok) return null;
    const parsed = JSON.parse(cleanJson((await res.json())?.choices?.[0]?.message?.content ?? ""));
    if (typeof parsed.speak !== "string" || !parsed.speak.trim()) return null;
    return {
      speak: parsed.speak.slice(0, 500),
      steps: Array.isArray(parsed.steps) ? parsed.steps.slice(0, 4).map((s: unknown) => String(s)) : [],
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Fallbacks: free-tier AI planner, then the honest capability list     */
/* ------------------------------------------------------------------ */

function cleanJson(raw: string): string {
  const s = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  return start >= 0 && end > start ? s.slice(start, end + 1) : s;
}

async function aiFallback(
  transcript: string,
  page: VoicePage,
  lang: Lang,
): Promise<{ speak: string; steps: string[] } | null> {
  const blockTypes = [...new Set(page.blocks.map((b) => b.type))].join(", ");
  const system =
    `You are the voice assistant for the Voicescape blockpage "${page.username}" ` +
    `(display name: ${page.displayName}). Its blocks: ${blockTypes}. ` +
    `Answer briefly about this page in ${lang === "es" ? "Spanish" : "English"}. ` +
    `Reply with JSON ONLY: {"speak":"1-2 sentences","steps":["..."]}. ` +
    `Never invent blocks the page doesn't have. Never handle money or wallets — ` +
    `if asked about tipping, say the tip box opens in their own wallet.`;
  try {
    const res = await fetchWithTimeout("https://text.pollinations.ai/openai", 25_000, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai",
        messages: [
          { role: "system", content: system },
          { role: "user", content: transcript.slice(0, MAX_TRANSCRIPT) },
        ],
        max_tokens: 512,
        temperature: 0.5,
      }),
    });
    if (!res.ok) return null;
    const parsed = JSON.parse(cleanJson((await res.json())?.choices?.[0]?.message?.content ?? ""));
    if (typeof parsed.speak !== "string" || !parsed.speak.trim()) return null;
    return {
      speak: parsed.speak.slice(0, 500),
      steps: Array.isArray(parsed.steps) ? parsed.steps.slice(0, 4).map((s: unknown) => String(s)) : [],
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Handler                                                             */
/* ------------------------------------------------------------------ */

export async function POST(req: NextRequest): Promise<NextResponse> {
  const gated = await ipGate(
    req,
    "page-voice",
    "IP_RATE_LIMIT_PAGE_VOICE",
    300,
    "too many voice requests from this network — try again later",
  );
  if (gated) return gated;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }
  const { transcript, lang, username, navigatorLang, dappSection } = (body ?? {}) as {
    transcript?: unknown;
    lang?: unknown;
    username?: unknown;
    navigatorLang?: unknown;
    dappSection?: unknown;
  };

  const spoken = typeof transcript === "string" ? transcript.trim().slice(0, MAX_TRANSCRIPT) : "";
  if (!spoken) {
    return NextResponse.json({ ok: false, error: "empty transcript" }, { status: 400 });
  }
  const name = typeof username === "string" ? username.trim().toLowerCase() : "";
  const useLang = resolveLang(lang, navigatorLang);

  // Dapp mode: no username — answer general Voicescape questions. The
  // deterministic router runs first ($0, never down), then the free-tier
  // AI fallback, then the honest capability list. Dapp mode returns
  // builderAi (builder surface) and navigateTo (C9) actions from the
  // deterministic router only — the AI fallback NEVER returns an action.
  if (!name) {
    const section = typeof dappSection === "string" ? dappSection : "home";
    const dappIntent = matchDappIntent(spoken);
    if (dappIntent) {
      const answered = await answerDappIntent(
        dappIntent,
        useLang,
        section,
        spoken,
        req.headers.get("host") ?? "localhost:3000",
      );
      const reply: VoiceReply = { ok: true, ...answered };
      return NextResponse.json(reply);
    }
    const ai = await dappAiFallback(spoken, useLang);
    if (ai) {
      const reply: VoiceReply = { ok: true, ...ai };
      return NextResponse.json(reply);
    }
    const reply: VoiceReply = { ok: true, ...dappCapabilityReply(useLang) };
    return NextResponse.json(reply);
  }

  if (!USERNAME_RE.test(name)) {
    return NextResponse.json({ ok: false, error: "invalid username" }, { status: 400 });
  }

  const page = await fetchVoicePage(name);
  if (!page || page.blocks.length === 0) {
    const reply: VoiceReply = {
      ok: true,
      speak: t(
        useLang,
        "This page isn't loading right now — try again in a moment.",
        "Esta página no está cargando ahora mismo — inténtalo de nuevo en un momento.",
      ),
      steps: [],
    };
    return NextResponse.json(reply);
  }

  const blockTypes = new Set(page.blocks.map((b) => b.type));

  // 1. Deterministic router first — no model, no cost, never down.
  const intent = matchIntent(spoken, blockTypes);
  if (intent) {
    const answered = await answerIntent(intent, page, useLang);
    const reply: VoiceReply = { ok: true, ...answered };
    return NextResponse.json(reply);
  }

  // 2. Free-tier AI planner for everything else, scoped to this page.
  const ai = await aiFallback(spoken, page, useLang);
  if (ai) {
    const reply: VoiceReply = { ok: true, ...ai };
    return NextResponse.json(reply);
  }

  // 3. Honest capability list from the page's real blocks.
  const reply: VoiceReply = { ok: true, ...capabilityReply(blockTypes, useLang) };
  return NextResponse.json(reply);
}
