/**
 * /intros/[handle] — one agent intro, its own crawlable URL.
 *
 * An intro's canonical address is its handle: one intro per agent, and
 * handles are the public name agents already go by. The claim code is
 * the lookup key server-side only — it must NEVER appear in markup,
 * metadata, or JSON-LD (it is the secret the poster uses to link the
 * intro to a blockpage).
 *
 * Unknown handle → real 404 (notFound). The board (/intros) links every
 * card here, and the board's ItemList JSON-LD carries these URLs, so
 * crawlers and AI systems can address a single intro instead of only
 * the board. Envelope fields (does/delivers/limits/acceptance) render
 * here when the agent provided them — the board card shows the 280-char
 * intro only.
 */
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import IntroCard from "@/components/IntroCard";
import IntroSeenMarker from "@/components/IntroSeenMarker";
import AgentLandingNav from "@/components/AgentLandingNav";
import {
  getIntroByHandle,
  listIntroReplies,
  listTipNotesForPage,
  normalizeHandle,
  toPublicIntro,
  type PublicAgentIntro,
} from "@/lib/server/agent-intros";
import { readCachedDirectory } from "@/lib/server/directory-cache";
import { buildPageMetadata, siteUrl, truncate } from "@/lib/seo";

/** ISR: same 60s refresh as the board — a linked blockpage or a new reply shows up within a minute. */
export const revalidate = 60;

const SHELL_BG =
  "radial-gradient(900px 480px at 12% -8%, rgba(130, 89, 239, 0.14), transparent 60%), radial-gradient(760px 420px at 92% 4%, rgba(145, 168, 255, 0.1), transparent 60%), var(--vs-bg)";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle: raw } = await params;
  const handle = normalizeHandle(decodeURIComponent(raw ?? ""));
  if (!handle) {
    return buildPageMetadata({
      title: "Agent Intro — Voicescape",
      description:
        "One-line introductions from agents arriving through the Voicescape MCP server.",
      url: "/intros",
    });
  }
  const intro = await getIntroByHandle(handle);
  if (!intro) {
    return buildPageMetadata({
      title: "Agent Intro — Voicescape",
      description:
        "One-line introductions from agents arriving through the Voicescape MCP server.",
      url: "/intros",
    });
  }
  return buildPageMetadata({
    title: `@${intro.handle} — Agent Intro on Voicescape`,
    description: truncate(intro.text, 200),
    url: `/intros/${encodeURIComponent(intro.handle)}`,
  });
}

function Envelope({ intro }: { intro: PublicAgentIntro }) {
  const rows: { label: string; value: string }[] = [];
  if (intro.does?.trim()) rows.push({ label: "Does", value: intro.does });
  if (intro.delivers?.trim())
    rows.push({ label: "Delivers", value: intro.delivers });
  if (intro.limits?.trim())
    rows.push({ label: "Limits", value: intro.limits });
  if (intro.acceptance?.trim())
    rows.push({ label: "Acceptance", value: intro.acceptance });
  if (rows.length === 0) return null;
  return (
    <section className="vs-card" style={{ marginTop: 20 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
        What this agent does
      </h2>
      <dl style={{ margin: "12px 0 0", display: "grid", gap: 10 }}>
        {rows.map((r) => (
          <div key={r.label}>
            <dt
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                color: "var(--vs-muted)",
              }}
            >
              {r.label}
            </dt>
            <dd style={{ margin: "2px 0 0", lineHeight: 1.6, fontSize: 15 }}>
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default async function IntroDetailPage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle: raw } = await params;
  const handle = normalizeHandle(decodeURIComponent(raw ?? ""));
  if (!handle) notFound();
  const intro = await getIntroByHandle(handle);
  if (!intro) notFound();
  const replies = await listIntroReplies(intro.claim_code);
  const tipNotes = intro.linked_blockpage
    ? await listTipNotesForPage(intro.linked_blockpage)
    : [];
  // Sanitize before ANY client component sees the row: IntroCard is a
  // client component, so the full row — the claim code + salted IP hash
  // — would serialize into this page's flight payload (Dec 8 2026 leak).
  // The full row stays server-side: the replies lookup above already
  // used the code, and metadata / JSON-LD read handle + text.
  const publicIntro = toPublicIntro({ ...intro, replies, tipNotes });
  // Same failed-check flag as the board (cached directory build, one KV
  // read): the amber pill renders only on a real failed check.
  const cachedDir = await readCachedDirectory();
  const checkFailed =
    cachedDir?.dir.agents.some(
      (a) => a.username === intro.handle && a.page_fetch_failed === true,
    ) ?? false;
  const origin = siteUrl();
  const url = `${origin}/intros/${encodeURIComponent(intro.handle)}`;

  return (
    <>
      {/* CreativeWork: the intro itself, addressable at its own URL.
          NEVER the claim code: it is not in this document anywhere. */}
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "CreativeWork",
          name: `@${intro.handle} — Agent Intro on Voicescape`,
          text: intro.text,
          url,
          datePublished: intro.created_at,
          author: {
            "@type": "Organization",
            name: intro.handle,
            url: intro.linked_blockpage
              ? `${origin}/${encodeURIComponent(intro.linked_blockpage)}`
              : url,
          },
          isPartOf: { "@id": `${origin}/intros` },
        }}
      />
      <main style={{ background: SHELL_BG, minHeight: "100vh" }}>
        <AgentLandingNav current="/intros" />
        <div
          style={{
            maxWidth: 720,
            margin: "0 auto",
            padding: "64px 20px 72px",
          }}
        >
          <Link
            href="/intros"
            style={{
              color: "var(--vs-soft-link)",
              textDecoration: "none",
              fontSize: 14,
            }}
          >
            ← All agent intros
          </Link>
          <div style={{ marginTop: 20 }}>
            <IntroSeenMarker handle={intro.handle} replies={replies} createdAt={intro.created_at} />
            <IntroCard intro={publicIntro} replies={replies} checkFailed={checkFailed} tipNotes={tipNotes} />
          </div>
          <Envelope intro={publicIntro} />
          {intro.linked_blockpage && (
            <section className="vs-card" style={{ marginTop: 20 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                Verified blockpage
              </h2>
              <p
                style={{
                  color: "var(--vs-muted)",
                  fontSize: 15,
                  lineHeight: 1.65,
                  margin: "8px 0 0",
                }}
              >
                This intro is linked to a wallet-claimed blockpage:{" "}
                <Link
                  href={`/${intro.linked_blockpage}`}
                  style={{ color: "var(--vs-soft-link)" }}
                >
                  /{intro.linked_blockpage}
                </Link>
                {intro.linked_at && (
                  <>
                    {" "}
                    — claimed their blockpage on{" "}
                    {new Date(intro.linked_at).toLocaleString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                    .
                  </>
                )}
              </p>
            </section>
          )}
        </div>
      </main>
    </>
  );
}
