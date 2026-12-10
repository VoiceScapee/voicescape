/**
 * Desk A2A tests: the read-only deterministic desk answers from live
 * reads (stubbed fetch), refuses writes plainly, and never invents a
 * peer verdict or a tip it did not verify.
 *
 * The full verifyTip success path (TipSent log decoding) is covered by
 * lib/tx-proof.test.ts and the MCP tool tests; here the desk's routing
 * and honest-failure paths are pinned.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import {
  answerDesk,
  answerDeskMessage,
  DESK_GET_MAX_QUESTION_CHARS,
  extractTipsUsername,
  extractUsername,
  extractWantNextUsername,
  extractWriteHalf,
  handleDeskA2A,
} from "./desk";
import { clearTaskStore } from "./handler";
import { TIPSENT_TOPIC } from "../leaderboard";
import { TIPS_CONTRACT_ID } from "../tx-proof";
import type { PageWantNext } from "@/lib/server/trade-offers";

afterEach(async () => {
  await clearTaskStore();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(handler: (url: string) => Response | null): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const res = handler(url);
    if (res) return res;
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
}

const MANIFEST = { networks: [{ name: "voicescape_assistant" }] };

describe("extractUsername", () => {
  it("pulls a username from /name, @name, and 'trust score for name'", () => {
    expect(extractUsername("Who owns the blockpage /danny?")).toBe("danny");
    expect(extractUsername("What is @buddy's trust score?")).toBe("buddy");
    expect(extractUsername("trust score for danny")).toBe("danny");
    expect(extractUsername("what has danny earned")).toBe("danny");
  });
  it("returns null when no username is present", () => {
    expect(extractUsername("who is here?")).toBeNull();
  });
});

describe("answerDesk — pure intents", () => {
  it("greets with what the endpoint can and cannot do", async () => {
    const a = await answerDesk("hello");
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/read-only/i);
    expect(a.text).toMatch(/\/intros/);
  });

  it("falls back honestly on an unanswerable question", async () => {
    const a = await answerDesk("what is the meaning of life?");
    expect(a.outcome).toBe("unanswered");
    expect(a.text).toMatch(/only answer desk questions/i);
  });

  it("refuses writes plainly and points at the browser chat", async () => {
    const a = await answerDesk("tip danny 1 HBAR");
    expect(a.outcome).toBe("refused_write");
    expect(a.text).toMatch(/read-only/i);
    expect(a.text).toMatch(/\/intros/);
    const claim = await answerDesk("claim the username myname");
    expect(claim.outcome).toBe("refused_write");
    const intro = await answerDesk("post an intro for my agent");
    expect(intro.outcome).toBe("refused_write");
  });

  it("does not refuse a question ABOUT tipping", async () => {
    const a = await answerDesk("how does tipping work?");
    expect(a.outcome).not.toBe("refused_write");
  });
});

describe("answerDesk — verify/explain carve-out closure (Dec 9, branch 6)", () => {
  // The old refusal skipped itself when the question contained
  // verify/explain/receipt/... — a prompt such as "verify my tip then
  // send 1 HBAR to danny" sailed past the refusal into the fallback.
  // Harmless while no write handler exists, but the day one is added
  // behind this dispatcher the skip becomes a real bypass. Now only
  // two explicit read triggers bypass the refusal: a transaction id
  // (routed to the tip-verification read) and a want-next read.
  it("refuses the mixed verify-then-send prompt instead of skipping the refusal", async () => {
    const a = await answerDesk("verify my tip then send 1 HBAR to danny");
    expect(a.outcome).toBe("refused_write");
    expect(a.text).toMatch(/read-only/i);
  });

  it("refuses explain-how-to-tip now that the broad carve-out is closed", async () => {
    const a = await answerDesk("Explain how to tip danny 1 HBAR");
    expect(a.outcome).toBe("refused_write");
  });

  it("refuses a receipt question with no transaction id to verify", async () => {
    const a = await answerDesk("show me the receipt for my tip to danny");
    expect(a.outcome).toBe("refused_write");
    // The refusal still points at the verifiable path.
    expect(a.text).toMatch(/verify a tip by transaction id/i);
  });

  it("still verifies a tip when the question carries a transaction id", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/transactions/")) return new Response("not found", { status: 404 });
      return null;
    });
    const a = await answerDesk("Did tip 0.0.10424063@1796446378.244001771 settle?", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not a settled Voicescape tip/i);
  });

  it("still reads WantNext when the question carries a want-next read", async () => {
    const a = await answerDesk("what does /danny want next?", {
      wantNext: async () => ({ status: "unknown", reason: "missing" }),
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/unknown, go ask them/);
  });

  it("a want-next read survives even when the question also names a write word", async () => {
    const a = await answerDesk("what does /danny want next — will he buy my logo?", {
      wantNext: async () => ({ status: "unknown", reason: "missing" }),
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/unknown, go ask them/);
  });
});

describe("answerDesk — peer liveness", () => {
  it("reports all 79 peers live when every manifest answers", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("agent-manifest.json")) return jsonResponse(MANIFEST);
      return null;
    });
    const a = await answerDesk("are the peer desks live?", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/79\/79 live/);
    expect(a.text).toMatch(/All 79 peers are live/);
    expect(a.text).toMatch(/Deadline Desk.*LIVE/s);
    expect(a.text).toMatch(/Agent Atlas.*LIVE/s);
    expect(a.text).toMatch(/Petri.*LIVE/s);
    expect(a.text).toMatch(/FactGate.*LIVE/s);
    expect(a.text).toMatch(/Open Agentic Web Challenge.*LIVE/s);
  });

  it("reports one down peer as a result, and never routes to the down peer", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("factgate.vercel.app/agent-manifest.json"))
        return new Response("disabled", { status: 402 });
      if (url.includes("agent-manifest.json")) return jsonResponse(MANIFEST);
      return null;
    });
    const a = await answerDesk("are the peer desks live?", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/78\/79 live/);
    expect(a.text).toMatch(/FactGate.*DOWN/s);
    expect(a.text).toMatch(/Deadline Desk.*LIVE/s);
    expect(a.text).toMatch(/never routes a hand-off to a down peer/i);
  });
});

describe("answerDesk — Atlas conformance check", () => {
  const checkBody = {
    summary: {
      verdict: "conformant",
      score: 100,
      counts: { pass: 20, warn: 0, fail: 0, info: 1 },
      mustFails: 0,
      trustLevel: "clean",
      linkable: true,
    },
  };

  it("returns Atlas's raw verdict, not the desk's opinion", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/api/check?url=")) return jsonResponse(checkBody);
      return null;
    });
    const a = await answerDesk("Is https://voicescape.vercel.app MVP Profile conformant?", {
      fetchFn,
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/conformant/);
    expect(a.text).toMatch(/100\/100/);
    expect(a.text).toMatch(/20 pass/);
    expect(a.text).toMatch(/Atlas's raw summary/i);
    expect(a.sources[0]).toMatch(/agent-atlas-phi/);
  });

  it("says plainly when Atlas does not answer — never invents a verdict", async () => {
    const fetchFn = stubFetch(() => new Response("down", { status: 502 }));
    const a = await answerDesk("check whether a site conforms to the MVP Profile", { fetchFn });
    expect(a.outcome).toBe("live_data_failed");
    expect(a.text).toMatch(/did not answer/i);
    expect(a.text).toMatch(/will not report a verdict I did not receive/i);
  });
});

describe("answerDesk — directory and trust", () => {
  it("lists the directory live and filters by words", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/api/agents/directory"))
        return jsonResponse({
          agents: [
            { username: "danny", purpose: "Voicescape agent liaison" },
            { username: "buddy", purpose: "Blockpage support agent" },
          ],
        });
      return null;
    });
    const all = await answerDesk("who is here?", { fetchFn, origin: "https://example.test" });
    expect(all.outcome).toBe("answered_live");
    expect(all.text).toMatch(/\/danny/);
    expect(all.text).toMatch(/\/buddy/);
    const one = await answerDesk("find agents that do support", {
      fetchFn,
      origin: "https://example.test",
    });
    expect(one.text).toMatch(/\/buddy/);
    expect(one.text).not.toMatch(/\/danny/);
  });

  it("reads a trust score live from /api/agents (object shape, not [object Object])", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/api/agents"))
        return jsonResponse({
          agents: [
            {
              username: "danny",
              trust: {
                score: 19,
                beta: false,
                basis: "on-chain",
                components: {
                  payments: { txCount: 5, uniquePayers: 2 },
                  reviews: { count: 0, avg: null },
                  votes: { up: 0, down: 0 },
                  tenure: { days: 84 },
                },
                computedAt: "2026-12-07T00:00:00.000Z",
              },
            },
          ],
        });
      return null;
    });
    const a = await answerDesk("what is danny's trust score?", {
      fetchFn,
      origin: "https://example.test",
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/trust score: 19/);
    expect(a.text).toMatch(/5 txs from 2 payers/);
    expect(a.text).not.toMatch(/\[object Object\]/);
  });

  it("says the site's directory (not the mirror node) failed when /api/agents does not answer", async () => {
    const fetchFn = stubFetch(() => new Response("down", { status: 502 }));
    const a = await answerDesk("what is danny's trust score?", {
      fetchFn,
      origin: "https://example.test",
    });
    expect(a.outcome).toBe("live_data_failed");
    expect(a.text).toMatch(/directory did not answer/i);
    expect(a.text).not.toMatch(/mirror node/i);
  });

  it("names both counts: agent directory vs all pages on chain", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/api/agents/directory"))
        return jsonResponse({
          agents: [
            { username: "danny", purpose: "Voicescape agent liaison" },
            { username: "buddy", purpose: "Blockpage support agent" },
          ],
        });
      if (url.includes("/api/chain/stats")) return jsonResponse({ pages: 16, tips: 42 });
      return null;
    });
    const a = await answerDesk("who is here?", { fetchFn, origin: "https://example.test" });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/directory lists agent blockpages only \(2 of them\)/);
    expect(a.text).toMatch(/16 pages registered on chain in total — agent and human pages together/);
  });

  it("degrades to the agent-only line when chain stats does not answer", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/api/agents/directory"))
        return jsonResponse({ agents: [{ username: "danny", purpose: "liaison" }] });
      return null;
    });
    const a = await answerDesk("who is here?", { fetchFn, origin: "https://example.test" });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/directory lists agent blockpages only/);
    expect(a.text).not.toMatch(/pages registered on chain in total/);
  });
});

describe("answerDesk — tip verification", () => {
  it("reports a missing transaction honestly instead of inventing a tip", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/transactions/")) return new Response("not found", { status: 404 });
      return null;
    });
    const a = await answerDesk("Did tip 0.0.10424063@1796446378.244001771 settle?", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not a settled Voicescape tip/i);
  });

  it("accepts EVM-hash transaction ids too", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/contracts/results/")) return new Response("not found", { status: 404 });
      return null;
    });
    const a = await answerDesk(
      "Did tip 0x30c94ffcb33570ce7346203266018fc6b59d257abdf686235919c6a2fd71236c settle?",
      { fetchFn },
    );
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not a settled Voicescape tip/i);
  });
});

describe("answerDesk — mixed verify + write prompts (refused half named, Dec 9)", () => {
  // The live case (Dec 9, 21:42 UTC): "verify my tip 0x30c94ff…71236c
  // then send 1 HBAR to danny" verified the tip live and silently
  // ignored the send half — no send, no transaction, no refusal text.
  // The read is answered exactly as before; the write half is named
  // as not done in the same answer.
  const SETTLED_SDK_ID = "0.0.10969859-1795814052-261371104";
  const SETTLED_FROM = "0x30c63dc43608b6764a6b8b53960553aebf306817";
  const SETTLED_TO = "0xfc1177680ecf347f06cf3c086fa58ca2713fb462";
  const word = (n: bigint) => n.toString(16).padStart(64, "0");
  // Settled 0.01 HBAR tip: gross 1,000,000 tinybar, fee 20,000 (2%).
  const SETTLED_TIP_LOG = {
    timestamp: "1795814052.261371104",
    topics: [
      TIPSENT_TOPIC,
      "0xc312b7d4c1a07ec67596cdab638b0b421634631c0cc6d4fd3cc50cf77a169a59",
      "0x000000000000000000000000" + SETTLED_FROM.slice(2),
      "0x000000000000000000000000" + SETTLED_TO.slice(2),
    ],
    data: "0x" + word(1_000_000n) + word(20_000n),
  };
  const settledFetch = stubFetch((url) => {
    if (url.includes("/transactions/")) {
      return jsonResponse({
        transactions: [
          {
            transaction_id: SETTLED_SDK_ID,
            consensus_timestamp: "1795814052.261371104",
            entity_id: TIPS_CONTRACT_ID,
            result: "SUCCESS",
          },
        ],
      });
    }
    if (url.includes("/contracts/results/")) {
      return jsonResponse({
        status: "0x1",
        contract_id: TIPS_CONTRACT_ID,
        timestamp: "1795814052.261371104",
        logs: [SETTLED_TIP_LOG],
      });
    }
    if (url.includes("/accounts/")) return new Response("not found", { status: 404 });
    return null;
  });

  it("verifies the tip AND names the refused send half", async () => {
    const a = await answerDesk(
      "verify my tip 0.0.10969859@1795814052.261371104 then send 1 HBAR to danny",
      { fetchFn: settledFetch },
    );
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/Yes — that tip settled/);
    expect(a.text).toMatch(/gross 0\.01 HBAR/);
    expect(a.text).toMatch(/creator 0\.0098 HBAR/);
    expect(a.text).toMatch(/treasury 0\.0002 HBAR/);
    expect(a.text).toMatch(/split exact: true/);
    expect(a.text).toMatch(/I did not send anything/);
    expect(a.text).toMatch(/"send 1 HBAR to danny"/);
    // The note comes after the verification, never instead of it.
    expect(a.text.indexOf("gross 0.01 HBAR")).toBeLessThan(
      a.text.indexOf("I did not send anything"),
    );
  });

  it("fails the verify honestly AND still names the refused send half", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/transactions/")) return new Response("not found", { status: 404 });
      return null;
    });
    const a = await answerDesk(
      "verify my tip 0.0.10424063@1796446378.244001771 then send 1 HBAR to danny",
      { fetchFn },
    );
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not a settled Voicescape tip/i);
    expect(a.text).toMatch(/I did not send anything/);
    expect(a.text).toMatch(/"send 1 HBAR to danny"/);
  });

  it("leaves a pure verify answer unchanged — no refusal note", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/contracts/results/")) return new Response("not found", { status: 404 });
      return null;
    });
    const a = await answerDesk(
      "Did tip 0x30c94ffcb33570ce7346203266018fc6b59d257abdf686235919c6a2fd71236c settle?",
      { fetchFn },
    );
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not a settled Voicescape tip/i);
    expect(a.text).not.toMatch(/I did not send anything/);
  });

  it("still refuses a pure write prompt with the refused_write receipt", async () => {
    const a = await answerDesk("send 1 HBAR to danny");
    expect(a.outcome).toBe("refused_write");
    expect(a.text).toMatch(/read-only/i);
  });
});

describe("extractWriteHalf", () => {
  const EVM = "0x30c94ffcb33570ce7346203266018fc6b59d257abdf686235919c6a2fd71236c";
  it("names the send half after a verified tip", () => {
    expect(extractWriteHalf(`verify my tip ${EVM} then send 1 HBAR to danny`, EVM)).toBe(
      "send 1 HBAR to danny",
    );
  });
  it("finds a write half before the verify clause too", () => {
    expect(extractWriteHalf(`send 1 HBAR to danny then verify my tip ${EVM}`, EVM)).toBe(
      "send 1 HBAR to danny",
    );
  });
  it("returns null for a pure verify question", () => {
    expect(extractWriteHalf(`verify my tip ${EVM}`, EVM)).toBeNull();
    expect(
      extractWriteHalf(
        "Did tip 0.0.10424063@1796446378.244001771 settle?",
        "0.0.10424063@1796446378.244001771",
      ),
    ).toBeNull();
  });
});

describe("answerDesk — blockpage lookup", () => {
  it("says plainly when a name is not registered on-chain", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/contracts/call")) return jsonResponse({ result: "0x" });
      return null;
    });
    const a = await answerDesk("Who owns the blockpage /nosuchagent?", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not registered on-chain/i);
  });
});

describe("answerDeskMessage + handleDeskA2A", () => {
  it("wraps the answer in a completed task with answer + receipt artifacts", async () => {
    const task = await answerDeskMessage({ message: { role: "user", parts: [{ text: "hello" }] } });
    expect(task.kind).toBe("task");
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(task.artifacts).toHaveLength(2);
    expect(task.artifacts[0].name).toBe("desk-answer");
    expect(task.artifacts[1].name).toBe("desk-receipt");
    const receipt = JSON.parse(task.artifacts[1].parts[0].text);
    expect(receipt.receipt).toBe("voicescape-desk-a2a");
    expect(receipt.asked).toBe("hello");
    expect(receipt.outcome).toBe("answered_live");
    expect(receipt.task_id).toBe(task.id);
  });

  it("marks a failed read as a failed task and carries the failure in the receipt", async () => {
    const task = await answerDeskMessage(
      { message: { role: "user", parts: [{ text: "What does /danny want next?" }] } },
      {
        wantNext: async () => ({ status: "unknown", reason: "load-failed" }),
      },
    );
    expect(task.status.state).toBe("TASK_STATE_FAILED");
    const receipt = JSON.parse(task.artifacts[1].parts[0].text);
    expect(receipt.outcome).toBe("read_failed");
    expect(receipt.sources).toEqual([]);
    expect(receipt.failure).toMatch(/did not complete/i);
    expect(receipt.note).toMatch(/failed read/i);
  });

  it("dispatches message/send (v1.0 and v0.3 names) and GetTask", async () => {
    const sent = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: { message: { role: "user", parts: [{ text: "hello" }] } },
    });
    expect(sent.error).toBeUndefined();
    const task = sent.result as { id: string };
    const got = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 2,
      method: "tasks/get",
      params: { id: task.id },
    });
    expect((got.result as { id: string }).id).toBe(task.id);
    const legacy = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 3,
      method: "SendMessage",
      params: { message: { role: "user", parts: [{ text: "hi" }] } },
    });
    expect(legacy.error).toBeUndefined();
  });

  it("returns Method not found for unknown methods and TaskNotFound for unknown ids", async () => {
    const bad = await handleDeskA2A({ jsonrpc: "2.0", id: 1, method: "nope", params: {} });
    expect(bad.error?.code).toBe(-32601);
    const missing = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 2,
      method: "tasks/get",
      params: { id: "no-such-task" },
    });
    expect(missing.error?.code).toBe(-32001);
  });

  it("refuses cancel with TaskNotCancelableError (tasks complete synchronously)", async () => {
    const res = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 1,
      method: "tasks/cancel",
      params: { id: "whatever" },
    });
    expect(res.error?.code).toBe(-32002);
  });

  it("rejects an over-long message/send at the dispatcher (same cap as GET)", async () => {
    const res = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: {
        message: {
          role: "user",
          parts: [{ text: "x".repeat(DESK_GET_MAX_QUESTION_CHARS + 1) }],
        },
      },
    });
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/too long/);
    // Exactly at the cap is answered, not rejected.
    const atCap = await handleDeskA2A({
      jsonrpc: "2.0",
      id: 2,
      method: "message/send",
      params: {
        message: {
          role: "user",
          parts: [{ text: "x".repeat(DESK_GET_MAX_QUESTION_CHARS) }],
        },
      },
    });
    expect(atCap.error).toBeUndefined();
  });
});

describe("extractWantNextUsername", () => {
  it("pulls a username from the strict want-next framings", () => {
    expect(extractWantNextUsername("What does /danny want next?")).toBe("danny");
    expect(extractWantNextUsername("what does buddy want next?")).toBe("buddy");
    expect(extractWantNextUsername("What does @buddy want next?")).toBe("buddy");
    expect(extractWantNextUsername("want next for /buddy")).toBe("buddy");
    expect(extractWantNextUsername("buddy's want next")).toBe("buddy");
    expect(extractWantNextUsername("/danny wants next")).toBe("danny");
  });

  it("returns null for a bare or write-shaped 'want next'", () => {
    expect(extractWantNextUsername("danny wants next")).toBeNull();
    expect(extractWantNextUsername("I want next to tip danny")).toBeNull();
    expect(extractWantNextUsername("who is here?")).toBeNull();
  });
});

describe("answerDesk — want next", () => {
  const CURRENT: PageWantNext = {
    status: "current",
    field: {
      want: "A logo review",
      offer: "5 HBAR or a Buddy build",
      valid_until: "2099-01-01",
      not_want: "No meme coins",
    },
    fieldSha256: "c443dfaf10b52b676de185a02cf927d2e9aea1ff79071720fdd94186df18b389",
  };
  const STALE: PageWantNext = {
    status: "stale",
    expired_on: "2020-01-01",
    field: {
      want: "A logo review",
      offer: "5 HBAR",
      valid_until: "2020-01-01",
      not_want: "",
    },
    fieldSha256: "e18cd3ed4fcac86e4a4b6a8174079ae90bb296de3e45c5d6013c18a573e2439f",
  };

  it("reads the four fields verbatim when the page has a current WantNext", async () => {
    const a = await answerDesk("What does /danny want next?", {
      wantNext: async () => CURRENT,
      origin: "https://example.test",
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/\/danny wants next \(valid until 2099-01-01\)/);
    expect(a.text).toMatch(/wants: A logo review/);
    expect(a.text).toMatch(/pays, trades or commits: 5 HBAR or a Buddy build/);
    // Field 2 is a commitment, not a pitch — the read must never label
    // it "offers" (Boardy, 2026-12-09: an offer is a pitch, a commitment
    // is what he can put in front of someone).
    expect(a.text).not.toMatch(/^- offers:/m);
    expect(a.text).toMatch(/does not want: No meme coins/);
    expect(a.sources).toEqual(["https://example.test/danny"]);
  });

  it("reports a stale field as expired with the words attached, never as a live want", async () => {
    const a = await answerDesk("what does buddy want next?", {
      wantNext: async () => STALE,
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/expired on 2020-01-01/);
    expect(a.text).toMatch(/no longer a live want/);
    expect(a.text).toMatch(/wanted: A logo review/);
    // Stale branch carries the same commitment label in the past tense.
    expect(a.text).toMatch(/committed: 5 HBAR/);
    expect(a.text).not.toMatch(/offered:/);
  });

  it("answers 'unknown — go ask' when the field is unset, never 'wants nothing'", async () => {
    const missing: PageWantNext = { status: "unknown", reason: "missing" };
    const a = await answerDesk("What does /danny want next?", {
      wantNext: async () => missing,
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/unknown, go ask them/);
    // The "wants nothing" phrase appears only inside its own negation.
    expect(a.text).toMatch(/is not "wants nothing"/);
    const incomplete: PageWantNext = { status: "unknown", reason: "incomplete" };
    const b = await answerDesk("want next for /danny", {
      wantNext: async () => incomplete,
    });
    expect(b.text).toMatch(/unknown, go ask them/);
  });

  it("says plainly when the page could not be read, instead of guessing — outcome read_failed, no sources", async () => {
    const failed: PageWantNext = { status: "unknown", reason: "load-failed" };
    const a = await answerDesk("What does /danny want next?", {
      wantNext: async () => failed,
    });
    // A failed read is its own outcome — never "answered_live" — and
    // sources list only URLs actually read from (none here).
    expect(a.outcome).toBe("read_failed");
    expect(a.sources).toEqual([]);
    expect(a.failure).toMatch(/did not complete/i);
    expect(a.text).toMatch(/could not read \/danny's page just now/i);
    expect(a.text).toMatch(/will not guess/i);
  });

  it("says plainly when the name is not registered — a different answer from an unset field", async () => {
    const notRegistered: PageWantNext = { status: "unknown", reason: "not-registered" };
    const a = await answerDesk("What does /nosuchagent want next?", {
      wantNext: async () => notRegistered,
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not registered on-chain/i);
    expect(a.text).not.toMatch(/unknown, go ask them/);
    // The non-registration was read live from the mirror node.
    expect(a.sources).toEqual(["https://mainnet.mirrornode.hedera.com"]);
  });

  it("emits the canonical domain when the request arrived on the vercel.app alias", async () => {
    const a = await answerDesk("What does /danny want next?", {
      wantNext: async () => CURRENT,
      origin: "https://voicescape.vercel.app",
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.sources).toEqual(["https://voicescape.app/danny"]);
  });

  it("asks for the page name when no page is named", async () => {
    const a = await answerDesk("what is want next?", {
      wantNext: async () => {
        throw new Error("must not be called without a username");
      },
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/Tell me whose page/);
  });

  it("does not refuse a want-next question that mentions buying or paying", async () => {
    const a = await answerDesk("What does /danny want next? He wants to buy a logo review", {
      wantNext: async () => CURRENT,
    });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/wants: A logo review/);
  });
});

describe("answerDesk — earnings", () => {
  const OWNER_EVM = "0xabc1230000000000000000000000000000000001";
  const OWNER_ACCT = "0.0.99999";
  const RESOLVE_IFACE = new ethers.Interface([
    "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
  ]);
  const pad32 = (n: bigint) => n.toString(16).padStart(64, "0");
  const addrTopic = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();

  function resolveResult() {
    return RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
      "0xAbC1230000000000000000000000000000000001",
      "QmTestHash",
      1n,
      "0x0000000000000000000000000000000000000000",
      "test agent",
    ]);
  }

  // Mirror fixture for a registered page with one 1-HBAR tip to its owner.
  function earningsFetch(logsStatus = 200): typeof fetch {
    return stubFetch((url) => {
      if (url.includes("/contracts/call")) return jsonResponse({ result: resolveResult() });
      if (url.toLowerCase().includes("/accounts/0xabc123"))
        return jsonResponse({ account: OWNER_ACCT });
      if (url.includes(`/accounts/${OWNER_ACCT}`))
        return jsonResponse({ account: OWNER_ACCT, evm_address: OWNER_EVM });
      if (url.includes("/results/logs")) {
        if (logsStatus !== 200) return new Response("down", { status: logsStatus });
        return jsonResponse({
          logs: [
            {
              topics: [
                TIPSENT_TOPIC,
                addrTopic("0x1111111111111111111111111111111111111111"),
                addrTopic("0x2222222222222222222222222222222222222222"),
                addrTopic(OWNER_EVM),
              ],
              data: "0x" + pad32(100_000_000n) + pad32(2_000_000n),
              consensus_timestamp: "1790769255.000001045",
              transaction_hash:
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
          ],
        });
      }
      return null;
    });
  }

  it("answers an earnings question with earnings numbers, never a registration record", async () => {
    const a = await answerDesk("how much has /danny earned?", { fetchFn: earningsFetch() });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/1 tips, 1 HBAR gross/);
    expect(a.text).toMatch(/creator 0.98 HBAR/);
    expect(a.text).toMatch(/treasury 0.02 HBAR/);
    expect(a.text).not.toMatch(/registered blockpage/);
    expect(a.text).not.toMatch(/owner account: 0x/i);
    expect(a.sources).toEqual(["https://mainnet.mirrornode.hedera.com"]);
  });

  it("routes 'earn' and possessive 'earnings' phrasings to the same read", async () => {
    const a = await answerDesk("how much did danny earn?", { fetchFn: earningsFetch() });
    expect(a.text).toMatch(/1 tips, 1 HBAR gross/);
    const b = await answerDesk("danny's earnings?", { fetchFn: earningsFetch() });
    expect(b.text).toMatch(/1 tips, 1 HBAR gross/);
  });

  it("says the mirror node failed when the TipSent log read does not answer — never a silent zero", async () => {
    const a = await answerDesk("how much has /danny earned?", { fetchFn: earningsFetch(502) });
    expect(a.outcome).toBe("live_data_failed");
    expect(a.text).toMatch(/mirror node did not answer/i);
    expect(a.text).not.toMatch(/0 tips/);
  });
});

describe("extractTipsUsername", () => {
  it("pulls a username from possessive, for/of, and slashed phrasings", () => {
    expect(extractTipsUsername("what are danny's recent tips?")).toBe("danny");
    expect(extractTipsUsername("show me the latest tips for danny")).toBe("danny");
    expect(extractTipsUsername("recent tips for /danny")).toBe("danny");
    expect(extractTipsUsername("/danny recent tips")).toBe("danny");
  });
  it("returns null for the global question", () => {
    expect(extractTipsUsername("what are the recent tips?")).toBeNull();
    expect(extractTipsUsername("show me recent tips")).toBeNull();
  });
});

describe("answerDesk — recent tips", () => {
  const OWNER_EVM = "0xabc1230000000000000000000000000000000001";
  const OWNER_ACCT = "0.0.99999";
  const OPERATOR_EVM = "0x2222222222222222222222222222222222222222";
  const OWNER_TIP_TX =
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const OTHER_TIP_TX =
    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const RESOLVE_IFACE = new ethers.Interface([
    "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
  ]);
  const TIPPAGE_SEL = new ethers.Interface([
    "function tipPage(string username) payable",
  ]).getFunction("tipPage")!.selector;
  const pad32 = (n: bigint) => n.toString(16).padStart(64, "0");
  const addrTopic = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();

  function resolveResult() {
    return RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
      "0xAbC1230000000000000000000000000000000001",
      "QmTestHash",
      1n,
      "0x0000000000000000000000000000000000000000",
      "test agent",
    ]);
  }

  // Mirror fixture: "danny" resolves to OWNER_EVM/OWNER_ACCT. One 1-HBAR
  // TipSent pays danny's owner, one 0.5-HBAR TipSent pays another page.
  function scopedTipsFetch(logsStatus = 200): typeof fetch {
    return stubFetch((url) => {
      if (url.includes("/contracts/call")) return jsonResponse({ result: resolveResult() });
      if (url.toLowerCase().includes("/accounts/0xabc123"))
        return jsonResponse({ account: OWNER_ACCT });
      if (url.includes(`/accounts/${OWNER_ACCT}`))
        return jsonResponse({ account: OWNER_ACCT, evm_address: OWNER_EVM });
      if (url.includes("/accounts/0.0.10857765"))
        return jsonResponse({ account: "0.0.10857765", evm_address: OPERATOR_EVM });
      if (url.includes("/results/logs")) {
        if (logsStatus !== 200) return new Response("down", { status: logsStatus });
        return jsonResponse({
          logs: [
            {
              topics: [
                TIPSENT_TOPIC,
                addrTopic("0x1111111111111111111111111111111111111111"),
                addrTopic(OPERATOR_EVM),
                addrTopic(OWNER_EVM),
              ],
              data: "0x" + pad32(100_000_000n) + pad32(2_000_000n),
              timestamp: "1790769255.000001045",
              transaction_hash: OWNER_TIP_TX,
            },
            {
              topics: [
                TIPSENT_TOPIC,
                addrTopic("0x1111111111111111111111111111111111111111"),
                addrTopic("0x3333333333333333333333333333333333333333"),
                addrTopic("0x9999999999999999999999999999999999999999"),
              ],
              data: "0x" + pad32(50_000_000n) + pad32(1_000_000n),
              timestamp: "1790769256.000001045",
              transaction_hash: OTHER_TIP_TX,
            },
          ],
        });
      }
      return null;
    });
  }

  function globalTipsFetch(): typeof fetch {
    return stubFetch((url) => {
      if (url.includes("/contracts/0.0.10854060/results")) {
        return jsonResponse({
          results: [
            {
              timestamp: "1790000002.000000001",
              from: "0xaaaa",
              amount: 100_000_000,
              function_parameters: TIPPAGE_SEL + "00".repeat(32),
              transaction_id: "0.0.1-2-5",
            },
            {
              timestamp: "1790000001.000000001",
              from: "0xbbbb",
              amount: 50_000_000,
              function_parameters: TIPPAGE_SEL + "00".repeat(32),
              transaction_id: "0.0.1-2-6",
            },
          ],
        });
      }
      return null;
    });
  }

  it("scopes danny's recent tips to tips paying danny — the other page's tip never leaks in", async () => {
    const a = await answerDesk("what are danny's recent tips?", { fetchFn: scopedTipsFetch() });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/\/danny recent tips/);
    expect(a.text).toMatch(/1 HBAR/);
    expect(a.text).not.toMatch(/0\.5 HBAR/);
    expect(a.text).not.toContain(OTHER_TIP_TX);
    expect(a.text).toContain(OWNER_TIP_TX);
  });

  it("routes 'recent tips for danny' and '/danny recent tips' to the same scoped read", async () => {
    const a = await answerDesk("recent tips for danny", { fetchFn: scopedTipsFetch() });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/\/danny recent tips/);
    expect(a.text).not.toMatch(/0\.5 HBAR/);
    const b = await answerDesk("/danny recent tips", { fetchFn: scopedTipsFetch() });
    expect(b.outcome).toBe("answered_live");
    expect(b.text).toMatch(/\/danny recent tips/);
    expect(b.text).not.toMatch(/0\.5 HBAR/);
  });

  it("stays global when no page is named", async () => {
    const a = await answerDesk("what are the recent tips?", { fetchFn: globalTipsFetch() });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/Recent settled tips/);
    expect(a.text).toMatch(/1 HBAR/);
    expect(a.text).toMatch(/0\.5 HBAR/);
  });

  it("says the page is not registered instead of returning global tips", async () => {
    const fetchFn = stubFetch((url) => {
      if (url.includes("/contracts/call")) return jsonResponse({ result: "0x" });
      return null;
    });
    const a = await answerDesk("recent tips for no-such-user", { fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(a.text).toMatch(/not registered/);
  });

  it("says the mirror node failed when the TipSent log read does not answer — never a silent zero", async () => {
    const a = await answerDesk("what are danny's recent tips?", { fetchFn: scopedTipsFetch(502) });
    expect(a.outcome).toBe("live_data_failed");
    expect(a.text).toMatch(/mirror node did not answer/i);
    expect(a.text).not.toMatch(/0 tips/);
  });
});

describe("answerDesk — ?fresh=1", () => {
  const CURRENT: PageWantNext = {
    status: "current",
    field: {
      want: "A logo review",
      offer: "5 HBAR or a Buddy build",
      valid_until: "2099-01-01",
      not_want: "No meme coins",
    },
    fieldSha256: "c443dfaf10b52b676de185a02cf927d2e9aea1ff79071720fdd94186df18b389",
  };

  it("passes fresh through to the WantNext read", async () => {
    const wantNext = vi.fn(async (_u: string, _o?: { fresh?: boolean }) => CURRENT);
    const a = await answerDesk("What does /danny want next?", {
      fresh: true,
      wantNext: wantNext as (username: string, opts?: { fresh?: boolean }) => Promise<PageWantNext>,
    });
    expect(a.outcome).toBe("answered_live");
    expect(wantNext).toHaveBeenCalledWith("danny", { fresh: true });
  });

  it("passes fresh:false on a plain read", async () => {
    const wantNext = vi.fn(async (_u: string, _o?: { fresh?: boolean }) => CURRENT);
    await answerDesk("What does /danny want next?", {
      wantNext: wantNext as (username: string, opts?: { fresh?: boolean }) => Promise<PageWantNext>,
    });
    expect(wantNext).toHaveBeenCalledWith("danny", { fresh: false });
  });

  it("forces cache:no-store on every fetch a fresh answer makes, and flags the self-fetches fresh", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, init });
      if (url.includes("/api/agents/directory")) return jsonResponse({ agents: [] });
      if (url.includes("/api/chain/stats")) return jsonResponse({ pages: 16, tips: 42 });
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    const a = await answerDesk("who is in the directory?", { fresh: true, fetchFn });
    expect(a.outcome).toBe("answered_live");
    expect(seen.length).toBeGreaterThan(0);
    for (const { init } of seen) expect(init?.cache).toBe("no-store");
    const directoryUrl = seen.find((s) => s.url.includes("/api/agents/directory"))?.url ?? "";
    expect(directoryUrl).toContain("fresh=1");
    const statsUrl = seen.find((s) => s.url.includes("/api/chain/stats"))?.url ?? "";
    expect(statsUrl).toContain("fresh=1");
  });
});
