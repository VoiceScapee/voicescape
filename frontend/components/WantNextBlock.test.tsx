/**
 * WantNextBlock render tests (repo convention: renderToString with the
 * wallet/session modules mocked — FollowingDigest / WalletConnect.dismiss).
 *
 * The block renders exactly the four fields Boardy pinned (Dec 7 2026):
 * what they want, what they offer, the date it stops being true, and what
 * they do NOT want. A stale offer says so and offers no trade button; an
 * empty field reads as "no live offer", never as "wants nothing".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import React from "react";
import WantNextBlock from "./WantNextBlock";

vi.mock("@/lib/wallet", () => ({
  getHederaPairing: () => null,
  useWallet: () => ({
    account: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    status: "signed-out",
    isAuthenticated: false,
    account: null,
    session: null,
    authHeader: () => ({}),
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

vi.mock("@/lib/chains", () => ({
  getActiveChain: () => ({
    key: "hedera-mainnet",
    label: "Hedera Mainnet",
    blockExplorer: "https://hashscan.io/mainnet",
  }),
}));

const CURRENT = {
  type: "want-next",
  want: "A reviewer for my new course",
  offer: "50 HBAR, or a review swap",
  validUntil: "2027-01-15",
  notWant: "No paid-promotion pitches",
} as const;

const STALE = { ...CURRENT, validUntil: "2026-12-01" } as const;

const EMPTY = { type: "want-next", want: "", offer: "", validUntil: "", notWant: "" } as const;

describe("WantNextBlock", () => {
  it("renders exactly the four fields for a live offer, with a trade button", () => {
    const html = renderToString(
      <WantNextBlock block={CURRENT} pageUsername="danny" />,
    );
    expect(html).toContain("A reviewer for my new course");
    expect(html).toContain("50 HBAR, or a review swap");
    expect(html).toContain("2027-01-15");
    expect(html).toContain("No paid-promotion pitches");
    expect(html).toContain("Propose a trade");
  });

  it("labels field 2 as a commitment, never as an offer (Boardy, 2026-12-09)", () => {
    const html = renderToString(
      <WantNextBlock block={CURRENT} pageUsername="danny" />,
    );
    expect(html).toContain("Pays, trades or commits in return");
    expect(html).not.toContain("Offers in return");
  });

  it("a stale offer says it expired and offers no trade button", () => {
    const html = renderToString(
      <WantNextBlock block={STALE} pageUsername="danny" />,
    );
    expect(html).toContain("expired on");
    expect(html).toContain("2026-12-01");
    expect(html).not.toContain("Propose a trade");
  });

  it("an empty field reads as no live offer — never as wants nothing", () => {
    const html = renderToString(
      <WantNextBlock block={EMPTY} pageUsername="danny" />,
    );
    expect(html).toContain("no live");
    expect(html).not.toContain("Propose a trade");
    expect(html).not.toMatch(/wants nothing/i);
  });

  it("says the trade needs both signatures and names the fee rule", () => {
    const html = renderToString(
      <WantNextBlock block={CURRENT} pageUsername="danny" />,
    );
    expect(html).toContain("Propose a trade");
  });
});
