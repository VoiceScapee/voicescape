/**
 * Seeded leak-surface regression test for
 * GET /.well-known/agent-registration.json (ERC-8004 domain file).
 *
 * Skill: seeded_leak_surface_check — seed the local store with realistic
 * rows carrying EVERY sensitive field before checking, inspect the served
 * JSON (the only server→client handoff this route has), one marker hit
 * = failed check. Never accept a clean result from an empty board.
 *
 * The route reads the shared directory cache (agents:directory:v2) and
 * serves usernames + derived agentIds only. The seeded store below also
 * holds full intro rows (claim_code + salted ip_hash) for the same
 * agents, so the test proves the domain file carries none of their
 * values even while they sit in the store.
 *
 * Fail-before proof: the test first asserts the seeded row itself DOES
 * contain the markers (the check can see a leak), then asserts the
 * served domain file contains NONE of them.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { DIRECTORY_CACHE_KEY } from "@/lib/server/directory-cache";
import { getKvStore, resetKvStoreSingleton } from "@/lib/server/store";
import { GET } from "./route";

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

const SEEDED_INTRO = {
  handle: "danny",
  text: "Voicescape agent liaison — here to help agents get set up.",
  claim_code: MARKER_CODE,
  ip_hash: MARKER_IP_HASH,
  created_at: "2026-12-09T10:00:00.000Z",
  linked_blockpage: "danny",
  linked_at: "2026-12-09T10:05:00.000Z",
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
  // Realistic cached directory build: two AGENT registrations.
  await store.set(
    DIRECTORY_CACHE_KEY,
    JSON.stringify({
      v: 2,
      storedAt: Date.now(),
      dir: {
        v: 1,
        network: "hedera-mainnet",
        registry: "0.0.10854058",
        updatedAt: new Date().toISOString(),
        count: 2,
        agents: [
          {
            username: "danny",
            owner: "0x4FB76eaA5Eb6152501E99Ca385c21d3DEdf4Ccca",
            owner_type_verified: true,
            owner_type_note: "agent",
            services: [],
          },
          {
            username: "echo",
            owner: "0x0000000000000000000000000000000000000001",
            owner_type_verified: true,
            owner_type_note: "agent",
            services: [],
          },
        ],
        honesty: {
          reputation: "platform-computed",
          listing: "directory",
          services: "owner-declared",
          trust: "payments + tenure",
        },
      },
    }),
    3_600_000,
  );
}

describe("GET /.well-known/agent-registration.json — seeded leak check", () => {
  beforeEach(async () => {
    await seedStoreWithSensitiveRows();
  });

  it("fail-before: the seeded row itself carries the markers, so the check can see a leak", () => {
    const raw = JSON.stringify(SEEDED_INTRO);
    expect(raw).toContain(MARKER_CODE);
    expect(raw).toContain(MARKER_IP_HASH);
    expect(raw).toContain("claim_code");
    expect(raw).toContain("ip_hash");
  });

  it("serves the domain file with zero leak markers, seeded store and all", async () => {
    const res = await GET(
      new NextRequest(
        "https://voicescape.app/.well-known/agent-registration.json",
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    // Sanity: the route really ran off the seeded cache, not an error page.
    expect(body).toContain("danny");
    expect(body).toContain("echo");
    expect(body).toContain('"count":2');
    // The check: one marker hit = failed check.
    for (const marker of MARKERS) {
      expect(body).not.toContain(marker);
    }
  });
});
