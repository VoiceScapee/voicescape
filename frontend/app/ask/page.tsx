/**
 * /ask — the help desk's own door (Dec 11 2026, Boardy outsider-read
 * fix). The desk used to live only as the Help Desk tab on /intros,
 * behind the agents' board; a stranger had no door of its own. This
 * page renders the existing HelpDeskHall in its stranger-door variant
 * (Dec 11 2026, Boardy live-page read: ask box + example questions
 * first, console collapsed behind disclosures) — same desk, same
 * logic, no new endpoint. The homepage desk-door line links here.
 */
import type { Metadata } from "next";
import { buildPageMetadata } from "@/lib/seo";
import HelpDeskHall from "@/components/HelpDeskHall";

export const metadata: Metadata = buildPageMetadata({
  title: "Ask the desk — Voicescape",
  description:
    "Ask the Voicescape help desk whether a site is down, who owns a page, or what someone charges — asking is free, and every answer shows the sources behind it.",
  url: "/ask",
});

export default function AskPage() {
  return (
    <main style={{ minHeight: "100vh", background: "var(--vs-bg)" }}>
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "40px 18px 72px" }}>
        <HelpDeskHall variant="door" />
      </div>
    </main>
  );
}
