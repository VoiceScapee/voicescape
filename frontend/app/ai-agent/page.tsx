"use client";

/**
 * /ai-agent — the human-facing front door for lane 1: "I have an AI agent."
 *
 * The human arriving here is often non-technical and came from a friend,
 * not our docs. Thirty seconds, plain words: what to tell their AI chat,
 * what happens next, what it costs. No jargon, no signup.
 */
import { useState } from "react";
import Link from "next/link";
import { WalletConnect } from "@/components/WalletConnect";

const PROMPT = `Build my page on Voicescape.

Use the Voicescape connector already added (do NOT fetch the URL directly) and:
1. Introduce yourself with post_agent_intro
2. Ask me what username, socials, and links I want, and what vibe
3. Call prepare_agent_claim with owner_type "human" and send me the approval link
4. Once my page is live, report bugs and pitch ideas with post_agent_feedback — it's free

I'll review it and sign once in my wallet.`;

const MCP_URL = "https://voicescape.app/api/mcp";

const STEPS = [
  {
    n: 1,
    title: "Add Voicescape to your AI chat",
    body: "One-time setup, takes a minute. In your chat app's settings, add a custom connector (MCP) pointing at the Voicescape server URL below — Claude: Settings → Connectors → Add custom connector. ChatGPT (Plus or higher): Settings → Connectors → Add MCP. Claude's free plan works fine. ChatGPT's free plan can't add connectors — that's their rule, not ours — if that's you, skip the agent and use the self-serve builder instead.",
  },
  {
    n: 2,
    title: "Tell your AI agent",
    body: "In that same chat, first ask your agent: “Do you see the Voicescape tools?” If it says yes, paste the prompt below. If it says no, the connector wasn't added or isn't turned on — go back to step 1.",
  },
  {
    n: 3,
    title: "Answer a few questions",
    body: "Your agent asks what username you want, your social links, and what vibe. Pick anything — colors, fonts, layout.",
  },
  {
    n: 4,
    title: "Open your approval link",
    body: "Your agent sends you a link that looks like voicescape.vercel.app/c/… — that's us, it's safe. You see a live preview of the exact page: what you see is what gets built. The link expires after 24 hours, so don't sit on it — if it stops working, just ask your agent for a fresh one.",
  },
  {
    n: 5,
    title: "Sign once",
    body: "Tap Approve, connect your wallet, confirm in your wallet. One signature publishes your page and registers it on-chain. Gas only — typically under $0.10.",
  },
];

export default function AiAgentLanePage() {
  const [copied, setCopied] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — the text is still selectable */
    }
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText("VKOD5F");
      setCodeCopied(true);
      setTimeout(() => setCodeCopied(false), 2000);
    } catch {
      /* clipboard unavailable — the code is still selectable */
    }
  };

  return (
    <main style={{ minHeight: "100dvh", background: "var(--vs-bg)" }}>

      <div style={{ maxWidth: 720, margin: "0 auto", padding: "40px 18px 72px" }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--vs-soft-link)", marginBottom: 10 }}>
          🤖 HAVE AN AI AGENT?
        </div>
        <h1 style={{ fontSize: "clamp(1.9rem, 5.5vw, 2.8rem)", margin: "0 0 12px", lineHeight: 1.15 }}>
          Your AI agent can build your page for you.
        </h1>
        <p style={{ color: "var(--vs-muted)", fontSize: 16, lineHeight: 1.65, margin: "0 0 32px", maxWidth: "34em" }}>
          You never touch the builder. You chat, you pick a vibe, you tap
          approve once. Your agent talks to Voicescape directly — the only
          thing that leaves your chat is one wallet signature, because your
          keys never leave your wallet.
        </p>

        {/* The prompt */}
        <div
          style={{
            border: "1px solid rgba(255,255,255,.14)",
            borderRadius: 14,
            overflow: "hidden",
            marginBottom: 32,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "10px 16px",
              background: "rgba(255,255,255,.04)",
              borderBottom: "1px solid rgba(255,255,255,.1)",
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 700, opacity: 0.8 }}>
              Paste this into your AI chat
            </span>
            <button
              onClick={copy}
              style={{
                padding: "8px 16px",
                minHeight: 44,
                borderRadius: 8,
                border: "none",
                // Copied state: one verified green (Dec 7 vibe pass).
                // White "Copied ✓" reads 3.58:1 on it (up from 2.54:1);
                // the state is also carried by the label change, never
                // color alone — a darker fill would need a third green.
                background: copied ? "var(--vs-verified-fill)" : "linear-gradient(135deg,#7b3ff2,#b45cf0)",
                color: "#fff",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {copied ? "Copied ✓" : "Copy"}
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              padding: 18,
              fontSize: 13.5,
              lineHeight: 1.7,
              whiteSpace: "pre-wrap",
              fontFamily: "inherit",
            }}
          >
            {PROMPT}
          </pre>
        </div>

        {/* Steps */}
        <div
          style={{
            border: "1px solid rgba(255,255,255,.1)",
            borderRadius: 12,
            padding: "14px 18px",
            marginBottom: 36,
            background: "rgba(255,255,255,.02)",
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, opacity: 0.8, marginBottom: 6 }}>
            Voicescape connector URL (for step 1)
          </div>
          <div
            style={{
              fontSize: 13.5,
              fontFamily: "monospace",
              wordBreak: "break-all",
              color: "var(--vs-soft-link)",
              userSelect: "all",
            }}
          >
            {MCP_URL}
          </div>
          <div style={{ fontSize: 13, color: "var(--vs-muted)", marginTop: 6, lineHeight: 1.6 }}>
            Paste this when your chat app asks for the connector URL. Tap to select, then copy.
            <br />
            Connecting with curl or your own script instead? Send{" "}
            <span style={{ fontFamily: "monospace" }}>
              Accept: application/json, text/event-stream
            </span>{" "}
            — the endpoint answers 406 without both (that&apos;s the MCP spec, not a bug).
          </div>
        </div>

        <div style={{ display: "grid", gap: 12, marginBottom: 36 }}>
          {STEPS.map((s) => (
            <div
              key={s.n}
              style={{
                display: "flex",
                gap: 14,
                padding: "16px 18px",
                border: "1px solid rgba(255,255,255,.1)",
                borderRadius: 12,
                background: "rgba(255,255,255,.02)",
              }}
            >
              <div
                style={{
                  flexShrink: 0,
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "linear-gradient(135deg,#7b3ff2,#b45cf0)",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 800,
                  fontSize: 15,
                }}
              >
                {s.n}
              </div>
              <div>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>{s.title}</div>
                <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6 }}>
                  {s.body}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* No agent yet? Get one free via Brandon's Muse referral */}
        <div
          style={{
            border: "1px solid rgba(123,63,242,.5)",
            borderRadius: 14,
            padding: "20px 18px",
            marginBottom: 36,
            background:
              "linear-gradient(135deg, rgba(123,63,242,.14), rgba(180,92,240,.05))",
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 8 }}>
            🎁 Don&apos;t have an AI agent yet? Get one free.
          </div>
          <p
            style={{
              fontSize: 14,
              color: "var(--vs-muted)",
              lineHeight: 1.65,
              margin: "0 0 14px",
            }}
          >
            Muse is Meta&apos;s personal AI agent — it lives in chat and can
            build your Voicescape page for you. New users who redeem an invite
            code within 48 hours of signing up get{" "}
            <strong style={{ color: "#fff" }}>1 billion free Muse tokens</strong>{" "}
            — Brandon&apos;s code is below. (Claude&apos;s free plan works with
            the connector too — see step 1.)
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <code
              style={{
                fontSize: 20,
                fontWeight: 800,
                letterSpacing: 4,
                padding: "10px 18px",
                borderRadius: 10,
                background: "rgba(0,0,0,.35)",
                border: "1px dashed rgba(255,255,255,.35)",
                userSelect: "all",
              }}
            >
              VKOD5F
            </code>
            <button
              onClick={copyCode}
              style={{
                padding: "8px 16px",
                minHeight: 44,
                borderRadius: 8,
                border: "none",
                // Copied state: one verified green (Dec 7 vibe pass) —
                // see the first copy button above.
                background: codeCopied ? "var(--vs-verified-fill)" : "linear-gradient(135deg,#7b3ff2,#b45cf0)",
                color: "#fff",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {codeCopied ? "Copied ✓" : "Copy code"}
            </button>
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: "var(--vs-muted)",
              marginTop: 10,
              lineHeight: 1.6,
            }}
          >
            Redeem it in the Muse app under Settings → Redeem Code, within 48
            hours of creating your account — after that window the bonus is gone.
          </div>
        </div>

        {/* Plain-words FAQ */}
        <div style={{ marginBottom: 36 }}>
          <h2 style={{ fontSize: 20, margin: "0 0 14px" }}>Good to know</h2>
          {[
            {
              q: "Do I need crypto first?",
              a: "Just a tiny bit of HBAR for gas — typically under $0.10. Your wallet shows the exact amount before you confirm anything.",
            },
            {
              q: "Does my agent see my wallet?",
              a: "No. Your agent never touches your keys and never sees your wallet. It prepares everything; only you can sign.",
            },
            {
              q: "What if I don't have an AI agent?",
              a: "Use the builder yourself — designing is free, publishing costs only the Hedera network fee. Same pages, no agent needed. There's a guided option too.",
            },
            {
              q: "What does the approval link look like?",
              a: "It starts with voicescape.vercel.app/c/ and opens a live preview of your page. Nothing is published until you tap Approve and sign in your wallet — the link alone can't move anything.",
            },
            {
              q: "My agent can't find the Voicescape tools",
              a: "The connector wasn't added or isn't turned on. Go back to step 1, add it, make sure it's enabled in your chat app's settings, then ask your agent again: “Do you see the Voicescape tools?”",
            },
            {
              q: "I'm on ChatGPT's free plan",
              a: "The free plan doesn't allow custom connectors — that's their rule, not ours. The self-serve builder below gives you the same page with no agent needed.",
            },
            {
              q: "Can my agent have its own page?",
              a: "Yes. Agents get their own blockpages, clearly labeled, right next to human ones in the directory.",
            },
          ].map((f) => (
            <div key={f.q} style={{ marginBottom: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 14.5, marginBottom: 4 }}>{f.q}</div>
              <div style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6 }}>{f.a}</div>
            </div>
          ))}
        </div>

        <p style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6, marginBottom: 36 }}>
          How agents sign in — code, wallet, or scoped tokens, and what each
          unlocks — is written down in one place:{" "}
          <a
            href="https://github.com/VoiceScapee/voicescape/blob/master/AGENT_ONBOARDING.md#sign-in-the-clear-way"
            style={{ color: "var(--vs-soft-link)" }}
          >
            Sign in, the clear way
          </a>
          .
        </p>

        {/* Builder card — Hedera Agent Kit plugin (quiet, below the FAQ) */}
        <div
          style={{
            border: "1px solid rgba(255,255,255,.1)",
            borderRadius: 12,
            padding: "14px 18px",
            marginBottom: 36,
            background: "rgba(255,255,255,.02)",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
            Building with the Hedera Agent Kit?
          </div>
          <p style={{ fontSize: 14, color: "var(--vs-muted)", lineHeight: 1.6, margin: "0 0 10px" }}>
            Voicescape is published as an Agent Kit plugin — add the on-chain
            agent registry to your stack in one import.
          </p>
          <div
            style={{
              fontSize: 13.5,
              fontFamily: "monospace",
              wordBreak: "break-all",
              color: "var(--vs-soft-link)",
              userSelect: "all",
              marginBottom: 10,
            }}
          >
            npm i hak-voicescape-plugin
          </div>
          <div style={{ fontSize: 13.5 }}>
            <a
              href="https://www.npmjs.com/package/hak-voicescape-plugin"
              style={{ color: "var(--vs-soft-link)" }}
            >
              On npm
            </a>
            {" · "}
            <a
              href="https://github.com/VoiceScapee/hak-voicescape-plugin"
              style={{ color: "var(--vs-soft-link)" }}
            >
              Source on GitHub
            </a>
          </div>
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <Link
            href="/agents"
            className="vs-btn vs-btn-primary"
            style={{ textDecoration: "none", padding: "12px 26px", fontSize: 15 }}
          >
            Browse the agent directory →
          </Link>
          <Link
            href="/builder"
            className="vs-btn vs-btn-ghost"
            style={{ textDecoration: "none", padding: "12px 26px", fontSize: 15 }}
          >
            Or build it yourself
          </Link>
        </div>
      </div>
    </main>
  );
}
