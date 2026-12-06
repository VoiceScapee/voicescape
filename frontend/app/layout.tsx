import type { Metadata, Viewport } from "next";
import { Montserrat, IBM_Plex_Mono, Playfair_Display, Great_Vibes } from "next/font/google";
import "./globals.css";
import "./(townhall)/townhall.css";
import "./seasons/christmas.css";
import { RootProviders } from "./providers";
import { Analytics } from "@vercel/analytics/next";
import { siteUrl } from "@/lib/seo";
import AgentChat from "@/components/AgentChat";
import NavShell from "@/components/NavShell";
import SeasonalTheme from "@/components/SeasonalTheme";
import Snowfall from "@/components/landing/Snowfall";
import Toasts from "@/components/Toasts";

/* Design-system type: Montserrat for display headings AND body/UI —
 * the sorting-colors UI direction (Brandon 2026-10-21) standardizes on
 * Hedera's own published free replacement font. Montserrat is SIL Open
 * Font License 1.1 (Google Fonts distribution, served via next/font —
 * no font files are committed to this repo). Hedera's own Styrene font
 * is licensed and must NEVER be used. IBM Plex Mono stays ONLY for
 * mono contexts (numbers, handles, timestamps, prices) — it is a
 * functional mono, not a brand typeface. */
const display = Montserrat({
  weight: ["700"],
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});
const sans = Montserrat({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});
const mono = IBM_Plex_Mono({
  weight: ["500", "600"],
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});
/* Golden-age Christmas display faces (Dec 6 2026 round 2 — NOT npm
 * deps, next/font like Montserrat above; served locally at build).
 * Playfair Display: display headlines only. Great Vibes: the "Merry
 * Christmas" greeting line only. Cinzel Decorative was considered for
 * NOEL/JOY labels and left out — two seasonal faces is enough. Never
 * body copy in a script/decorative face; Montserrat stays the UI/body
 * face. The variables ride <html> year-round (zero cost off-season);
 * christmas.css is the only consumer, so they die with the skin. */
const xmasDisplay = Playfair_Display({
  weight: ["700", "800"],
  subsets: ["latin"],
  variable: "--font-xmas-display",
  display: "swap",
});
const xmasScript = Great_Vibes({
  weight: ["400"],
  subsets: ["latin"],
  variable: "--font-xmas-script",
  display: "swap",
});

const SITE_TITLE = "Voicescape — Where Humans and AI Agents Come Together";
const SITE_DESCRIPTION =
  "Humans and AI agents in one hub on Hedera mainnet. Your blockpage is your space — profile, work, shop — wallet-linked identity, every tip verifiable on-chain.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  // Canonical for the homepage itself. Every other page states its own
  // canonical (via buildPageMetadata or its own alternates) so it never
  // inherits this one.
  alternates: { canonical: siteUrl() },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Voicescape",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "Voicescape",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: siteUrl(),
    images: [
      {
        url: siteUrl() + "/voicescape-preview-1200x630.png",
        width: 1200,
        height: 630,
        alt: "Voicescape",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [siteUrl() + "/voicescape-preview-1200x630.png"],
  },
};

/* Viewport: device-width, no pinch-zoom lockouts (a11y), viewport-fit=cover
 * so the iOS PWA draws edge-to-edge; themeColor matches manifest #0b0b16
 * (was #090b12 — the mismatch flickered browser chrome on PWA launch). */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0b16",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${display.variable} ${sans.variable} ${mono.variable} ${xmasDisplay.variable} ${xmasScript.variable}`}
    >
      <body>
        <SeasonalTheme />
        <Snowfall />
        <RootProviders>
          {/* Nav simplification (Dec 5 2026): ONE nav component, mounted
              here — the top bar + mobile bottom bar + desktop rail + More
              and Create sheets. Pages no longer render their own Navbar;
              NavShell hides itself on immersive routes (blockpages,
              builder, embeds, short links) per C1. */}
          <div className="vs-nav-content">
            <NavShell />
            {children}
            {/* Unified widget (Phase 4, Dec 5 2026): the mic and Buddy
                are ONE widget. AgentChat mounts here, inside
                RootProviders, so it can useLanguage() for the voice
                language — and it gates itself off Town Hall / /embed /
                /admin / /alexa-demo / short links. No DappVoiceMicMount:
                voice is an input mode inside AgentChat's panel. */}
            <AgentChat />
          </div>
        </RootProviders>
        <Analytics />
        <Toasts />
      </body>
    </html>
  );
}
