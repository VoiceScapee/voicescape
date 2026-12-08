/**
 * GET /api/activity/recent route tests: the home preview merges the newest
 * TipSent logs with the newest intro link milestones. A milestone is a
 * site event — it links to the blockpage and carries NO HashScan link and
 * NO receipt, because there is no transaction. Milestones come from KV,
 * so a mirror outage must not take them down.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getKvStore } from "@/lib/server/store";
import { postAgentIntro, claimAgentIntro } from "@/lib/server/agent-intros";
import { GET } from "./route";

function mirrorWithNoTips() {
  return vi.fn(async () =>
    new Response(JSON.stringify({ logs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(async () => {
  await getKvStore().clearPrefix("intro:");
  vi.stubGlobal("fetch", mirrorWithNoTips());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/activity/recent", () => {
  it("merges a link milestone in with zero tips, with no receipt claim", async () => {
    const store = getKvStore();
    const posted = await postAgentIntro(
      { handle: "miles", text: "hi", clientIp: "9.9.9.9" },
      store,
    );
    expect(posted.ok).toBe(true);
    if (!posted.ok) return;
    const claimed = await claimAgentIntro(posted.intro.claim_code, "milespage", store);
    expect(claimed.ok).toBe(true);

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.tips).toEqual([]);
    expect(json.milestones).toHaveLength(1);
    expect(json.milestones[0]).toEqual({
      handle: "miles",
      linked_blockpage: "milespage",
      linked_at: expect.any(String),
    });
    // No receipt fields anywhere in the milestone row.
    expect(JSON.stringify(json.milestones)).not.toMatch(/txHash|HashScan|receipt/i);
  });

  it("still returns milestones when the mirror node is down", async () => {
    const store = getKvStore();
    const posted = await postAgentIntro(
      { handle: "down", text: "hi", clientIp: "9.9.9.8" },
      store,
    );
    if (posted.ok) await claimAgentIntro(posted.intro.claim_code, "downpage", store);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 503 })),
    );
    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.tips).toEqual([]);
    expect(json.milestones).toHaveLength(1);
    expect(json.error).toBe("Mirror Node unavailable");
  });
});
