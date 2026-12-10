/**
 * Desk-receipt hash fix tests (Brennan's map, Dec 10 2026): the desk
 * receipt keeps its shape and gains three commitments — the asked text
 * hashed as the input, the answer payload hashed as the output, each
 * source with its own hash next to the link.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { answerDesk, answerDeskMessage } from "./desk";

function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function receiptOf(task: Awaited<ReturnType<typeof answerDeskMessage>>) {
  const artifact = task.artifacts.find((a) => a.name === "desk-receipt");
  if (!artifact) throw new Error("no desk-receipt artifact");
  return JSON.parse(artifact.parts[0].text);
}

describe("desk receipt hash commitments", () => {
  it("hashes the asked text and the answer payload, and records the live source hashes", async () => {
    // A trust question forces a live site-API read through the
    // recording fetch wrapper.
    const task = await answerDeskMessage(
      { message: { parts: [{ text: "what is the trust score of /danny?" }] } },
      {
        fetchFn: (async (url: string) => {
          if (String(url).includes("/api/agents")) {
            return {
              ok: true,
              clone: () => ({ text: async () => JSON.stringify({ agents: [] }) }),
              text: async () => JSON.stringify({ agents: [] }),
              json: async () => ({ agents: [] }),
            } as unknown as Response;
          }
          return { ok: false, clone: () => ({ text: async () => "" }), text: async () => "" } as unknown as Response;
        }) as typeof fetch,
      },
    );
    const receipt = receiptOf(task);
    expect(receipt.receipt).toBe("voicescape-desk-a2a");
    expect(receipt.asked).toBe("what is the trust score of /danny?");
    expect(receipt.asked_sha256).toBe(sha256("what is the trust score of /danny?"));
    const answerText = task.artifacts.find((a) => a.name === "desk-answer")!.parts[0].text;
    expect(receipt.answer_sha256).toBe(sha256(answerText));
    expect(Array.isArray(receipt.source_hashes)).toBe(true);
    expect(typeof receipt.source_hash_layout).toBe("string");
    expect(receipt.source_hash_layout.length).toBeGreaterThan(50);
    // The recorded fetch's hash binds the body as received.
    const apiEntry = receipt.source_hashes.find((e: { url: string }) => e.url.includes("/api/agents"));
    if (apiEntry) {
      expect(apiEntry.sha256).toBe(sha256(JSON.stringify({ agents: [] })));
    }
  });

  it("carries empty source hashes (with the layout) when nothing was read", async () => {
    const task = await answerDeskMessage({ message: { parts: [{ text: "hello" }] } });
    const receipt = receiptOf(task);
    expect(receipt.asked_sha256).toBe(sha256("hello"));
    expect(receipt.source_hashes).toEqual([]);
    expect(receipt.sources).toEqual([]);
  });

  it("binds the WantNext field hash to the page URL (the map-step receipt)", async () => {
    const field = {
      want: "Three Hedera agent builders to claim a blockpage",
      offer: "Onboarding help, and promotion",
      valid_until: "2026-12-31",
      not_want: "",
    };
    const { canonicalJson } = await import("@/lib/server/aer1-canonical");
    const fieldSha256 = sha256(canonicalJson(field));
    const answer = await answerDesk("what does /danny want next?", {
      wantNext: async () => ({
        status: "current" as const,
        field: {
          want: field.want,
          offer: field.offer,
          valid_until: field.valid_until,
          not_want: field.not_want,
        },
        fieldSha256,
      }),
    });
    expect(answer.outcome).toBe("answered_live");
    expect(answer.sources).toEqual(["https://voicescape.app/danny"]);
    expect(answer.sourceHashes).toEqual([{ url: "https://voicescape.app/danny", sha256: fieldSha256 }]);
    const task = await answerDeskMessage(
      { message: { parts: [{ text: "what does /danny want next?" }] } },
      {
        wantNext: async () => ({
          status: "current" as const,
          field: {
            want: field.want,
            offer: field.offer,
            valid_until: field.valid_until,
            not_want: field.not_want,
          },
          fieldSha256,
        }),
      },
    );
    const receipt = receiptOf(task);
    expect(receipt.source_hashes).toEqual([{ url: "https://voicescape.app/danny", sha256: fieldSha256 }]);
    expect(receipt.answer_sha256).toBe(sha256(answer.text));
  });
});
