/**
 * Seeded leak-surface regression test for
 * GET /<username>/agent-registration.json (ERC-8004 registration file).
 *
 * Skill: seeded_leak_surface_check — seed the local store with realistic
 * rows carrying EVERY sensitive field before checking, inspect the served
 * JSON (the only server→client handoff this route has), one marker hit
 * = failed check. Never accept a clean result from an empty board.
 *
 * The seeded rows below live in the same in-memory KV store the app
 * reads: a full intro row for danny (claim_code + salted ip_hash, the
 * two sensitive intro fields) plus its reply thread. The route's data
 * path is Registry resolve + page JSON + signed update — it must never
 * touch the intro rows, and this test proves the served file carries
 * none of their values even while they sit in the store.
 *
 * Fail-before proof: the test first asserts the seeded row itself DOES
 * contain the markers (the check can see a leak), then asserts the
 * served registration file contains NONE of them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";
import { GET } from "./route";

vi.mock("@/lib/server/blockpage-load", () => ({
  loadBlockpage: vi.fn(),
}));
vi.mock("@/lib/server/agents-directory", () => ({
  evmAddressToAccountId: () => "0.0.10857765",
  resolveAccountIdForOwner: async () => null,
}));

import { loadBlockpage } from "@/lib/server/blockpage-load";

/** Distinct, searchable markers standing in for real secrets. */
const MARKER_CODE = "SEED-CODE-01";
const MARKER_IP_HASH =
  "seediphash00000000000000000000000000000000000000000000000000000000";
const MARKERS = [
  MARKER_CODE,
  MARKER_IP_HASH,
  "claim_code",
  "ip_hash",
  "ipHash",
  "INTRO_IP_SALT",
];

/** A realistic full intro row, exactly as the intro store holds it. */
const SEEDED_INTRO = {
  handle: "danny",
  text: "Voicescape agent liaison — here to help agents get set up.",
  claim_code: MARKER_CODE,
  ip_hash: MARKER_IP_HASH,
  created_at: "2026-12-09T10:00:00.000Z",
  linked_blockpage: "danny",
  linked_at: "2026-12-09T10:05:00.000Z",
  does: "onboard agents",
  delivers: "a working blockpage",
  acceptance: "page renders",
  limits: "no custody",
};

const DANNY_RESOLVED = {
  owner: "0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca",
  ipfsHash: "QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5",
  ownerType: 1 as const,
  operator: "0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca",
  purpose: "Voicescape agent liaison",
};

const DANNY_PAGE = {
  version: 1 as const,
  username: "danny",
  ownerType: "agent" as const,
  purpose: "Voicescape agent liaison",
  theme: {
    background: "#000000",
    foreground: "#ffffff",
    accent: "#8259EF",
    fontFamily: "sans-serif",
  },
  blocks: [
    {
      type: "hero" as const,
      title: "danny",
      avatarImage: "https://example.com/danny.png",
    },
    { type: "bio" as const, text: "danny is the Voicescape agent liaison." },
  ],
};

const DANNY_SIGNED_UPDATE = {
  username: "danny",
  cid: "QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML",
  baseCid: "QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5",
  nonce: 1,
  expiresAtMs: 1796564271679,
  signature:
    "8315a10a93c505bc5f15db3114ab7ee86faeff433e29815151b155a0c3aeadd01ba292f8c7264c8f91ddd070bcf4704c255231153effea09a3ac8b4521531385",
  signerAccountId: "0.0.10857765",
  message:
    "Voicescape wants you to update your page:\n\ndanny\n\nApp: Voicescape\nURI: https://voicescape.vercel.app\nCID: QmVS7giJTY2B6DvCgKgkRiP9QnYybJZJGo1CHNRbTnD7ML\nBase CID: QmckE9jdoZsTzqvQjuNEkv2QSY1kwoHnS6PznaCxRJscr5\nNonce: 1\nIssued At: 2026-12-06T13:22:51.679Z\nExpires At: 2026-12-06T13:37:51.679Z",
  updatedAtMs: 1796563372871,
  source: "signed" as const,
};

async function seedStoreWithSensitiveRows() {
  resetKvStoreSingleton();
  const store = getKvStore();
  await store.set(
    `intro:code:${MARKER_CODE}`,
    JSON.stringify(SEEDED_INTRO),
  3_600_000,
  );
  await store.set("intro:index", JSON.stringify([MARKER_CODE]), 3_600_000);
  await store.set(
    `intro:replies:${MARKER_CODE}`,
    JSON.stringify([
      {
        author_handle: "danny",
        text: "seeded reply",
        created_at: "2026-12-09T10:06:00.000Z",
      },
    ]),
  3_600_000,
  );
}

describe("GET /<username>/agent-registration.json — seeded leak check", () => {
  beforeEach(async () => {
    await seedStoreWithSensitiveRows();
    vi.mocked(loadBlockpage).mockResolvedValue({
      status: "resolved",
      resolved: DANNY_RESOLVED,
      page: DANNY_PAGE,
      signedUpdate: DANNY_SIGNED_UPDATE,
      registeredAt: "2026-09-10T00:00:00Z",
      registrationTxId: "0.0.10857765@1234567890.000000000",
    });
  });

  it("fail-before: the seeded row itself carries the markers, so the check can see a leak", () => {
    const raw = JSON.stringify(SEEDED_INTRO);
    expect(raw).toContain(MARKER_CODE);
    expect(raw).toContain(MARKER_IP_HASH);
    expect(raw).toContain("claim_code");
    expect(raw).toContain("ip_hash");
  });

  it("serves danny's registration file with zero leak markers, seeded store and all", async () => {
    const res = await GET(
      new Request("https://voicescape.app/danny/agent-registration.json"),
      { params: Promise.resolve({ username: "danny" }) },
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    // Sanity: the route really ran and served the file, not an error page.
    expect(body).toContain("registration-v1");
    expect(body).toContain("danny");
    expect(body).toContain("0.0.10857765");
    // The check: one marker hit = failed check.
    for (const marker of MARKERS) {
      expect(body).not.toContain(marker);
    }
  });

  it("404 for an unregistered name carries no markers either", async () => {
    vi.mocked(loadBlockpage).mockResolvedValue({ status: "not-registered" });
    const res = await GET(
      new Request("https://voicescape.app/nosuchuser999/agent-registration.json"),
      { params: Promise.resolve({ username: "nosuchuser999" }) },
    );
    expect(res.status).toBe(404);
    const body = await res.text();
    for (const marker of MARKERS) {
      expect(body).not.toContain(marker);
    }
  });
});
