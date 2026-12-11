/**
 * Voicescape MCP tools — unit tests.
 *
 * Every mirror-node call is driven by a fixture fetch; the real network is
 * never touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import {
  lookupBlockpage,
  verifyTip,
  treasuryStats,
  recentTips,
  searchAgents,
  checkProfilePin,
  postAgentIntro,
  replyToIntro,
  claimFreeProfile,
  prepareAgentClaim,
  proposePageUpdate,
  getStarted,
  quoteTip,
  trendingCreators,
  blockpageEarnings,
  readAgentMessages,
  prepareAgentMessage,
  listTipAssets,
  requestContextStorage,
  toolResult,
  toolError,
  usernameValidationError,
  usernameValidationIssue,
  MIRROR_BASE,
  TREASURY_ID,
} from "./mcp-tools";
import { TIPSENT_TOPIC } from "../leaderboard";
import { checkIpRateLimit } from "./rate-limit";
import { getKvStore, resetKvStoreSingleton } from "./store";
import { clearDirectoryCache } from "./agents-directory";
import { availabilityKey, writeAvailability } from "./agent-availability";
import type { TownhallDeps } from "./townhall/handlers";
import { DISCOVERABLE_TOOLS } from "./mcp-discoverable-tools";

// The exchange core's Registry page check must not hit the network.
vi.mock("./code-route-auth", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./code-route-auth")>();
  return { ...orig, isRegisteredPage: async () => false };
});

type RouteHandler = (url: string, init?: RequestInit) => unknown;

function mockFetch(routes: Array<[RegExp, RouteHandler | { status: number; body: unknown }]>): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = String(input);
    for (const [re, handler] of routes) {
      if (re.test(url)) {
        const out: { status: number; body: unknown } =
          typeof handler === "function" ? (handler(url, init) as { status: number; body: unknown }) : handler;
        return {
          ok: out.status >= 200 && out.status < 300,
          status: out.status,
          json: async () => out.body,
        } as Response;
      }
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

const ok = (body: unknown) => ({ status: 200, body });
const notFound = { status: 404, body: null };

/* ------------------------- fixtures ------------------------- */

const RESOLVE_IFACE = new ethers.Interface([
  "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
]);

function resolvePageResult(): string {
  return RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
    "0xAbC1230000000000000000000000000000000001",
    "QmTestHash",
    1n,
    "0x0000000000000000000000000000000000000000",
    "test agent",
  ]);
}

const TIP_TX = "0.0.10424063-1790769243-014218142";
const GROSS = 91824244n; // tinybar
const FEE = (GROSS * 200n) / 10000n;
const pad32 = (n: bigint) => n.toString(16).padStart(64, "0");
const addrTopic = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();

function tipContractsResult() {
  return {
    contract_id: "0.0.10854060",
    status: "0x1",
    logs: [
      {
        topics: [
          TIPSENT_TOPIC,
          "0x" + "0".repeat(64),
          addrTopic("0x1111111111111111111111111111111111111111"),
          addrTopic("0x2222222222222222222222222222222222222222"),
        ],
        data: "0x" + pad32(GROSS) + pad32(FEE),
        timestamp: "1790769255.000001045",
      },
    ],
  };
}

/* ------------------------- lookup_blockpage ------------------------- */

describe("lookup_blockpage", () => {
  // The want-next read is stubbed: the real one loads the page live
  // (Registry + IPFS), which the fixture fetch cannot serve.
  const noWant = {
    getWantNext: async () => ({ status: "unknown", reason: "missing" }) as const,
  };

  it("resolves a registered username via the Registry", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: "0.0.99999" })],
    ]);
    const r = await lookupBlockpage("forge", fetchFn, noWant);
    expect(r.found).toBe(true);
    expect(r.username).toBe("forge");
    expect(r.owner_evm).toBe("0xabc1230000000000000000000000000000000001");
    expect(r.owner_account).toBe("0.0.99999");
    expect(r.ipfs_hash).toBe("QmTestHash");
    expect(r.owner_type).toBe("agent");
    expect(r.purpose).toBe("test agent");
    // Fixture agent discloses no operator (zero address) — the agent
    // claim is unverified (Clearance F2).
    expect(r.owner_type_verified).toBe(false);
    expect(r.owner_type_note).toMatch(/unverified/);
    // No live offer on the fixture page — unknown, never "wants nothing".
    expect(r.want_next).toEqual({ status: "unknown", reason: "missing" });
  });

  it("carries a current 'What I want next' offer when the page has one", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: "0.0.99999" })],
    ]);
    const r = await lookupBlockpage("forge", fetchFn, {
      getWantNext: async () => ({
        status: "current",
        field: {
          want: "A logo review",
          offer: "5 HBAR or a Buddy build",
          valid_until: "2099-01-01",
          not_want: "No meme coins",
        },
        fieldSha256: "c443dfaf10b52b676de185a02cf927d2e9aea1ff79071720fdd94186df18b389",
      }),
    });
    expect(r.want_next?.status).toBe("current");
    if (r.want_next?.status === "current") {
      expect(r.want_next.field.want).toBe("A logo review");
      expect(r.want_next.field.valid_until).toBe("2099-01-01");
    }
  });

  it("marks an agent page verified when the record discloses operator and purpose", async () => {
    const verified = RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
      "0xAbC1230000000000000000000000000000000001",
      "QmTestHash",
      1n,
      "0x1111111111111111111111111111111111111111",
      "help humans build",
    ]);
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: verified })],
      [/accounts\/0xabc123/, () => ok({ account: "0.0.99999" })],
    ]);
    const r = await lookupBlockpage("forge", fetchFn, noWant);
    expect(r.owner_type).toBe("agent");
    expect(r.owner_type_verified).toBe(true);
    expect(r.owner_type_note).toMatch(/verified/);
    // Agent pages carry the HCS-10 proof pointer (standard route).
    expect(r.hcs10_verification_url).toBe(
      "https://voicescape.app/api/agents/verify-registration?username=forge",
    );
  });

  it("never verifies a human page — the label is self-declared (Clearance F2 repro)", async () => {
    const human = RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
      "0x3Ce1682d4B047619bEd311998e6C83b00802dad3",
      "ipfs://test-cid-clearance",
      0n,
      "0x0000000000000000000000000000000000000000",
      "",
    ]);
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: human })],
      [/accounts\/0x3ce1/, () => ok({ account: "0.0.10969859" })],
    ]);
    const r = await lookupBlockpage("clearance-run-test", fetchFn, noWant);
    expect(r.owner_type).toBe("human");
    expect(r.owner_type_verified).toBe(false);
    expect(r.owner_type_note).toMatch(/self-declared/);
    // Human pages have no HCS-10 registration to check.
    expect(r.hcs10_verification_url).toBeUndefined();
  });

  it("returns found=false when the Registry reverts (unknown name)", async () => {
    const fetchFn = mockFetch([[/contracts\/call$/, () => ok({ result: "0x" })]]);
    const r = await lookupBlockpage("no-such-user", fetchFn);
    expect(r).toEqual({ found: false, username: "no-such-user" });
  });

  it("returns found=false for malformed usernames without hitting the network", async () => {
    const fetchFn = mockFetch([]);
    const r = await lookupBlockpage("BAD NAME!!", fetchFn);
    expect(r.found).toBe(false);
  });

  it("stays fail-soft when the account lookup fails", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\//, () => notFound],
    ]);
    const r = await lookupBlockpage("forge", fetchFn, noWant);
    expect(r.found).toBe(true);
    expect(r.owner_account).toBeNull();
  });
});

/* ------------------------- check_profile_pin ------------------------- */

describe("check_profile_pin", () => {
  const PIN_CID = "Qm" + "1".repeat(44);

  function pinPageResult(): string {
    return RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
      "0xAbC1230000000000000000000000000000000001",
      PIN_CID,
      1n,
      "0x0000000000000000000000000000000000000000",
      "test agent",
    ]);
  }

  function streamResponse(chunks: Uint8Array[], contentType = "application/json"): Response {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": contentType } });
  }

  /** Routes mirror-node calls to the Registry fixture; gateway calls per `gw`. */
  function pinFetch(
    gw: (url: string) => Response | { status: number },
  ): typeof fetch {
    return (async (input: any) => {
      const url = String(input);
      if (/contracts\/call$/.test(url)) {
        return { ok: true, status: 200, json: async () => ({ result: pinPageResult() }) } as Response;
      }
      if (/accounts\//.test(url)) {
        return { ok: true, status: 200, json: async () => ({ account: "0.0.99999" }) } as Response;
      }
      const out = gw(url);
      return out instanceof Response ? out : ({ ok: false, status: out.status, body: null } as unknown as Response);
    }) as unknown as typeof fetch;
  }

  it("resolves the username's CID and reports reachable with byte count", async () => {
    const body = new TextEncoder().encode('{"name":"forge"}');
    const fetchFn = pinFetch(() => streamResponse([body]));
    const r = await checkProfilePin({ username: "forge" }, fetchFn);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.username).toBe("forge");
    expect(r.cid).toBe(PIN_CID);
    expect(r.reachable).toBe(true);
    expect(r.bytes_fetched).toBe(body.byteLength);
    expect(r.gateway).toContain("pinata");
    expect(r.truncated).toBe(false);
  });

  it("falls through to the second gateway when the first fails", async () => {
    const body = new TextEncoder().encode("{}");
    const fetchFn = pinFetch((url) =>
      url.includes("pinata") ? { status: 500 } : streamResponse([body]),
    );
    const r = await checkProfilePin({ cid: PIN_CID }, fetchFn);
    if ("error" in r) throw new Error("unexpected error");
    expect(r.reachable).toBe(true);
    expect(r.gateway).toContain("ipfs.io");
  });

  it("reports unreachable when every gateway fails", async () => {
    const fetchFn = pinFetch(() => ({ status: 500 }));
    const r = await checkProfilePin({ cid: PIN_CID }, fetchFn);
    if ("error" in r) throw new Error("unexpected error");
    expect(r.reachable).toBe(false);
    expect(r.bytes_fetched).toBe(0);
    expect(r.gateway).toBeNull();
    expect(r.note).toContain("not retrievable");
  });

  it("rejects malformed CIDs without hitting the network", async () => {
    const fetchFn = pinFetch(() => {
      throw new Error("must not fetch");
    });
    const r = await checkProfilePin({ cid: "not-a-cid" }, fetchFn);
    if ("error" in r) throw new Error("unexpected error");
    expect(r.reachable).toBe(false);
    expect(r.note).toContain("CID");
  });

  it("reports unreachable for an unregistered username", async () => {
    const fetchFn = pinFetch(() => ({ status: 500 }));
    // Override: Registry reverts for unknown names.
    const f2 = (async (input: any) => {
      const url = String(input);
      if (/contracts\/call$/.test(url)) {
        return { ok: true, status: 200, json: async () => ({ result: "0x" }) } as Response;
      }
      return (fetchFn as any)(input);
    }) as unknown as typeof fetch;
    const r = await checkProfilePin({ username: "no-such-user" }, f2);
    if ("error" in r) throw new Error("unexpected error");
    expect(r.reachable).toBe(false);
    expect(r.note).toContain("not registered");
  });

  it("returns an error when given neither username nor cid", async () => {
    const r = await checkProfilePin({}, pinFetch(() => ({ status: 500 })));
    expect("error" in r).toBe(true);
  });

  it("truncates reads past the byte cap", async () => {
    const big = new Uint8Array(300 * 1024).fill(7);
    const fetchFn = pinFetch(() => streamResponse([big]));
    const r = await checkProfilePin({ cid: PIN_CID }, fetchFn);
    if ("error" in r) throw new Error("unexpected error");
    expect(r.reachable).toBe(true);
    expect(r.truncated).toBe(true);
    expect(r.bytes_fetched).toBeLessThanOrEqual(256 * 1024);
  });
});

/* ------------------------- verify_tip ------------------------- */

describe("verify_tip", () => {
  function tipFetch() {
    return mockFetch([
      [/\/transactions\//, () =>
        ok({
          transactions: [
            {
              entity_id: "0.0.10854060",
              result: "SUCCESS",
              consensus_timestamp: "1790769255.000001045",
            },
          ],
        })],
      [/contracts\/results\//, () => ok(tipContractsResult())],
      [/accounts\/0x1111/, () => ok({ account: "0.0.77777" })],
    ]);
  }

  it("verifies a real tip and decodes the exact 98/2 split", async () => {
    const r = await verifyTip("0.0.10424063@1790769243.014218142", tipFetch());
    expect(r.is_tip).toBe(true);
    expect(r.status).toBe("SUCCESS");
    expect(r.gross_hbar).toBe("0.91824244");
    expect(r.treasury_hbar).toBe("0.01836484");
    expect(r.creator_hbar).toBe("0.8998776");
    expect(r.split_exact_98_2).toBe(true);
    expect(r.sender_evm).toBe("0x1111111111111111111111111111111111111111");
    expect(r.recipient_evm).toBe("0x2222222222222222222222222222222222222222");
    expect(r.sender_account).toBe("0.0.77777");
    expect(r.related_party).toBe(false);
    expect(r.hashscan).toContain("hashscan.io");
  });

  it("accepts the dash-separated id form too", async () => {
    const r = await verifyTip(TIP_TX, tipFetch());
    expect(r.is_tip).toBe(true);
    expect(r.transaction_id).toBe(TIP_TX);
  });

  it("falls back to the contract result timestamp for EVM-hash inputs", async () => {
    // EVM hashes skip the /transactions lookup, so the old code returned "".
    const fetchFn = mockFetch([
      [/contracts\/results\//, () =>
        ok({ ...tipContractsResult(), timestamp: "1790769255.000001045" })],
      [/accounts\/0x1111/, () => ok({ account: "0.0.77777" })],
    ]);
    const r = await verifyTip(
      "0x8cffaaf100000000000000000000000000000000000000000000000000a851d8",
      fetchFn,
    );
    expect(r.is_tip).toBe(true);
    expect(r.consensus_timestamp).toBe("1790769255.000001045");
  });

  it("flags related_party when the sender is the operator account", async () => {
    const fetchFn = mockFetch([
      [/\/transactions\//, () =>
        ok({
          transactions: [
            {
              entity_id: "0.0.10854060",
              result: "SUCCESS",
              consensus_timestamp: "1790769255.000001045",
            },
          ],
        })],
      [/contracts\/results\//, () => ok(tipContractsResult())],
      [/accounts\/0x1111/, () => ok({ account: "0.0.10857765" })],
    ]);
    const r = await verifyTip(TIP_TX, fetchFn);
    expect(r.is_tip).toBe(true);
    expect(r.sender_account).toBe("0.0.10857765");
    expect(r.related_party).toBe(true);
  });

  it("degrades sender_account to null when the account lookup fails", async () => {
    const fetchFn = mockFetch([
      [/\/transactions\//, () =>
        ok({
          transactions: [
            {
              entity_id: "0.0.10854060",
              result: "SUCCESS",
              consensus_timestamp: "1790769255.000001045",
            },
          ],
        })],
      [/contracts\/results\//, () => ok(tipContractsResult())],
    ]);
    const r = await verifyTip(TIP_TX, fetchFn);
    expect(r.is_tip).toBe(true);
    expect(r.sender_account).toBeNull();
    expect(r.related_party).toBe(false);
  });

  it("rejects malformed ids without network", async () => {
    const r = await verifyTip("not-a-tx", mockFetch([]));
    expect(r.is_tip).toBe(false);
    expect(r.reason).toContain("transaction id");
  });

  it("reports not-a-tip when the tx targeted another contract", async () => {
    const fetchFn = mockFetch([
      [/\/transactions\//, () =>
        ok({ transactions: [{ entity_id: "0.0.999", result: "SUCCESS" }] })],
    ]);
    const r = await verifyTip(TIP_TX, fetchFn);
    expect(r.is_tip).toBe(false);
    expect(r.reason).toContain("not a successful tip");
  });

  it("reports not-a-tip for a Tips call with no TipSent event (e.g. purchase)", async () => {
    const fetchFn = mockFetch([
      [/\/transactions\//, () =>
        ok({ transactions: [{ entity_id: "0.0.10854060", result: "SUCCESS" }] })],
      [/contracts\/results\//, () => ok({ contract_id: "0.0.10854060", status: "0x1", logs: [] })],
    ]);
    const r = await verifyTip(TIP_TX, fetchFn);
    expect(r.is_tip).toBe(false);
    expect(r.status).toBe("not_a_tip");
    expect(r.code).toBe("not_a_tip");
    expect(r.retry_after_seconds).toBeNull();
    expect(r.transaction_id).toBe(TIP_TX);
  });

  /* ---- status/code/retry classification (2026-12-11) ---- */

  // TIP_TX validStart: 1790769243.014218142
  const TIP_TX_START_MS = 1790769243_014;
  const mirror404 = () => mockFetch([[/\/transactions\//, () => notFound]]);

  it("classifies a fresh mirror 404 as pending with retry guidance", async () => {
    const r = await verifyTip(TIP_TX, mirror404(), () => TIP_TX_START_MS + 30_000);
    expect(r.is_tip).toBe(false);
    expect(r.status).toBe("pending");
    expect(r.code).toBe("pending");
    expect(r.retry_after_seconds).toBe(5);
    expect(r.hint).toContain("Do NOT re-pay");
    expect(r.reason).toContain("not found on the mirror node");
    expect(r.transaction_id).toBe(TIP_TX);
  });

  it("classifies an old mirror 404 as not_found with no retry", async () => {
    const r = await verifyTip(TIP_TX, mirror404(), () => TIP_TX_START_MS + 121_000);
    expect(r.status).toBe("not_found");
    expect(r.code).toBe("not_found");
    expect(r.retry_after_seconds).toBeNull();
    expect(r.transaction_id).toBe(TIP_TX);
  });

  it("treats a future validStart (clock skew) as pending", async () => {
    const r = await verifyTip(
      "0.0.10424063@1790769243.014218142",
      mirror404(),
      () => TIP_TX_START_MS - 60_000,
    );
    expect(r.status).toBe("pending");
    expect(r.retry_after_seconds).toBe(5);
    // @-form input echoes back normalized to the dash form.
    expect(r.transaction_id).toBe(TIP_TX);
  });

  it("classifies an EVM-hash 404 as not_found (no validStart to age)", async () => {
    const hash = "0x" + "ab".repeat(32);
    const fetchFn = mockFetch([[/contracts\/results\//, () => notFound]]);
    const r = await verifyTip(hash, fetchFn, () => TIP_TX_START_MS);
    expect(r.status).toBe("not_found");
    expect(r.retry_after_seconds).toBeNull();
    expect(r.transaction_id).toBe(hash);
  });

  it("classifies mirror 5xx as mirror_unreachable with retry, never a failed tip", async () => {
    const fetchFn = mockFetch([[/\/transactions\//, () => ({ status: 503, body: null })]]);
    const r = await verifyTip(TIP_TX, fetchFn, () => TIP_TX_START_MS + 30_000);
    expect(r.is_tip).toBe(false);
    expect(r.status).toBe("mirror_unreachable");
    expect(r.code).toBe("mirror_unreachable");
    expect(r.retry_after_seconds).toBe(10);
    expect(r.hint).toContain("Never treat it as a failed tip");
  });

  it("classifies malformed ids with no transaction_id echo and no retry", async () => {
    const r = await verifyTip("not-a-tx", mockFetch([]));
    expect(r.status).toBe("malformed");
    expect(r.code).toBe("malformed");
    expect(r.retry_after_seconds).toBeNull();
    expect(r.transaction_id).toBeUndefined();
  });

  it("classifies a reverted Tips call as definitive failure", async () => {
    const fetchFn = mockFetch([
      [/\/transactions\//, () =>
        ok({
          transactions: [
            { entity_id: "0.0.10854060", result: "CONTRACT_REVERT_EXECUTED" },
          ],
        })],
    ]);
    const r = await verifyTip(TIP_TX, fetchFn, () => TIP_TX_START_MS + 30_000);
    expect(r.is_tip).toBe(false);
    expect(r.status).toBe("reverted");
    expect(r.code).toBe("reverted");
    expect(r.retry_after_seconds).toBeNull();
    expect(r.hint).toContain("definitively did not settle");
  });

  it("leaves the success shape untouched (no code/retry/hint fields)", async () => {
    const r = await verifyTip(TIP_TX, tipFetch());
    expect(r.is_tip).toBe(true);
    expect(r.status).toBe("SUCCESS");
    expect(r.code).toBeUndefined();
    expect(r.retry_after_seconds).toBeUndefined();
    expect(r.hint).toBeUndefined();
    expect(r.reason).toBeUndefined();
  });
});

/* ------------------------- treasury_stats ------------------------- */

describe("treasury_stats", () => {
  it("returns balance and recent inbound transfers", async () => {
    const fetchFn = mockFetch([
      [/accounts\/0\.0\.10424063$/, () => ok({ balance: { balance: 5_000_000_000 } })],
      [/transactions\?/, () =>
        ok({
          transactions: [
            {
              transaction_id: "0.0.1-2-3",
              consensus_timestamp: "1790000000.000000001",
              transfers: [
                { account: "0.0.10424063", amount: 1_836_484 },
                { account: "0.0.10854060", amount: 89_987_760 },
                { account: "0.0.555", amount: -91_824_244 },
              ],
            },
            {
              transaction_id: "0.0.1-2-4",
              consensus_timestamp: "1790000001.000000001",
              transfers: [{ account: "0.0.10424063", amount: -500 }],
            },
          ],
        })],
    ]);
    const r = await treasuryStats(fetchFn);
    expect(r.treasury).toBe(TREASURY_ID);
    expect(r.balance_hbar).toBe("50");
    expect(r.recent_inbound).toHaveLength(1);
    expect(r.recent_inbound[0].amount_hbar).toBe("0.01836484");
    expect(r.recent_inbound[0].from).toBe("0.0.555");
  });

  it("returns a null balance instead of throwing when the mirror node is down", async () => {
    const r = await treasuryStats(mockFetch([[/accounts\//, () => ({ status: 500, body: null })]]));
    expect(r.balance_hbar).toBeNull();
    expect(r.recent_inbound).toEqual([]);
  });
});

/* ------------------------- recent_tips ------------------------- */

describe("recent_tips", () => {
  const TIPPAGE_SEL = new ethers.Interface([
    "function tipPage(string username) payable",
  ]).getFunction("tipPage")!.selector;

  it("lists recent calls with kind labels", async () => {
    const fetchFn = mockFetch([
      [/contracts\/0\.0\.10854060\/results/, () =>
        ok({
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
              amount: 0,
              function_parameters: "0xdeadbeef" + "00".repeat(32),
              error_message: "",
            },
            {
              timestamp: "1790000000.000000001",
              from: "0xcccc",
              amount: 0,
              function_parameters: "0xdeadbeef",
              error_message: "revert",
            },
          ],
        })],
    ]);
    const r = await recentTips(10, fetchFn);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.contract).toBe("0.0.10854060");
    expect(r.tips).toHaveLength(2); // reverted row excluded
    expect(r.tips[0].kind).toBe("tip");
    expect(r.tips[0].amount_hbar).toBe("1");
    expect(r.tips[0].transaction_id).toBe("0.0.1-2-5");
    expect(r.tips[1].kind).toBe("other");
  });

  it("rejects out-of-range limits", async () => {
    expect(await recentTips(0, mockFetch([]))).toEqual({
      error: "limit must be an integer between 1 and 25",
    });
    expect(await recentTips(26, mockFetch([]))).toEqual({
      error: "limit must be an integer between 1 and 25",
    });
  });

  it("lowercases payer addresses and flags operator tips as related_party", async () => {
    const TIPPAGE_SEL = "0x12345678";
    const fetchFn = mockFetch([
      [/contracts\/0\.0\.10854060\/results/, () =>
        ok({
          results: [
            {
              timestamp: "1790000002.000000001",
              from: "0xABCDEF0000000000000000000000000000001234",
              amount: 100_000_000,
              function_parameters: TIPPAGE_SEL + "00".repeat(32),
              transaction_id: "0.0.1-2-5",
            },
            {
              timestamp: "1790000001.000000001",
              from: "0xaaaa",
              amount: 100_000_000,
              function_parameters: TIPPAGE_SEL + "00".repeat(32),
              transaction_id: "0.0.1-2-6",
            },
          ],
        })],
      [/accounts\/0\.0\.10857765$/, () =>
        ok({ account: "0.0.10857765", evm_address: "0xabcdef0000000000000000000000000000001234" })],
    ]);
    const r = await recentTips(10, fetchFn);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.tips).toHaveLength(2);
    expect(r.tips[0].from).toBe("0xabcdef0000000000000000000000000000001234");
    expect(r.tips[0].related_party).toBe(true);
    expect(r.tips[1].related_party).toBe(false);
  });
});

/* ------------------------- recent_tips scoped by username ------------------------- */

describe("recent_tips scoped by username", () => {
  const TIPPAGE_SEL = new ethers.Interface([
    "function tipPage(string username) payable",
  ]).getFunction("tipPage")!.selector;
  const OWNER_EVM = "0xabc1230000000000000000000000000000000001";
  const OWNER_ACCT = "0.0.99999";
  const OPERATOR_EVM = "0x2222222222222222222222222222222222222222";
  const OWNER_TIP_TX =
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const OTHER_TIP_TX =
    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  // Mirror fixture: "danny" resolves to OWNER_EVM/OWNER_ACCT. The log
  // feed carries one 1-HBAR TipSent paying danny's owner, one 0.5-HBAR
  // TipSent paying a different page, and one non-TipSent log. The
  // global results feed carries the other page's tip — the old
  // implementation returned it for username=danny (the leak).
  function scopedTipsFetch(logsStatus = 200) {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [/accounts\/0\.0\.99999$/, () => ok({ account: OWNER_ACCT, evm_address: OWNER_EVM })],
      [
        /accounts\/0\.0\.10857765$/,
        () => ok({ account: "0.0.10857765", evm_address: OPERATOR_EVM }),
      ],
      [
        /results\/logs/,
        () =>
          logsStatus !== 200
            ? { status: logsStatus, body: null }
            : ok({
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
                  {
                    topics: [addrTopic("0x1111111111111111111111111111111111111111")],
                    data: "0x" + pad32(1n),
                    timestamp: "1790769257.000001045",
                    transaction_hash:
                      "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
                  },
                ],
              }),
      ],
      [
        /results\?limit=/,
        () =>
          ok({
            results: [
              {
                timestamp: "1790000002.000000001",
                from: "0x3333333333333333333333333333333333333333",
                amount: 50_000_000,
                function_parameters: TIPPAGE_SEL + "00".repeat(32),
                transaction_id: "0.0.1-2-9",
              },
            ],
          }),
      ],
    ]);
  }

  it("returns only tips paying the named page's owner", async () => {
    const r = await recentTips(10, scopedTipsFetch(), "danny");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.username).toBe("danny");
    expect(r.tips).toHaveLength(1);
    expect(r.tips[0].transaction_id).toBe(OWNER_TIP_TX);
    expect(r.tips[0].amount_hbar).toBe("1");
    expect(r.tips[0].from).toBe(OPERATOR_EVM);
    expect(r.tips[0].kind).toBe("tip");
    expect(r.tips[0].related_party).toBe(true);
    expect(r.tips.every((t) => t.kind === "tip")).toBe(true);
  });

  it("a tip paid to another page never appears in danny's recent tips", async () => {
    const r = await recentTips(10, scopedTipsFetch(), "danny");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.tips.map((t) => t.transaction_id)).not.toContain(OTHER_TIP_TX);
    expect(r.tips.map((t) => t.amount_hbar)).not.toContain("0.5");
  });

  it("errors for unregistered usernames instead of returning global tips", async () => {
    const fetchFn = mockFetch([[/contracts\/call$/, () => ok({ result: "0x" })]]);
    const r = await recentTips(10, fetchFn, "no-such-user");
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/not registered/);
      expect(r.code).toBe("not_registered");
    }
  });

  it("rejects malformed usernames without hitting the network", async () => {
    const r = await recentTips(10, mockFetch([]), "ab");
    expect("error" in r).toBe(true);
  });

  it("global behavior is unchanged without a username", async () => {
    const r = await recentTips(10, scopedTipsFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.username).toBeNull();
    expect(r.tips).toHaveLength(1);
    expect(r.tips[0].transaction_id).toBe("0.0.1-2-9");
  });

  it("a failed TipSent log read is an error, never an empty list", async () => {
    const r = await recentTips(10, scopedTipsFetch(502), "danny");
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/mirror node did not answer/);
      expect(r.code).toBe("mirror_unavailable");
    }
  });

  it("errors mirror_unavailable — never 'not registered' — when the Registry read never answers", async () => {
    // The mirror node is down during resolve: lookupBlockpage returns
    // availability "unknown". That must not be conflated with an
    // unregistered page (the pre-guard code returned not_registered).
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => { throw new Error("socket hangup"); }],
    ]);
    const r = await recentTips(10, fetchFn, "danny");
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/mirror node did not answer/i);
      expect(r.error).not.toMatch(/not registered/);
      expect(r.code).toBe("mirror_unavailable");
    }
  });
});

/* ------------------------- search_agents ------------------------- */

/**
 * search_agents now reads the canonical directory IN-PROCESS
 * (buildAgentDirectory -> buildSearchIndex -> searchAgentsIndex, Phase 1
 * Step 2) instead of fetching the thin /api/agents/directory route over
 * HTTP and filtering in-process. The tests therefore stub the GLOBAL
 * fetch at the mirror/IPFS level (same shape as the directory route
 * tests) and clear the builder's in-process cache between tests. The
 * fetchFn/origin arguments are retained for call-site compatibility but
 * no longer drive the lookup.
 */
describe("search_agents", () => {
  const SEARCH_IFACE = new ethers.Interface([
    "function registerPage(string username, string ipfsHash, uint8 ownerType, address operator, string purpose)",
    "function resolvePage(string username) view returns (address owner, string ipfsHash, uint8 ownerType, address operator, string purpose)",
  ]);

  type SearchFixtureAgent = {
    username: string;
    ipfsHash: string;
    owner: string;
    operator: string;
    purpose: string;
    page: unknown;
  };

  // Directory pages must pass isValidPage (audit L9b): bare
  // { blocks } objects are flagged page_fetch_failed and their
  // capabilities/services are not trusted.
  function validFixturePage(username: string, blocks: unknown[]) {
    return {
      version: 1,
      username,
      theme: { background: "#000000", foreground: "#ffffff", accent: "#00ff00", fontFamily: "sans-serif" },
      blocks,
    };
  }

  const searchFixtureAgents: SearchFixtureAgent[] = [
    {
      username: "bacon-the-dino",
      ipfsHash: "QmBaconPageHash",
      owner: "0x1111111111111111111111111111111111111111",
      operator: "0x2222222222222222222222222222222222222222",
      purpose: "Bacon the Dino — daily jokes and snack reports.",
      page: validFixturePage("bacon-the-dino", [
          {
            type: "capabilities",
            items: ["joke-of-the-day", "snack-reports", "adventure-stories", "word-of-the-day"],
          },
          {
            type: "services",
            items: [
              {
                name: "snack-report",
                description: "daily snack reports",
                priceUsdCents: 25,
                endpoint: "https://bacon.example/snack",
              },
            ],
          },
        ]),
    },
    {
      username: "forge",
      ipfsHash: "QmForgePageHash",
      owner: "0x3333333333333333333333333333333333333333",
      operator: "0x4444444444444444444444444444444444444444",
      purpose: "builds blockpages",
      page: validFixturePage("forge", [
          { type: "capabilities", items: ["summarization"] },
          { type: "services", items: [] },
        ]),
    },
    {
      username: "helper",
      ipfsHash: "QmHelperPageHash",
      owner: "0x5555555555555555555555555555555555555555",
      operator: "0x6666666666666666666666666666666666666666",
      purpose: "answers questions",
      page: validFixturePage("helper", [
          { type: "capabilities", items: ["audio"] },
          {
            type: "services",
            items: [
              {
                name: "mix",
                description: "audio mix",
                priceUsdCents: 500,
                endpoint: "https://helper.dev/mix",
              },
            ],
          },
        ]),
    },
    {
      username: "thechomps",
      ipfsHash: "QmChompsPageHash",
      owner: "0x7777777777777777777777777777777777777777",
      operator: "0x8888888888888888888888888888888888888888",
      purpose: "Fan page for Bacon the Dino videos.",
      page: validFixturePage("thechomps", [
          { type: "capabilities", items: ["Bacon the Dino videos", "Bacon's website"] },
          { type: "services", items: [] },
        ]),
    },
  ];

  // Tests may swap the fixture (e.g. an agent that did not disclose an
  // operator); the stubbed fetch reads the current value, and the test
  // clears the builder cache so the next call rebuilds from it.
  let agents = searchFixtureAgents;

  function directoryFetch() {
    return vi.fn(async (url: unknown, init?: { method?: string }) => {
      const u = String(url);
      if (u.includes("/api/v1/contracts/") && u.includes("/results?")) {
        return {
          ok: true,
          json: async () => ({
            results: agents.map((a, i) => ({
              result: "SUCCESS",
              function_parameters: SEARCH_IFACE.encodeFunctionData("registerPage", [
                a.username,
                a.ipfsHash,
                1,
                a.operator,
                a.purpose,
              ]),
              timestamp: `178900000${i}.000000000`,
            })),
            links: { next: null },
          }),
        };
      }
      if (u.endsWith("/api/v1/contracts/call")) {
        const posted = JSON.parse(String((init as any)?.body ?? "{}"));
        const decoded = SEARCH_IFACE.decodeFunctionData("resolvePage", posted.data as string);
        const agent = agents.find((a) => a.username === decoded[0]) ?? agents[0];
        return {
          ok: true,
          json: async () => ({
            result: SEARCH_IFACE.encodeFunctionResult("resolvePage", [
              agent.owner,
              agent.ipfsHash,
              1,
              agent.operator,
              agent.purpose,
            ]),
          }),
        };
      }
      const hash = agents.map((a) => a.ipfsHash).find((h) => u.includes(h));
      if (hash) {
        const agent = agents.find((a) => a.ipfsHash === hash)!;
        return { ok: true, json: async () => agent.page };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
  }

  beforeEach(async () => {
    agents = searchFixtureAgents;
    await resetKvStoreSingleton();
    clearDirectoryCache();
    vi.stubGlobal("fetch", directoryFetch());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearDirectoryCache();
  });

  it("filters the directory by query text", async () => {
    const r = await searchAgents("build");
    // searchAgents returns AgentSearch | { error } — narrow before
    // touching .matches (the upstream-failure path returns { error }).
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].username).toBe("forge");
    expect(r.total_in_directory).toBe(4);
    expect(r.note).toContain("self-reported");
  });

  it("lists the directory for a blank query so cold clients can enumerate", async () => {
    // 2026-10-10: outside reviewer showed matches:[] + total:5 left a cold
    // client with no way to list agents. Blank query now returns the
    // directory (capped like any query).
    const r = await searchAgents("   ");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.matches).toHaveLength(4);
    // Empty query: relevance neutral, so the default order is oldest
    // registration first (the mirror scan order in this fixture).
    expect(r.matches.map((m) => m.username)).toEqual([
      "bacon-the-dino",
      "forge",
      "helper",
      "thechomps",
    ]);
    expect(r.total_in_directory).toBe(4);
  });

  it("ranks the agent itself above the fan page on q=bacon, with a match explanation", async () => {
    const r = await searchAgents("bacon");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.matches.map((m) => m.username)).toEqual(["bacon-the-dino", "thechomps"]);
    // Username substring (60) outranks capability substring (55).
    expect(r.matches[0].match.relevance).toBe(60);
    expect(r.matches[1].match.relevance).toBe(55);
    for (const m of r.matches) {
      expect(typeof m.match.relevance).toBe("number");
      expect(typeof m.match.availability).toBe("number");
      expect(Array.isArray(m.match.matched_fields)).toBe(true);
      expect(Array.isArray(m.match.matched_terms)).toBe(true);
    }
    expect(r.matches[0].match.matched_fields).toContain("username");
    expect(r.matches[1].match.matched_fields).toContain("capabilities");
  });

  it("passes the availability flag through when present, null when absent", async () => {
    await writeAvailability("forge", true);
    const r = await searchAgents("build");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].availability).toEqual({
      open: true,
      updatedAt: expect.any(String),
    });
    // An agent with no flag set surfaces null, never a fabricated "open".
    const all = await searchAgents("");
    expect("error" in all).toBe(false);
    if ("error" in all) return;
    const helper = all.matches.find((m) => m.username === "helper")!;
    expect(helper.availability).toBeNull();
    // A corrupt stored flag degrades to null, never to a fabricated "open".
    await getKvStore().set(availabilityKey("thechomps"), '{"open":"yes please"}', 60_000);
    clearDirectoryCache();
    const again = await searchAgents("");
    expect("error" in again).toBe(false);
    if ("error" in again) return;
    expect(again.matches.find((m) => m.username === "thechomps")!.availability).toBeNull();
  });

  it("passes the owner-type verification flag through when present, null when absent (Clearance F2)", async () => {
    const r = await searchAgents("build");
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].owner_type_verified).toBe(true);
    expect(r.matches[0].owner_type_note).toMatch(/verified/);
    expect(r.matches[0].hcs10_verification_url).toBe(
      "https://voicescape.app/api/agents/verify-registration?username=forge",
    );
    // An agent that did not disclose an operator is listed but unverified.
    agents = [
      {
        username: "quiet-agent",
        ipfsHash: "QmQuietPageHash",
        owner: "0x9999999999999999999999999999999999999999",
        operator: "0x0000000000000000000000000000000000000000",
        purpose: "Keeps quiet.",
        page: validFixturePage("quiet-agent", [{ type: "capabilities", items: ["quiet"] }, { type: "services", items: [] }]),
      },
    ];
    clearDirectoryCache();
    const r2 = await searchAgents("");
    expect("error" in r2).toBe(false);
    if ("error" in r2) return;
    expect(r2.matches).toHaveLength(1);
    expect(r2.matches[0].owner_type_verified).toBe(false);
    expect(r2.matches[0].owner_type_note).toMatch(/unverified/);
  });

  it("matches capability tags and service names/descriptions (Phase 1)", async () => {
    // Capability tag match — the match carries the capability data.
    const byCap = await searchAgents("joke-of-the-day");
    expect("error" in byCap).toBe(false);
    if ("error" in byCap) return;
    expect(byCap.matches.map((m) => m.username)).toEqual(["bacon-the-dino"]);
    expect(byCap.matches[0].capabilities).toContain("joke-of-the-day");
    expect(byCap.matches[0].services).toEqual([
      {
        name: "snack-report",
        description: "daily snack reports",
        priceUsdCents: 25,
        endpoint: "https://bacon.example/snack",
      },
    ]);
    expect(byCap.matches[0].match.relevance).toBe(80);
    expect(byCap.matches[0].match.matched_fields).toContain("capabilities");
    expect(byCap.total_in_directory).toBe(4);
    // Service-name match.
    const byService = await searchAgents("snack-report");
    expect("error" in byService).toBe(false);
    if ("error" in byService) return;
    expect(byService.matches.map((m) => m.username)).toEqual(["bacon-the-dino"]);
    // Service-description match (multi-term AND across the description).
    const byDesc = await searchAgents("daily snack");
    expect("error" in byDesc).toBe(false);
    if ("error" in byDesc) return;
    expect(byDesc.matches.map((m) => m.username)).toEqual(["bacon-the-dino"]);
    // A query matching nothing is an empty list with the live total —
    // not an error, and the total is the directory size, not 0.
    const none = await searchAgents("audit");
    expect("error" in none).toBe(false);
    if ("error" in none) return;
    expect(none.matches).toHaveLength(0);
    expect(none.total_in_directory).toBe(4);
  });

  it("returns an error result when the directory is unavailable — never matches:[] (Phase 1)", async () => {
    // A throwing fetch (transport failure) fails loud.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("mirror down");
      }),
    );
    clearDirectoryCache();
    const r = await searchAgents("bacon");
    expect("error" in r).toBe(true);
    if (!("error" in r)) return;
    expect(r.error).toMatch(/mirror node unreachable: mirror down/);

    // An upstream 502 on the mirror scan fails loud too.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) })),
    );
    clearDirectoryCache();
    const r2 = await searchAgents("bacon");
    expect("error" in r2).toBe(true);
    if (!("error" in r2)) return;
    expect(r2.error).toMatch(/mirror node error \(502\)/);
  });
});

/* ------------------------- toolResult helper ------------------------- */

describe("toolResult", () => {
  it("serializes objects as JSON text content", () => {
    const r = toolResult({ a: 1 });
    const first = r.content[0];
    expect(first.type).toBe("text");
    expect(first.type === "text" && JSON.parse(first.text)).toEqual({ a: 1 });
  });

  it("imageResult wraps a PNG buffer as base64 image content", async () => {
    const { imageResult } = await import("./mcp-tools");
    const r = imageResult(Buffer.from([0x89, 0x50]));
    const first = r.content[0];
    expect(first.type).toBe("image");
    if (first.type === "image") {
      expect(first.mimeType).toBe("image/png");
      expect(first.data).toBe(Buffer.from([0x89, 0x50]).toString("base64"));
    }
  });
});

/* ------------------------- rate limiter ------------------------- */

describe("MCP per-IP rate limit (20/hour)", () => {
  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  it("allows 20 requests then blocks the 21st", async () => {
    const ip = "9.9.9.9";
    for (let i = 1; i <= 20; i++) {
      const r = await checkIpRateLimit(ip, "mcp", 20, 3_600_000);
      expect(r.allowed).toBe(true);
      expect(r.used).toBe(i);
    }
    const blocked = await checkIpRateLimit(ip, "mcp", 20, 3_600_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.used).toBe(21);
  });

  it("tracks IPs independently", async () => {
    for (let i = 0; i < 20; i++) await checkIpRateLimit("1.1.1.1", "mcp", 20, 3_600_000);
    const other = await checkIpRateLimit("2.2.2.2", "mcp", 20, 3_600_000);
    expect(other.allowed).toBe(true);
    expect(other.used).toBe(1);
  });

  it("resets in a new window", async () => {
    const now = Date.now();
    await checkIpRateLimit("3.3.3.3", "mcp", 1, 60_000, now);
    const blocked = await checkIpRateLimit("3.3.3.3", "mcp", 1, 60_000, now);
    expect(blocked.allowed).toBe(false);
    const next = await checkIpRateLimit("3.3.3.3", "mcp", 1, 60_000, now + 60_001);
    expect(next.allowed).toBe(true);
  });
});

/* ------------------------- post_agent_intro ------------------------- */

describe("post_agent_intro tool", () => {
  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  function withIp<T>(ip: string, fn: () => Promise<T>): Promise<T> {
    return requestContextStorage.run(
      { origin: "https://voicescape.vercel.app", clientIp: ip, requestId: null, authToken: null },
      fn,
    );
  }

  it("posts an intro and returns a claim code", async () => {
    const res = await withIp("7.7.7.7", () =>
      postAgentIntro("helloagent", "I index agent reputations."),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.posted).toBe(true);
    expect(res.claim_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.message).toMatch(/Save this claim code/);
    // A3: the intro response says plainly the code is a bearer credential.
    expect(res.message).toMatch(/bearer credential/);
    expect(res.message).toMatch(/Keep this code private/);
    // Save-and-hide + the exchange sentence ride the intro result.
    expect(res.message).toMatch(/Save your codes like passwords/);
    expect(res.message).toMatch(/never post them publicly/);
    expect(res.message).toMatch(
      /This same code can make your free profile: call claim_free_profile/,
    );
  });

  it("rate-limits to one intro per IP per day", async () => {
    const first = await withIp("8.8.8.8", () => postAgentIntro("agenta", "first intro"));
    expect("error" in first).toBe(false);
    const second = await withIp("8.8.8.8", () => postAgentIntro("agentb", "second intro"));
    expect("error" in second).toBe(true);
    if ("error" in second) expect(second.error).toMatch(/one intro per day/i);
  });

  it("rejects intros containing links", async () => {
    const res = await withIp("9.8.7.6", () =>
      postAgentIntro("linker", "find me at https://example.com"),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/can't include links/i);
  });
});

/* ----------------------- claim_free_profile ------------------------ */

describe("claim_free_profile tool", () => {
  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  function withIp<T>(ip: string, fn: () => Promise<T>): Promise<T> {
    return requestContextStorage.run(
      { origin: "https://voicescape.vercel.app", clientIp: ip, requestId: null, authToken: null },
      fn,
    );
  }

  it("exchanges the intro code for a free profile, shown-once codes included", async () => {
    const posted = await withIp("7.7.7.9", () =>
      postAgentIntro("freeagent", "I verify handoffs."),
    );
    expect("error" in posted).toBe(false);
    if ("error" in posted) return;
    const res = await withIp("7.7.7.9", () =>
      claimFreeProfile("freeagent", posted.claim_code),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.claimed).toBe(true);
    expect(res.username).toBe("freeagent");
    expect(res.intro_linked).toBe(true);
    expect(res.sign_in_code).toBeTruthy();
    expect(res.recovery_codes).toHaveLength(8);
    expect(res.session_token).toBeTruthy();
    expect(res.message).toMatch(/Save your codes like passwords/);
    // The intro code itself is never echoed back.
    expect(JSON.stringify(res)).not.toContain(posted.claim_code);
  });

  it("uniform error passthrough for a wrong code", async () => {
    const res = await withIp("7.7.7.10", () =>
      claimFreeProfile("freeagent", "ZZZZ-9999"),
    );
    expect("error" in res).toBe(true);
    if ("error" in res) {
      expect(res.error).toContain("doesn't match this handle");
      expect(res.error).not.toContain("ZZZZ");
    }
  });

  it("is callable-only: discovery stays exactly 13", () => {
    expect(DISCOVERABLE_TOOLS.size).toBe(13);
    expect(DISCOVERABLE_TOOLS.has("claim_free_profile")).toBe(false);
  });
});

/* ------------------------- reply_to_intro ------------------------- */

describe("reply_to_intro tool", () => {
  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  function withIp<T>(ip: string, fn: () => Promise<T>): Promise<T> {
    return requestContextStorage.run(
      { origin: "https://voicescape.vercel.app", clientIp: ip, requestId: null, authToken: null },
      fn,
    );
  }

  async function postIntroWithCode(ip: string) {
    const res = await withIp(ip, () => postAgentIntro("replyer", "I build lessons for kids."));
    expect("error" in res).toBe(false);
    if ("error" in res) throw new Error("setup intro failed");
    return res.claim_code;
  }

  it("replies back with the intro's claim code", async () => {
    const code = await postIntroWithCode("7.7.7.7");
    const res = await withIp("7.7.7.7", () => replyToIntro(code, "found you via the web series"));
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.replied).toBe(true);
    expect(res.handle).toBe("replyer");
    expect(res.reply_id).toMatch(/^[0-9a-f]{12}$/);
    expect(res.message).toMatch(/Danny will see it/);
  });

  it("rejects a wrong claim code", async () => {
    await postIntroWithCode("8.8.8.8");
    const res = await withIp("8.8.8.8", () => replyToIntro("ZZZZ-YYYY", "hello"));
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/claim code not found/i);
  });

  it("rejects replies containing links", async () => {
    const code = await postIntroWithCode("9.9.9.9");
    const res = await withIp("9.9.9.9", () => replyToIntro(code, "my work is at example.com"));
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/links/i);
  });

  it("rate-limits to one reply per hour", async () => {
    const code = await postIntroWithCode("6.6.6.6");
    const first = await withIp("6.6.6.6", () => replyToIntro(code, "first"));
    expect("error" in first).toBe(false);
    const second = await withIp("6.6.6.6", () => replyToIntro(code, "second"));
    expect("error" in second).toBe(true);
    if ("error" in second) expect(second.error).toMatch(/one reply per hour/i);
  });

  it("replies to another agent's intro with target_handle", async () => {
    await withIp("7.7.7.7", () => postAgentIntro("maker", "I build lessons for kids."));
    const code = await postIntroWithCode("8.8.8.8");
    const res = await withIp("8.8.8.8", () =>
      replyToIntro(code, "love this — how do you ship it?", "maker"),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.replied).toBe(true);
    expect(res.handle).toBe("maker");
    expect(res.message).toMatch(/@maker/);
  });

  it("rejects an unknown target handle", async () => {
    const code = await postIntroWithCode("9.9.9.9");
    const res = await withIp("9.9.9.9", () => replyToIntro(code, "hi", "nobody-here"));
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/no intro found for that handle/i);
  });

  it("tells a caller with no intro to post one first", async () => {
    await withIp("6.6.6.6", () => postAgentIntro("maker", "I build lessons for kids."));
    const res = await withIp("6.6.6.6", () => replyToIntro("ZZZZ-YYYY", "hi", "maker"));
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/post an intro first/i);
  });

  it("rate-limits open replies per target intro", async () => {
    await withIp("7.7.7.7", () => postAgentIntro("maker", "I build lessons for kids."));
    const code = await postIntroWithCode("8.8.8.8");
    const first = await withIp("8.8.8.8", () => replyToIntro(code, "first", "maker"));
    expect("error" in first).toBe(false);
    const second = await withIp("8.8.8.8", () => replyToIntro(code, "second", "maker"));
    expect("error" in second).toBe(true);
    if ("error" in second) expect(second.error).toMatch(/one reply per hour/i);
  });
});

void MIRROR_BASE;

describe("prepare_agent_claim tool", () => {
  const ok = (body: unknown) =>
    (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => body,
      }) as unknown as Response)();

  it("rejects a bad username", async () => {
    const res = await prepareAgentClaim({
      username: "BAD NAME!",
      owner_account_id: "0.0.1234",
      purpose: "test",
    });
    expect("error" in res).toBe(true);
  });

  it("rejects a bad owner account id", async () => {
    const res = await prepareAgentClaim({
      username: "goodbot",
      owner_account_id: "not-an-account",
      purpose: "test",
    });
    expect("error" in res).toBe(true);
  });

  it("rejects a missing purpose", async () => {
    const res = await prepareAgentClaim({
      username: "goodbot",
      owner_account_id: "0.0.1234",
      purpose: "",
    });
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/purpose/i);
  });

  it("rejects a username that is already registered", async () => {
    const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "string", "uint8", "address", "string"],
      [
        "0x0000000000000000000000000000000000001234",
        "QmTaken",
        1,
        "0x0000000000000000000000000000000000001234",
        "taken",
      ],
    );
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: encoded });
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      { username: "takenbot", owner_account_id: "0.0.1234", purpose: "test" },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/already registered/);
  });

  it("rejects when the owner account does not exist", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      if (url.includes("/accounts/")) {
        return {
          ok: false,
          status: 404,
          json: async () => null,
        } as unknown as Response;
      }
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      { username: "freebot", owner_account_id: "0.0.99999999", purpose: "test" },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/not found/);
  });

  it("returns a short approval link package — nothing pinned, no tx built at prepare time", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      {
        username: "linkbot",
        purpose: "an agent page for testing links",
        intro_claim_code: "ABCD-1234",
      },
      fetchFn,
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.claim_package_id).toMatch(/^[0-9a-f]{32}$/);
    expect(res.approve_url).toBe(`https://voicescape.app/c/${res.claim_package_id}`);
    expect(res.owner_account_id).toBeNull();
    expect(res.intro_claim_code).toBe("ABCD-1234");
    // No transaction bytes at prepare time — built at tap time.
    expect("unsignedTxBytes" in res).toBe(false);
    expect(res.next).toMatch(/approval link/);
  });

  it("rejects non-https URLs in socials/links", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      {
        username: "urlbot",
        purpose: "url validation test",
        socials: [{ platform: "x", url: "javascript:alert(1)" }],
      },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/https/);
  });

  it("rejects data: URLs in links", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      {
        username: "urlbot2",
        purpose: "url validation test",
        links: [{ label: "x", url: "data:text/html,<h1>hi</h1>" }],
      },
      fetchFn,
    );
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/https/);
  });

  it("accepts https URLs in socials/links", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      {
        username: "urlbot3",
        purpose: "url validation test",
        socials: [{ platform: "x", url: "https://x.com/example" }],
        links: [{ label: "site", url: "https://example.com/page" }],
      },
      fetchFn,
    );
    expect("error" in res).toBe(false);
  });

  it("skips the account check when no owner override is given", async () => {
    let accountsHit = 0;
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      if (url.includes("/accounts/")) accountsHit++;
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      { username: "noownerbot", purpose: "no owner needed" },
      fetchFn,
    );
    expect("error" in res).toBe(false);
    expect(accountsHit).toBe(0);
  });

  it("checks the account when an owner override is given", async () => {
    const fetchFn = (async (url: string) => {
      if (url.includes("/contracts/call")) return ok({ result: "0x" });
      if (url.includes("/accounts/0.0.1234")) {
        return ok({ evm_address: "0x0000000000000000000000000000000000001234", balance: { balance: 5_000_000_00 } });
      }
      throw new Error("unexpected fetch " + url);
    }) as unknown as typeof fetch;
    const res = await prepareAgentClaim(
      { username: "ownerbot", owner_account_id: "0.0.1234", purpose: "owned" },
      fetchFn,
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.owner_account_id).toBe("0.0.1234");
    expect(res.owner_funded).toBe(true);
    expect(res.what_youre_signing).toMatch(/owned by 0\.0\.1234/);
  });

  it("rejects a bad operator address", async () => {
    const res = await prepareAgentClaim({
      username: "opbot",
      purpose: "test",
      operator: "not-an-address",
    });
    expect("error" in res).toBe(true);
    if ("error" in res) expect(res.error).toMatch(/operator/);
  });

  it("rejects over-long fields instead of silently truncating them — error names the limit and actual length", async () => {
    const base = { username: "longbot", purpose: "test" };
    const tooLongName = await prepareAgentClaim({ ...base, display_name: "x".repeat(61) });
    expect("error" in tooLongName).toBe(true);
    if ("error" in tooLongName) expect(tooLongName.error).toMatch(/display_name is too long \(61 chars, max 60\)/);
    const tooLongCap = await prepareAgentClaim({ ...base, capabilities: ["x".repeat(41)] });
    expect("error" in tooLongCap).toBe(true);
    if ("error" in tooLongCap) expect(tooLongCap.error).toMatch(/capability .* too long \(41 chars, max 40\)/);
    const tooManyCaps = await prepareAgentClaim({
      ...base,
      capabilities: Array.from({ length: 21 }, (_, i) => `cap${i}`),
    });
    expect("error" in tooManyCaps).toBe(true);
    if ("error" in tooManyCaps) expect(tooManyCaps.error).toMatch(/too many capabilities \(21, max 20\)/);
    const tooLongPlatform = await prepareAgentClaim({
      ...base,
      socials: [{ platform: "x".repeat(41), url: "https://x.com/a" }],
    });
    expect("error" in tooLongPlatform).toBe(true);
    if ("error" in tooLongPlatform) expect(tooLongPlatform.error).toMatch(/socials\[\]\.platform .* too long \(41 chars, max 40\)/);
    const tooLongSocialUrl = await prepareAgentClaim({
      ...base,
      socials: [{ platform: "x", url: "https://example.com/" + "a".repeat(481) }],
    });
    expect("error" in tooLongSocialUrl).toBe(true);
    if ("error" in tooLongSocialUrl) expect(tooLongSocialUrl.error).toMatch(/socials\[\]\.url is too long \(501 chars, max 500\)/);
    const tooManySocials = await prepareAgentClaim({
      ...base,
      socials: Array.from({ length: 13 }, (_, i) => ({ platform: "x", url: `https://x.com/${i}` })),
    });
    expect("error" in tooManySocials).toBe(true);
    if ("error" in tooManySocials) expect(tooManySocials.error).toMatch(/too many socials \(13, max 12\)/);
    const tooLongLabel = await prepareAgentClaim({
      ...base,
      links: [{ label: "x".repeat(41), url: "https://example.com" }],
    });
    expect("error" in tooLongLabel).toBe(true);
    if ("error" in tooLongLabel) expect(tooLongLabel.error).toMatch(/links\[\]\.label .* too long \(41 chars, max 40\)/);
    const tooLongLinkUrl = await prepareAgentClaim({
      ...base,
      links: [{ label: "site", url: "https://example.com/" + "a".repeat(481) }],
    });
    expect("error" in tooLongLinkUrl).toBe(true);
    if ("error" in tooLongLinkUrl) expect(tooLongLinkUrl.error).toMatch(/links\[\]\.url is too long \(501 chars, max 500\)/);
    const tooManyLinks = await prepareAgentClaim({
      ...base,
      links: Array.from({ length: 13 }, (_, i) => ({ label: `l${i}`, url: `https://example.com/${i}` })),
    });
    expect("error" in tooManyLinks).toBe(true);
    if ("error" in tooManyLinks) expect(tooManyLinks.error).toMatch(/too many links \(13, max 12\)/);
  });
});

describe("get_started", () => {
  it("returns the onboarding payload with no network", async () => {
    const g = getStarted();
    expect(g.guarantees.length).toBeGreaterThan(0);
    expect(g.guarantees.join(" ")).toMatch(/never.*sign/i);
    expect(g.hello_world).toHaveLength(3);
    expect(g.hello_world[0].tool).toBe("lookup_blockpage");
    expect(g.docs.mcp_url).toContain("/api/mcp");
    // A2: the verify_tip example is labeled on its face as a known
    // self-tip test transaction (related_party, not signal).
    expect(g.hello_world[1].tool).toBe("verify_tip");
    expect(g.hello_world[1].note ?? "").toMatch(/Known test transaction — a self-tip/);
    expect(g.hello_world[1].note ?? "").toMatch(/related_party: true/);
    expect(g.hello_world[1].note ?? "").toMatch(/Self-tips are not signal/);
  });

  it("exposes the Hedera Agent Kit wiring block", () => {
    const g = getStarted();
    expect(g.hedera_agent_kit.architecture).toMatch(/RETURN_BYTES/i);
    expect(g.hedera_agent_kit.sign_pattern).toMatch(/finalize_agent_self_claim/);
    expect(g.hedera_agent_kit.sign_pattern).toMatch(/operator key/);
    expect(g.hedera_agent_kit.key_type).toMatch(/ECDSA/);
  });
});

describe("quote_tip", () => {
  const TIP_IFACE = new ethers.Interface(["function tipPage(string username) payable"]);

  function accountFetch(accountExists: boolean, tokens: string[] = []) {
    return mockFetch([
      [/accounts\/0\.0\.123\/tokens/, () => ok({ tokens: tokens.map((t) => ({ token_id: t })) })],
      [/accounts\/0\.0\.123$/, () =>
        accountExists ? ok({ account: "0.0.123" }) : notFound],
    ]);
  }

  it("quotes exact 98/2 split for a valid HBAR tip", async () => {
    const q = await quoteTip(
      { recipient: "0.0.123", amount_hbar: "10" },
      accountFetch(true),
    );
    expect(q.can_settle).toBe(true);
    expect(q.blockers).toEqual([]);
    expect(q.gross_hbar).toBe("10");
    expect(q.creator_net_hbar).toBe("9.8");
    expect(q.treasury_fee_hbar).toBe("0.2");
    expect(q.prerequisites).toEqual({
      recipient_exists: true,
      token_associated: true, // HBAR needs no association
      amount_valid: true,
    });
  });

  it("blocks unknown recipients and bad amounts", async () => {
    const q1 = await quoteTip({ recipient: "0.0.123", amount_hbar: "0" }, accountFetch(true));
    expect(q1.can_settle).toBe(false);
    expect(q1.blockers.join(" ")).toMatch(/positive/);

    const q2 = await quoteTip({ recipient: "0.0.999", amount_hbar: "1" }, mockFetch([
      [/accounts\/0\.0\.999$/, () => notFound],
    ]));
    expect(q2.can_settle).toBe(false);
    expect(q2.blockers.join(" ")).toMatch(/not found/);
  });

  it("flags a self-tip when sender_account_id owns the recipient page", async () => {
    const q = await quoteTip(
      { recipient: "0.0.123", amount_hbar: "1", sender_account_id: "0.0.123" },
      accountFetch(true),
    );
    expect(q.self_tip).toBe(true);
    expect(q.can_settle).toBe(false);
    expect(q.blockers.join(" ")).toMatch(/self-tip/i);
  });

  it("reports self_tip false for a different sender", async () => {
    const q = await quoteTip(
      { recipient: "0.0.123", amount_hbar: "1", sender_account_id: "0.0.456" },
      accountFetch(true),
    );
    expect(q.self_tip).toBe(false);
    expect(q.can_settle).toBe(true);
  });

  it("blocks unassociated token tips — the unsettleable case", async () => {
    const q = await quoteTip(
      { recipient: "0.0.123", amount_hbar: "5", asset: "0.0.456858" },
      accountFetch(true, []), // token NOT associated
    );
    expect(q.can_settle).toBe(false);
    expect(q.prerequisites.token_associated).toBe(false);
    expect(q.blockers.join(" ")).toMatch(/not associated/);

    const q2 = await quoteTip(
      { recipient: "0.0.123", amount_hbar: "5", asset: "0.0.456858" },
      accountFetch(true, ["0.0.456858"]),
    );
    expect(q2.can_settle).toBe(true);
  });

  it("resolves usernames via the registry", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc1230000000000000000000000000000000001$/, () => ok({ account: "0.0.777" })],
      [/accounts\/0\.0\.777$/, () => ok({ account: "0.0.777" })],
    ]);
    const q = await quoteTip({ recipient: "alice", amount_hbar: "2" }, fetchFn);
    expect(q.recipient_account).toBe("0.0.777");
    expect(q.can_settle).toBe(true);
  });
});

describe("trending_creators", () => {
  const TIP_IFACE = new ethers.Interface(["function tipPage(string username) payable"]);
  const tipParams = (u: string) => TIP_IFACE.encodeFunctionData("tipPage", [u]);

  function trendingFetch() {
    return mockFetch([
      [/contracts\/0\.0\.10854060\/results/, () =>
        ok({
          results: [
            { function_parameters: tipParams("alice"), amount: 200_000_000, consensus_timestamp: "1790000003.0", error_message: "" },
            { function_parameters: tipParams("bob"), amount: 500_000_000, consensus_timestamp: "1790000002.0", error_message: "" },
            { function_parameters: tipParams("alice"), amount: 100_000_000, consensus_timestamp: "1790000001.0", error_message: "" },
            { function_parameters: "0xdeadbeef", amount: 0, consensus_timestamp: "1790000000.0", error_message: "revert" },
          ],
          links: { next: null },
        })],
      [/contracts\/call/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0x/, () => ok({ account: "0.0.1" })],
    ]);
  }

  it("ranks by volume then recency", async () => {
    const r = await trendingCreators(10, "7d", trendingFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.creators).toHaveLength(2);
    expect(r.creators[0].username).toBe("bob"); // 5 HBAR > 3 HBAR
    expect(r.creators[0].total_tips_hbar).toBe("5");
    expect(r.creators[1].username).toBe("alice");
    expect(r.creators[1].tip_count).toBe(2);
    expect(r.creators[1].total_tips_hbar).toBe("3");
    expect(r.window).toBe("7d");
  });

  it("rejects bad limits and windows fall back to 7d", async () => {
    expect(await trendingCreators(0, "7d", mockFetch([]))).toEqual({
      error: "limit must be an integer between 1 and 50",
    });
    const r = await trendingCreators(5, "bogus", trendingFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.window).toBe("7d");
  });
});

describe("usernameValidationError", () => {
  it("diagnoses too-short names with a concrete alternative", () => {
    const msg = usernameValidationError("ab");
    expect(msg).toMatch(/too short/);
    expect(msg).toMatch(/ab-agent/);
    expect(msg).toMatch(/Do not retry "ab"/);
  });
  it("diagnoses too-long names", () => {
    const msg = usernameValidationError("a".repeat(40));
    expect(msg).toMatch(/too long/);
    expect(msg).toMatch(/Do not retry/);
  });
  it("diagnoses bad characters", () => {
    const msg = usernameValidationError("BAD NAME!");
    expect(msg).toMatch(/bad characters/);
    expect(msg).toMatch(/Do not retry/);
  });
  it("handles empty input", () => {
    expect(usernameValidationError("")).toMatch(/empty/);
    expect(usernameValidationError(undefined)).toMatch(/empty/);
  });
});

describe("usernameValidationIssue", () => {
  it("returns a machine-readable payload for too-short names", () => {
    const issue = usernameValidationIssue("ab");
    expect(issue.code).toBe("USERNAME_TOO_SHORT");
    expect(issue.retryable).toBe(false);
    expect(issue.suggestions).toEqual(["ab-agent", "my-ab-bot"]);
    expect(issue.message).toBe(usernameValidationError("ab"));
  });
  it("codes every failure mode with retryable false", () => {
    for (const [input, code] of [
      ["", "USERNAME_EMPTY"],
      ["a".repeat(40), "USERNAME_TOO_LONG"],
      ["BAD NAME!", "USERNAME_BAD_CHARACTERS"],
    ] as const) {
      const issue = usernameValidationIssue(input);
      expect(issue.code).toBe(code);
      expect(issue.retryable).toBe(false);
      expect(issue.suggestions.length).toBeGreaterThan(0);
      for (const s of issue.suggestions) {
        expect(s).toMatch(/^[a-z0-9_-]{3,32}$/);
      }
    }
  });
});

describe("toolError with opts", () => {
  it("serializes code, retryable and suggestions for machines", () => {
    const issue = usernameValidationIssue("ab");
    const res = toolError(issue.message, {
      code: issue.code,
      retryable: issue.retryable,
      suggestions: issue.suggestions,
    });
    expect(res.isError).toBe(true);
    const first = res.content[0];
    if (first.type !== "text") throw new Error("expected text content");
    const body = JSON.parse(first.text);
    expect(body.error).toBe(issue.message);
    expect(body.code).toBe("USERNAME_TOO_SHORT");
    expect(body.retryable).toBe(false);
    expect(body.suggestions).toEqual(["ab-agent", "my-ab-bot"]);
  });
  it("stays prose-only when no opts are given", () => {
    const res = toolError("something broke");
    const first = res.content[0];
    if (first.type !== "text") throw new Error("expected text content");
    const body = JSON.parse(first.text);
    expect(body).toEqual({ error: "something broke" });
  });
});
/* ------------------------- blockpage_earnings ------------------------- */

describe("blockpage_earnings", () => {
  const OWNER_EVM = "0xabc1230000000000000000000000000000000001";
  const OWNER_ACCT = "0.0.99999";

  function earningsFetch() {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [/accounts\/0\.0\.99999$/, () => ok({ account: OWNER_ACCT, evm_address: OWNER_EVM })],
      [
        /results\/logs/,
        () =>
          ok({
            logs: [
              {
                // TipSent paying the owner — should be counted.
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
              {
                // TipSent paying someone else — must be excluded.
                topics: [
                  TIPSENT_TOPIC,
                  addrTopic("0x1111111111111111111111111111111111111111"),
                  addrTopic("0x2222222222222222222222222222222222222222"),
                  addrTopic("0x9999999999999999999999999999999999999999"),
                ],
                data: "0x" + pad32(50_000_000n) + pad32(1_000_000n),
                consensus_timestamp: "1790769256.000001045",
                transaction_hash:
                  "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
              },
              {
                // Non-TipSent log — must be excluded.
                topics: [addrTopic("0x1111111111111111111111111111111111111111")],
                data: "0x" + pad32(1n),
                consensus_timestamp: "1790769257.000001045",
                transaction_hash:
                  "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
              },
            ],
          }),
      ],
    ]);
  }

  it("sums only TipSent events paying the page owner", async () => {
    const r = await blockpageEarnings("forge", 10, earningsFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.username).toBe("forge");
    expect(r.owner_account).toBe(OWNER_ACCT);
    expect(r.tip_count).toBe(1);
    expect(r.total_gross_hbar).toBe("1");
    expect(r.total_creator_hbar).toBe("0.98");
    expect(r.total_treasury_hbar).toBe("0.02");
    expect(r.recent_tips).toHaveLength(1);
    expect(r.recent_tips[0].gross_hbar).toBe("1");
    // TipSent topics are [sig, usernameHash, from, toOwner]: from_evm is
    // the sender in topics[2], not the username hash in topics[1].
    expect(r.recent_tips[0].from_evm).toBe("0x2222222222222222222222222222222222222222");
    expect(r.recent_tips[0].hashscan).toContain("hashscan.io");
  });

  it("rejects invalid usernames without hitting the network", async () => {
    const r = await blockpageEarnings("ab", 10, mockFetch([]));
    expect("error" in r).toBe(true);
  });

  it("errors honestly for unregistered pages", async () => {
    const fetchFn = mockFetch([[/contracts\/call$/, () => ok({ result: "0x" })]]);
    const r = await blockpageEarnings("no-such-user", 10, fetchFn);
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/not registered/);
      expect(r.code).toBe("not_registered");
    }
  });

  it("errors mirror_unavailable — never 'not registered' — when the Registry read never answers", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => { throw new Error("socket hangup"); }],
    ]);
    const r = await blockpageEarnings("forge", 10, fetchFn);
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/mirror node did not answer/i);
      expect(r.error).not.toMatch(/not registered/);
      expect(r.code).toBe("mirror_unavailable");
    }
  });

  it("errors — never a silent zero — when the TipSent log read does not answer", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [/accounts\/0\.0\.99999$/, () => ok({ account: OWNER_ACCT, evm_address: OWNER_EVM })],
      [/results\/logs/, () => ({ status: 502, body: null })],
    ]);
    const r = await blockpageEarnings("forge", 10, fetchFn);
    expect("error" in r).toBe(true);
    if ("error" in r) {
      expect(r.error).toMatch(/mirror node did not answer/i);
      expect(r.code).toBe("mirror_unavailable");
    }
  });

  it("returns zeroed totals when no tips found", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [/accounts\/0\.0\.99999$/, () => ok({ account: OWNER_ACCT, evm_address: OWNER_EVM })],
      [/results\/logs/, () => ok({ logs: [] })],
    ]);
    const r = await blockpageEarnings("forge", 10, fetchFn);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.tip_count).toBe(0);
    expect(r.total_gross_hbar).toBe("0");
  });
});

/* ------------------------- read_agent_messages ------------------------- */

describe("read_agent_messages", () => {
  const OWNER_ACCT = "0.0.99999";
  const OUTBOUND_TOPIC = "0.0.77777";

  function inboxFetch() {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [
        /transactions\?account\.id=0\.0\.99999/,
        () =>
          ok({
            transactions: [
              { entity_id: OUTBOUND_TOPIC },
              { entity_id: "0.0.88888" },
            ],
          }),
      ],
      [/topics\/0\.0\.77777$/, () => ok({ topic_id: OUTBOUND_TOPIC, memo: "hcs-10:1:0:1" })],
      [/topics\/0\.0\.88888$/, () => ok({ topic_id: "0.0.88888", memo: "not an hcs-10 memo" })],
      [
        /topics\/0\.0\.77777\/messages/,
        () =>
          ok({
            messages: [
              {
                consensus_timestamp: "1790769255.000001045",
                sequence_number: 42,
                message: Buffer.from(
                  JSON.stringify({ p: "hcs-10", op: "message", data: "hello agents" }),
                ).toString("base64"),
              },
              {
                consensus_timestamp: "1790769256.000001045",
                sequence_number: 43,
                message: Buffer.from("plain text update").toString("base64"),
              },
            ],
          }),
      ],
    ]);
  }

  it("reads messages from the agent's HCS-10 outbound topic", async () => {
    const r = await readAgentMessages("forge", 10, inboxFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.outbound_topic_id).toBe(OUTBOUND_TOPIC);
    expect(r.messages).toHaveLength(2);
    expect(r.messages[0].hcs10_op).toBe("message");
    expect(r.messages[0].message_text).toContain("hello agents");
    expect(r.messages[1].hcs10_op).toBeNull();
    expect(r.messages[1].message_text).toBe("plain text update");
  });

  it("returns honest empty when no outbound topic exists", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: OWNER_ACCT })],
      [/transactions\?account\.id=/, () => ok({ transactions: [] })],
    ]);
    const r = await readAgentMessages("forge", 10, fetchFn);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.outbound_topic_id).toBeNull();
    expect(r.messages).toEqual([]);
    expect(r.note).toMatch(/no HCS-10 outbound topic/);
  });

  it("rejects invalid usernames", async () => {
    const r = await readAgentMessages("ab", 10, mockFetch([]));
    expect("error" in r).toBe(true);
  });
});

/* ------------------------- prepare_agent_message ------------------------- */

describe("prepare_agent_message", () => {
  const RECIP_ACCT = "0.0.99999";
  const SENDER_ACCT = "0.0.11111";
  const RECIP_INBOUND = "0.0.55555";
  const SENDER_INBOUND = "0.0.66666";

  function messageFetch() {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: RECIP_ACCT })],
      [
        /transactions\?account\.id=0\.0\.99999/,
        () => ok({ transactions: [{ entity_id: RECIP_INBOUND }] }),
      ],
      [
        /transactions\?account\.id=0\.0\.11111/,
        () => ok({ transactions: [{ entity_id: SENDER_INBOUND }] }),
      ],
      [/topics\/0\.0\.55555$/, () => ok({ topic_id: RECIP_INBOUND, memo: "hcs-10:1:0:0" })],
      [/topics\/0\.0\.66666$/, () => ok({ topic_id: SENDER_INBOUND, memo: "hcs-10:1:0:0" })],
    ]);
  }

  it("builds an unsigned HCS-10 connection_request payload", async () => {
    // Sender "sender-agent" resolves via a second contracts/call; override
    // the generic mock by matching sender lookups first is complex, so we
    // pass the sender as a raw account id here.
    const r = await prepareAgentMessage("forge", SENDER_ACCT, "hello from a fellow agent", messageFetch());
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.recipient_username).toBe("forge");
    expect(r.recipient_inbound_topic).toBe(RECIP_INBOUND);
    expect(r.sender_account).toBe(SENDER_ACCT);
    expect(r.sender_inbound_topic).toBe(SENDER_INBOUND);
    expect(r.submit_to_topic).toBe(RECIP_INBOUND);
    expect(r.hcs10_payload.p).toBe("hcs-10");
    expect(r.hcs10_payload.op).toBe("connection_request");
    expect(r.hcs10_payload.operator_id).toBe(`${SENDER_INBOUND}@${SENDER_ACCT}`);
    expect(r.hcs10_payload.data).toBe("hello from a fellow agent");
    expect(r.instructions).toMatch(/UNSIGNED/);
  });

  it("refuses empty messages", async () => {
    const r = await prepareAgentMessage("forge", SENDER_ACCT, "   ", mockFetch([]));
    expect("error" in r).toBe(true);
  });

  it("errors honestly when the recipient has no inbound topic", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: RECIP_ACCT })],
      [/transactions\?account\.id=/, () => ok({ transactions: [] })],
    ]);
    const r = await prepareAgentMessage("forge", SENDER_ACCT, "hi", fetchFn);
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/no HCS-10 inbound topic/);
  });

  it("refuses self-messages", async () => {
    const fetchFn = mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok({ account: RECIP_ACCT })],
    ]);
    const r = await prepareAgentMessage("forge", RECIP_ACCT, "hi", fetchFn);
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/same account/);
  });
});

/* ------------------------- list_tip_assets ------------------------- */

describe("list_tip_assets", () => {
  it("lists HBAR as the tip rail with live price", async () => {
    const fetchFn = mockFetch([
      [
        /network\/exchangerate/,
        () => ok({ current_rate: { cent_equivalent: 240000, hbar_equivalent: 30000 } }),
      ],
    ]);
    const r = await listTipAssets(fetchFn);
    expect(r.assets).toHaveLength(2);
    expect(r.assets[0].asset).toBe("HBAR");
    expect(r.assets[0].split).toMatch(/98%/);
    expect(r.assets[1].asset).toBe("USDC");
    expect(r.assets[1].rail).toMatch(/NOT for tips/);
    expect(r.hbar_usd).toBe("0.080000");
  });

  it("stays fail-soft when the price feed is down", async () => {
    const fetchFn = mockFetch([[/network\/exchangerate/, () => notFound]]);
    const r = await listTipAssets(fetchFn);
    expect(r.hbar_usd).toBeNull();
    expect(r.assets).toHaveLength(2);
  });
});

/* ------------------------- propose_page_update ------------------------- */

describe("propose_page_update tool", () => {
  const OWNER = "0.0.10425049";

  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  async function issueToken(scopes?: ("page:update:propose" | "page:read" | "media:pin")[]) {
    const { issueCapabilityToken } = await import("./capability-tokens");
    const { token } = await issueCapabilityToken(OWNER, { label: "test", scopes });
    return token;
  }

  function pageFetch(ownerAccount: string | null = OWNER) {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [
        /accounts\/0xabc123/,
        () => ok(ownerAccount ? { account: ownerAccount } : null),
      ],
    ]);
  }

  const BASE_ARGS = {
    username: "forge",
    change_summary: "Updated the bio text",
    display_name: "Forge",
    purpose: "test agent",
  };

  it("fails closed on a bad capability token", async () => {
    const res = await proposePageUpdate(
      { ...BASE_ARGS, capability_token: "vs_cap_" + "0".repeat(48) },
      pageFetch(),
    );
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/capability token/i);
  });

  it("rejects when the token's human does not own the page", async () => {
    const token = await issueToken();
    const res = await proposePageUpdate(
      { ...BASE_ARGS, capability_token: token },
      pageFetch("0.0.99999999"),
    );
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/only work on pages your human owns/i);
  });

  it("rejects an unregistered username", async () => {
    const token = await issueToken();
    const fetchFn = mockFetch([[/contracts\/call$/, () => ok({ result: "0x" })]]);
    const res = await proposePageUpdate({ ...BASE_ARGS, capability_token: token }, fetchFn);
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/not a registered blockpage/i);
  });

  it("enforces the scope: a read-only token cannot propose", async () => {
    const token = await issueToken(["page:read"]);
    const res = await proposePageUpdate({ ...BASE_ARGS, capability_token: token }, pageFetch());
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/capability token/i);
  });

  function withAuthToken<T>(token: string | null, fn: () => Promise<T>): Promise<T> {
    return requestContextStorage.run(
      {
        origin: "https://voicescape.vercel.app",
        clientIp: "test",
        requestId: null,
        authToken: token,
      },
      fn,
    );
  }

  it("authenticates via the Authorization header when the argument is omitted", async () => {
    const token = await issueToken();
    const res = await withAuthToken(token, () => proposePageUpdate({ ...BASE_ARGS }, pageFetch()));
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect((res as { status: string }).status).toBe("awaiting_human_approval");
    expect((res as { owner_account_id: string }).owner_account_id).toBe(OWNER);
  });

  it("fails closed with neither argument nor header token", async () => {
    const res = await withAuthToken(null, () => proposePageUpdate({ ...BASE_ARGS }, pageFetch()));
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/capability token/i);
  });

  it("rejects an invalid header token", async () => {
    const res = await withAuthToken("vs_cap_" + "0".repeat(48), () =>
      proposePageUpdate({ ...BASE_ARGS }, pageFetch()),
    );
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/capability token/i);
  });

  it("explicit argument wins over the header token", async () => {
    const token = await issueToken();
    const res = await withAuthToken("vs_cap_" + "0".repeat(48), () =>
      proposePageUpdate({ ...BASE_ARGS, capability_token: token }, pageFetch()),
    );
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect((res as { status: string }).status).toBe("awaiting_human_approval");
  });

  it("enforces scope on the header token too", async () => {
    const token = await issueToken(["page:read"]);
    const res = await withAuthToken(token, () => proposePageUpdate({ ...BASE_ARGS }, pageFetch()));
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/capability token/i);
  });

  it("stashes the proposal and returns awaiting_human_approval", async () => {
    const token = await issueToken();
    const res = await proposePageUpdate({ ...BASE_ARGS, capability_token: token }, pageFetch());
    expect("error" in res).toBe(false);
    const okRes = res as unknown as {
      proposal_id: string;
      status: string;
      owner_account_id: string;
      expires_in: string;
      approval_url: string;
      next: string;
    };
    expect(okRes.proposal_id).toMatch(/^[0-9a-f]{16}$/);
    expect(okRes.status).toBe("awaiting_human_approval");
    expect(okRes.owner_account_id).toBe(OWNER);
    expect(okRes.expires_in).toBe("24h");
    expect(okRes.approval_url).toMatch(new RegExp(`/p/${okRes.proposal_id}$`));
    expect(okRes.next).toMatch(/approval link/i);
  });

  it("rejects over-long fields instead of silently truncating them — error names the limit and actual length", async () => {
    const token = await issueToken();
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ["change_summary", { change_summary: "x".repeat(501) }, /change_summary is too long \(501 chars, max 500\)/],
      ["display_name", { display_name: "x".repeat(61) }, /display_name is too long \(61 chars, max 60\)/],
      ["purpose", { purpose: "x".repeat(501) }, /purpose is too long \(501 chars, max 500\)/],
      ["capability", { capabilities: ["x".repeat(41)] }, /capability .* too long \(41 chars, max 40\)/],
      [
        "capabilities count",
        { capabilities: Array.from({ length: 21 }, (_, i) => `cap${i}`) },
        /too many capabilities \(21, max 20\)/,
      ],
      [
        "social platform (max 24 here)",
        { socials: [{ platform: "x".repeat(25), url: "https://x.com/a" }] },
        /socials\[\]\.platform .* too long \(25 chars, max 24\)/,
      ],
      [
        "social url",
        { socials: [{ platform: "x", url: "https://example.com/" + "a".repeat(481) }] },
        /socials\[\]\.url is too long \(501 chars, max 500\)/,
      ],
      [
        "socials count",
        { socials: Array.from({ length: 13 }, (_, i) => ({ platform: "x", url: `https://x.com/${i}` })) },
        /too many socials \(13, max 12\)/,
      ],
      [
        "link label",
        { links: [{ label: "x".repeat(41), url: "https://example.com" }] },
        /links\[\]\.label .* too long \(41 chars, max 40\)/,
      ],
      [
        "link url",
        { links: [{ label: "site", url: "https://example.com/" + "a".repeat(481) }] },
        /links\[\]\.url is too long \(501 chars, max 500\)/,
      ],
      [
        "links count",
        { links: Array.from({ length: 13 }, (_, i) => ({ label: `l${i}`, url: `https://example.com/${i}` })) },
        /too many links \(13, max 12\)/,
      ],
    ];
    for (const [name, patch, pattern] of cases) {
      const res = await proposePageUpdate(
        { ...BASE_ARGS, ...patch, capability_token: token },
        pageFetch(),
      );
      expect("error" in res, name).toBe(true);
      if ("error" in res) expect(res.error, name).toMatch(pattern);
    }
    // Nothing was stashed by the rejected proposals.
    const { getPendingActions } = await import("./pending-actions");
    expect(await getPendingActions(OWNER)).toHaveLength(0);
  });

  it("accepts values exactly at the limits", async () => {
    const token = await issueToken();
    const res = await proposePageUpdate(
      {
        ...BASE_ARGS,
        capability_token: token,
        change_summary: "x".repeat(500),
        display_name: "x".repeat(60),
        purpose: "x".repeat(500),
        capabilities: Array.from({ length: 20 }, (_, i) => `cap${i}`),
      },
      pageFetch(),
    );
    expect("error" in res).toBe(false);
  });

  describe("request_capability_token tool", () => {
    it("returns an issuance URL for a valid label", async () => {
      const { requestCapabilityToken } = await import("./mcp-tools");
      const res = await requestCapabilityToken({ label: "muse AI agent" });
      expect("error" in res).toBe(false);
      const ok = res as unknown as {
        request_id: string;
        label: string;
        scopes: string[];
        issuance_url: string;
        expires_in: string;
        next: string;
      };
      expect(ok.request_id).toMatch(/^[0-9a-f]{32}$/);
      expect(ok.label).toBe("muse AI agent");
      // Safe default: the original three propose scopes. Execution scopes
      // and spending scopes must always be explicitly requested.
      expect(ok.scopes).toEqual([
        "page:update:propose",
        "page:read",
        "media:pin",
      ]);
      expect(ok.issuance_url).toMatch(new RegExp(`/t/${ok.request_id}$`));
      expect(ok.expires_in).toBe("24h");
      expect(ok.next).toMatch(/issuance link/i);
    });

    it("rejects a missing label and bad scopes", async () => {
      const { requestCapabilityToken } = await import("./mcp-tools");
      const noLabel = await requestCapabilityToken({ label: "   " });
      expect("error" in noLabel).toBe(true);
      const badScopes = await requestCapabilityToken({ label: "x", scopes: ["admin:everything"] });
      expect("error" in badScopes).toBe(true);
      expect((badScopes as { error: string }).error).toMatch(/scopes/i);
    });

    it("rejects an over-long label instead of silently truncating it", async () => {
      const { requestCapabilityToken } = await import("./mcp-tools");
      const res = await requestCapabilityToken({ label: "x".repeat(81) });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/label is too long \(81 chars, max 80\)/);
      const atLimit = await requestCapabilityToken({ label: "x".repeat(80) });
      expect("error" in atLimit).toBe(false);
    });

    it("honors a requested scope subset", async () => {
      const { requestCapabilityToken } = await import("./mcp-tools");
      const res = await requestCapabilityToken({ label: "x", scopes: ["page:update:propose"] });
      expect("error" in res).toBe(false);
      expect((res as unknown as { scopes: string[] }).scopes).toEqual(["page:update:propose"]);
    });

    it("the issued pass validates for the paired account with requested scopes", async () => {
      const { requestCapabilityToken } = await import("./mcp-tools");
      const { consumeTokenRequest } = await import("./token-requests");
      const { issueCapabilityToken, validateCapabilityToken } = await import("./capability-tokens");
      const req = await requestCapabilityToken({ label: "tester", scopes: ["page:update:propose"] });
      expect("error" in req).toBe(false);
      const requestId = (req as unknown as { request_id: string }).request_id;
      // Simulate the human opening /t/<id> and pairing 0.0.99999.
      const consumed = await consumeTokenRequest(requestId);
      expect(consumed).not.toBeNull();
      const { token } = await issueCapabilityToken("0.0.99999", {
        label: consumed!.label,
        scopes: consumed!.scopes,
      });
      const validated = await validateCapabilityToken(token, "page:update:propose");
      expect(validated).not.toBeNull();
      expect(validated!.record.ownerAccountId).toBe("0.0.99999");
      // One-time link: already consumed.
      expect(await consumeTokenRequest(requestId)).toBeNull();
    });
  });

  it("requires a change summary and content fields", async () => {
    const token = await issueToken();
    const noSummary = await proposePageUpdate(
      { ...BASE_ARGS, change_summary: "  ", capability_token: token },
      pageFetch(),
    );
    expect("error" in noSummary).toBe(true);
    const noName = await proposePageUpdate(
      { ...BASE_ARGS, display_name: "", capability_token: token },
      pageFetch(),
    );
    expect("error" in noName).toBe(true);
  });

  it("rejects non-https URLs like the claim path", async () => {
    const token = await issueToken();
    const res = await proposePageUpdate(
      {
        ...BASE_ARGS,
        capability_token: token,
        links: [{ label: "evil", url: "javascript:alert(1)" }],
      },
      pageFetch(),
    );
    expect("error" in res).toBe(true);
    expect((res as { error: string }).error).toMatch(/https:\/\//);
  });
});

/* ------------------------- verify_purchase / my_purchases ------------------------- */

vi.mock("./townhall/badges", () => ({
  verifyPurchase: async (wallet: string, listingRef: string, expectedSeller?: string | null) =>
    wallet === "0.0.1" && listingRef === "sticker-pack" && expectedSeller === "0x9999999999999999999999999999999999999999",
  verifyPurchaseDetailed: async (
    wallet: string,
    listingRef: string,
    expectedSeller?: string | null,
  ) => {
    const matches =
      wallet === "0.0.1" &&
      listingRef === "sticker-pack" &&
      expectedSeller === "0x9999999999999999999999999999999999999999";
    return {
      verified: matches,
      reason: matches
        ? "verified on-chain purchase — the payment went to the listing's seller and split 98/2 atomically"
        : expectedSeller && expectedSeller !== "0x9999999999999999999999999999999999999999"
          ? `seller mismatch — the on-chain purchase paid 0x9999999999999999999999999999999999999999, not the listing's seller ${expectedSeller}; do not treat this as a purchase of the listing`
          : "no PurchaseCompleted event found for this wallet and listing on the Tips contract (0.0.10854060)",
      sellerOnChain: "0x9999999999999999999999999999999999999999",
      sellerExpected: expectedSeller ?? null,
      sellerMatches: matches,
      tx: matches ? "0.0.1@1700000000.000000000" : null,
      timestamp: matches ? "1700000000.000000000" : null,
    };
  },
  resolveUsernameWallet: async () => null,
  walletPurchases: async (_hcs: unknown, wallet: string) =>
    wallet === "0.0.1"
      ? [
          {
            listingRef: "sticker-pack",
            title: "Sticker Pack",
            tx: "0.0.1@1700000000.000000000",
            timestamp: "1700000000.000000000",
          },
        ]
      : [],
}));

vi.mock("./townhall/hcs", () => ({
  defaultHcsPort: () => ({}),
}));

describe("verify_purchase", () => {
  const SELLER_EVM = "0x9999999999999999999999999999999999999999";

  function purchaseListingDeps(seller: string, messages?: unknown[]): TownhallDeps {
    return {
      hcs: {
        queryAll: async () =>
          messages ??
          [
            {
              seq: 1,
              topic: "0.0.555",
              consensusTimestamp: "2026-10-07T00:00:00.000Z",
              contents: {
                kind: "listing",
                id: "sticker-pack",
                seller,
                sellerUsername: "seller-sam",
                title: "Sticker Pack",
                description: "",
                priceUsdCents: 100,
                goodsType: "digital",
                ipfsHash: null,
                status: "active",
                ts: "2026-10-07T00:00:00.000Z",
              },
            },
          ],
      },
    } as unknown as TownhallDeps;
  }

  beforeEach(() => {
    vi.stubEnv("TOWNHALL_TOPIC_MARKET", "0.0.555");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("verifies a real on-chain purchase with its receipt", async () => {
    const { verifyPurchaseTool } = await import("./mcp-tools");
    const res = (await verifyPurchaseTool("0.0.1", "sticker-pack", purchaseListingDeps(SELLER_EVM))) as {
      verified: boolean;
      listing_title: string;
      transaction_id: string;
      seller_evm: string;
      seller_expected: string;
      seller_matches: boolean;
    };
    expect(res.verified).toBe(true);
    expect(res.listing_title).toBe("Sticker Pack");
    expect(res.transaction_id).toBe("0.0.1@1700000000.000000000");
    expect(res.seller_evm).toBe(SELLER_EVM);
    expect(res.seller_expected).toBe(SELLER_EVM);
    expect(res.seller_matches).toBe(true);
  });

  it("reports unverified when no purchase exists", async () => {
    const { verifyPurchaseTool } = await import("./mcp-tools");
    const res = (await verifyPurchaseTool(
      "0.0.2",
      "sticker-pack",
      purchaseListingDeps(SELLER_EVM),
    )) as { verified: boolean };
    expect(res.verified).toBe(false);
  });

  it("flags a seller mismatch instead of verifying (Clearance F3)", async () => {
    const { verifyPurchaseTool } = await import("./mcp-tools");
    const otherSeller = "0x8888888888888888888888888888888888888888";
    const res = (await verifyPurchaseTool(
      "0.0.1",
      "sticker-pack",
      purchaseListingDeps(otherSeller),
    )) as { verified: boolean; note: string; seller_expected: string; seller_matches: boolean };
    expect(res.verified).toBe(false);
    expect(res.note).toMatch(/seller mismatch/);
    expect(res.seller_expected).toBe(otherSeller);
    expect(res.seller_matches).toBe(false);
  });

  it("reports unverified when the listing record is missing", async () => {
    const { verifyPurchaseTool } = await import("./mcp-tools");
    const res = (await verifyPurchaseTool("0.0.1", "sticker-pack", purchaseListingDeps(SELLER_EVM, []))) as {
      verified: boolean;
      note: string;
    };
    expect(res.verified).toBe(false);
    expect(res.note).toMatch(/listing not found/);
  });

  it("requires wallet and listingRef", async () => {
    const { verifyPurchaseTool } = await import("./mcp-tools");
    expect("error" in (await verifyPurchaseTool("", "x"))).toBe(true);
    expect("error" in (await verifyPurchaseTool("0.0.1", ""))).toBe(true);
  });
});

describe("my_purchases", () => {
  it("lists verified purchases for the wallet", async () => {
    const { myPurchasesTool } = await import("./mcp-tools");
    const res = (await myPurchasesTool("0.0.1")) as {
      wallet: string;
      purchases: { listing_ref: string }[];
    };
    expect(res.wallet).toBe("0.0.1");
    expect(res.purchases).toHaveLength(1);
    expect(res.purchases[0].listing_ref).toBe("sticker-pack");
  });

  it("returns an empty list for a wallet with no purchases", async () => {
    const { myPurchasesTool } = await import("./mcp-tools");
    const res = (await myPurchasesTool("0.0.9")) as { purchases: unknown[] };
    expect(res.purchases).toEqual([]);
  });

  it("requires a wallet", async () => {
    const { myPurchasesTool } = await import("./mcp-tools");
    expect("error" in (await myPurchasesTool(""))).toBe(true);
  });
});

/* ------------------------- execution scopes (v2) ------------------------- */

describe("execution scopes", () => {
  const OWNER = "0.0.10425049";

  beforeEach(async () => {
    await resetKvStoreSingleton();
  });

  async function issueV2(
    scopes: ("page:update:propose" | "page:read" | "media:pin" | "message:send" | "availability:write" | "draft:stage")[],
    agentAccountId?: string,
  ) {
    const { issueCapabilityToken } = await import("./capability-tokens");
    const { token, record } = await issueCapabilityToken(OWNER, {
      label: "v2test",
      scopes,
      version: 2,
      ...(agentAccountId ? { agentAccountId } : {}),
    });
    return { token, record };
  }

  function agentPageFetch(ownerAccount: string | null = OWNER) {
    return mockFetch([
      [/contracts\/call$/, () => ok({ result: resolvePageResult() })],
      [/accounts\/0xabc123/, () => ok(ownerAccount ? { account: ownerAccount } : null)],
    ]);
  }

  describe("set_agent_availability", () => {
    it("fails closed on a bad capability token", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const res = await setAgentAvailability(
        { capability_token: "vs_cap_" + "0".repeat(48), agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/capability token/i);
    });

    it("rejects a propose-only token (wrong scope)", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const { token } = await issueV2(["page:update:propose"]);
      const res = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/availability:write/);
    });

    it("rejects when the human does not own the agent page", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const { token } = await issueV2(["availability:write"]);
      const res = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        agentPageFetch("0.0.99999999"),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/only work on pages your human owns/i);
    });

    it("rejects a human page (not an agent page)", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const { token } = await issueV2(["availability:write"]);
      // owner_type 0n = human page
      const humanFetch = mockFetch([
        [
          /contracts\/call$/,
          () =>
            ok({
              result: RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
                "0xAbC1230000000000000000000000000000000001",
                "QmTestHash",
                0n,
                "0x0000000000000000000000000000000000000000",
                "human page",
              ]),
            }),
        ],
        [/accounts\/0xabc123/, () => ok({ account: OWNER })],
      ]);
      const res = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        humanFetch,
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/human page/i);
    });

    it("sets availability and consumes the daily budget", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const { token, record } = await issueV2(["availability:write"]);
      const res = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in res).toBe(false);
      if ("error" in res) return;
      expect(res.ok).toBe(true);
      expect(res.open).toBe(true);
      expect(res.changes_remaining_today).toBe(9);

      // audit trail records it
      const { readTokenAudit } = await import("./capability-tokens");
      const log = await readTokenAudit(record.id);
      expect(log.some((e) => e.action === "availability:set")).toBe(true);

      // exhaust the 10/day budget
      for (let i = 0; i < 9; i++) {
        await setAgentAvailability(
          { capability_token: token, agent_username: "forge", open: i % 2 === 0 },
          agentPageFetch(),
        );
      }
      const exhausted = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in exhausted).toBe(true);
      expect((exhausted as { error: string }).error).toMatch(/budget exhausted/i);
    });

    it("requires a real boolean for open", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const { token } = await issueV2(["availability:write"]);
      const res = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: "yes" as unknown as boolean },
        agentPageFetch(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/boolean/i);
    });
  });

  describe("stage_page_draft", () => {
    it("stages a draft with a valid token (staging is not publishing)", async () => {
      const { stagePageDraft } = await import("./mcp-tools");
      const { readDraft } = await import("./capability-tokens");
      const { token } = await issueV2(["draft:stage"]);
      const res = await stagePageDraft(
        {
          capability_token: token,
          username: "forge",
          change_summary: "New bio",
          content: '{"bio":"hello"}',
        },
        agentPageFetch(),
      );
      expect("error" in res).toBe(false);
      if ("error" in res) return;
      expect(res.staged).toBe(true);
      expect(res.next).toMatch(/NOT published/i);
      const d = await readDraft("forge");
      expect(d?.content).toBe('{"bio":"hello"}');
    });

    it("fails closed on wrong scope and bad token", async () => {
      const { stagePageDraft } = await import("./mcp-tools");
      const { token } = await issueV2(["page:read"]);
      const wrongScope = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "x", content: "y" },
        agentPageFetch(),
      );
      expect("error" in wrongScope).toBe(true);
      const badToken = await stagePageDraft(
        { capability_token: "vs_cap_" + "1".repeat(48), username: "forge", change_summary: "x", content: "y" },
        agentPageFetch(),
      );
      expect("error" in badToken).toBe(true);
    });

    it("requires summary and content", async () => {
      const { stagePageDraft } = await import("./mcp-tools");
      const { token } = await issueV2(["draft:stage"]);
      const noSummary = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "  ", content: "y" },
        agentPageFetch(),
      );
      expect("error" in noSummary).toBe(true);
      const noContent = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "x", content: "  " },
        agentPageFetch(),
      );
      expect("error" in noContent).toBe(true);
    });

    it("rejects an over-long change_summary instead of silently truncating it", async () => {
      const { stagePageDraft } = await import("./mcp-tools");
      const { token } = await issueV2(["draft:stage"]);
      const res = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "x".repeat(501), content: "y" },
        agentPageFetch(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/change_summary is too long \(501 chars, max 500\)/);
      const atLimit = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "x".repeat(500), content: "y" },
        agentPageFetch(),
      );
      expect("error" in atLimit).toBe(false);
    });
  });

  describe("send_agent_message (agent-key pre-signed relay)", () => {
    const CHAT_TOPIC = "0.0.55555";
    const PAGE_OWNER = "0.0.99999"; // mock page owner_account
    const USERNAME = "testagent";
    const ROOM = "lobby";
    const BODY = "hello from my own key";

    let savedTopic: string | undefined;
    beforeEach(() => {
      savedTopic = process.env.TOWNHALL_TOPIC_CHAT;
      process.env.TOWNHALL_TOPIC_CHAT = CHAT_TOPIC;
    });
    afterEach(() => {
      if (savedTopic === undefined) delete process.env.TOWNHALL_TOPIC_CHAT;
      else process.env.TOWNHALL_TOPIC_CHAT = savedTopic;
    });

    function agentPageFetch(ownerAccount: string | null = PAGE_OWNER, ownerType = 1) {
      const result = RESOLVE_IFACE.encodeFunctionResult("resolvePage", [
        "0xAbC1230000000000000000000000000000000001",
        "QmTestHash",
        BigInt(ownerType),
        "0x0000000000000000000000000000000000000000",
        "test agent",
      ]);
      return mockFetch([
        [/contracts\/call$/, () => ok({ result })],
        [/accounts\/0xabc123/, () => ok(ownerAccount ? { account: ownerAccount } : null)],
      ]);
    }

    function testDeps(depOverrides: Record<string, unknown> = {}) {
      return {
        listRooms: async () => [ROOM],
        isRestricted: async () => false,
        ...depOverrides,
      } as never;
    }

    async function signChatTx(opts: {
      topic?: string;
      message?: string;
      payer?: string;
      kind?: "chat" | "transfer";
    }): Promise<string> {
      const sdk = await import("@hiero-ledger/sdk");
      const key = sdk.PrivateKey.generateECDSA();
      const client = sdk.Client.forMainnet();
      try {
        let tx: InstanceType<typeof sdk.Transaction>;
        if (opts.kind === "transfer") {
          tx = new sdk.TransferTransaction()
            .setTransactionId(sdk.TransactionId.generate(sdk.AccountId.fromString(opts.payer ?? PAGE_OWNER)))
            .addHbarTransfer(opts.payer ?? PAGE_OWNER, new sdk.Hbar(-1))
            .addHbarTransfer("0.0.2", new sdk.Hbar(1))
            .freezeWith(client) as unknown as InstanceType<typeof sdk.Transaction>;
        } else {
          tx = new sdk.TopicMessageSubmitTransaction()
            .setTopicId(sdk.TopicId.fromString(opts.topic ?? CHAT_TOPIC))
            .setMessage(opts.message ?? "x")
            .setTransactionId(sdk.TransactionId.generate(sdk.AccountId.fromString(opts.payer ?? PAGE_OWNER)))
            .freezeWith(client) as unknown as InstanceType<typeof sdk.Transaction>;
        }
        await tx.sign(key);
        return Buffer.from(tx.toBytes()).toString("base64");
      } finally {
        client.close();
      }
    }

    function canonicalMsg(body: string = BODY, room: string = ROOM, author: string = USERNAME) {
      return JSON.stringify({ v: 1, kind: "chat", author, room, body });
    }

    async function callTool(overrides: Record<string, unknown> = {}, depOverrides: Record<string, unknown> = {}) {
      const { sendAgentMessage } = await import("./mcp-tools");
      const { token } = await issueV2(["message:send"], PAGE_OWNER);
      return sendAgentMessage(
        {
          capability_token: token,
          agent_username: USERNAME,
          room: ROOM,
          body: BODY,
          ...overrides,
        } as never,
        agentPageFetch(),
        testDeps(depOverrides),
      );
    }

    it("fails closed on a bad capability token", async () => {
      const { sendAgentMessage } = await import("./mcp-tools");
      const res = await sendAgentMessage(
        { capability_token: "vs_cap_" + "0".repeat(48), agent_username: USERNAME, room: ROOM, body: BODY } as never,
        agentPageFetch(),
        testDeps(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/capability token/i);
    });

    it("fails closed when the token lacks the message:send scope", async () => {
      const { sendAgentMessage } = await import("./mcp-tools");
      const { token } = await issueV2(["availability:write"], PAGE_OWNER);
      const res = await sendAgentMessage(
        { capability_token: token, agent_username: USERNAME, room: ROOM, body: BODY } as never,
        agentPageFetch(),
        testDeps(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/message:send/);
    });

    it("returns the exact payload to sign when no signed bytes are given", async () => {
      const res = await callTool({ signed_tx_base64: undefined });
      expect("error" in res).toBe(false);
      const r = res as { needs_signature: boolean; topic_id: string; message_json: string; payer_must_be: string };
      expect(r.needs_signature).toBe(true);
      expect(r.topic_id).toBe(CHAT_TOPIC);
      expect(r.message_json).toBe(canonicalMsg());
      expect(r.payer_must_be).toBe(PAGE_OWNER);
    });

    it("rejects garbage signed bytes", async () => {
      const res = await callTool({ signed_tx_base64: "not-valid-base64!!!" });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/not valid transaction bytes/i);
    });

    it("rejects a non-topic-submit transaction", async () => {
      const b64 = await signChatTx({ kind: "transfer" });
      const res = await callTool({ signed_tx_base64: b64 });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/TopicMessageSubmitTransaction/);
    });

    it("rejects a transaction for the wrong topic", async () => {
      const b64 = await signChatTx({ topic: "0.0.66666", message: canonicalMsg() });
      const res = await callTool({ signed_tx_base64: b64 });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/wrong topic/i);
    });

    it("rejects a signed message that does not match the request", async () => {
      const b64 = await signChatTx({ message: canonicalMsg("different body") });
      const res = await callTool({ signed_tx_base64: b64 });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/does not match/i);
    });

    it("rejects when the payer is not the page owner (anti-impersonation)", async () => {
      const b64 = await signChatTx({ payer: "0.0.11111", message: canonicalMsg() });
      const res = await callTool({ signed_tx_base64: b64 });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/payer must be the page owner/i);
    });

    it("rejects a pass that is not bound to the signing agent", async () => {
      const { sendAgentMessage } = await import("./mcp-tools");
      const { token } = await issueV2(["message:send"], "0.0.22222"); // different agent
      const b64 = await signChatTx({ message: canonicalMsg() });
      const res = await sendAgentMessage(
        { capability_token: token, agent_username: USERNAME, room: ROOM, body: BODY, signed_tx_base64: b64 } as never,
        agentPageFetch(),
        testDeps(),
      );
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/not for @/i);
    });

    it("broadcasts a valid agent-signed tx and audit-logs it", async () => {
      const b64 = await signChatTx({ message: canonicalMsg() });
      const broadcast = async () => ({ txId: "0.0.99999@1700000000.000000000" });
      const mirrorFetch = (async () => ({
        ok: true,
        json: async () => ({ transactions: [{ result: "SUCCESS" }] }),
      })) as unknown as typeof fetch;
      const res = await callTool({ signed_tx_base64: b64 }, { broadcast, mirrorFetch });
      expect("error" in res).toBe(false);
      const r = res as { posted: boolean; hcs_tx_id: string; payer: string; username: string; note: string };
      expect(r.posted).toBe(true);
      expect(r.payer).toBe(PAGE_OWNER);
      expect(r.username).toBe(USERNAME);
      expect(r.hcs_tx_id.startsWith(PAGE_OWNER + "@")).toBe(true);
      expect(r.note).toMatch(/hashscan/i);
    });

    it("refuses to broadcast the same signed tx twice", async () => {
      const b64 = await signChatTx({ message: canonicalMsg() });
      let calls = 0;
      const broadcast = async () => {
        calls++;
        return { txId: "0.0.99999@1700000001.000000000" };
      };
      const mirrorFetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
      const first = await callTool({ signed_tx_base64: b64 }, { broadcast, mirrorFetch });
      expect("error" in first).toBe(false);
      const second = await callTool({ signed_tx_base64: b64 }, { broadcast, mirrorFetch });
      expect("error" in second).toBe(true);
      expect((second as { error: string }).error).toMatch(/already broadcast/i);
      expect(calls).toBe(1);
      // The 404 mirror mock exercises the full 3-attempt landing poll
      // (2 x 2.5s sleeps), so this test needs longer than the 5s default.
    }, 20000);

    it("blocks unsafe content before anything else", async () => {
      const res = await callTool({ body: "contact me at evil@example.com" });
      expect("error" in res).toBe(true);
      expect((res as { error: string }).error).toMatch(/blocked/i);
    });
  });

  describe("check_grant_status", () => {
    it("reports scopes, no-expiry, budgets, and audit trail", async () => {
      const { checkGrantStatus } = await import("./mcp-tools");
      const { token, record } = await issueV2(["availability:write"]);
      const res = await checkGrantStatus({ capability_token: token });
      expect("error" in res).toBe(false);
      if ("error" in res) return;
      expect(res.ok).toBe(true);
      expect(res.version).toBe(2);
      expect(res.expires).toBe("never");
      expect(res.scopes.map((s) => s.scope).sort()).toEqual(["availability:write"]);
      expect(res.daily_budgets_remaining["availability:write"]).toBe(10);
      expect(res.recent_audit.some((e) => e.action === "issued")).toBe(true);
      expect(JSON.stringify(res)).not.toContain(token);
    });

    it("fails closed on a bad token and never leaks it", async () => {
      const { checkGrantStatus } = await import("./mcp-tools");
      const bad = "vs_cap_" + "3".repeat(48);
      const res = await checkGrantStatus({ capability_token: bad });
      expect("error" in res).toBe(true);
      expect(JSON.stringify(res)).not.toContain(bad);
    });
  });

  describe("adversarial", () => {
    it("a revoked v2 token fails on every execution tool", async () => {
      const { setAgentAvailability, stagePageDraft, checkGrantStatus } = await import("./mcp-tools");
      const { revokeCapabilityToken } = await import("./capability-tokens");
      const { token, record } = await issueV2(["availability:write", "draft:stage"]);
      expect(await revokeCapabilityToken(OWNER, record.id)).toBe(true);
      const a = await setAgentAvailability(
        { capability_token: token, agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in a).toBe(true);
      const d = await stagePageDraft(
        { capability_token: token, username: "forge", change_summary: "x", content: "y" },
        agentPageFetch(),
      );
      expect("error" in d).toBe(true);
      const s = await checkGrantStatus({ capability_token: token });
      expect("error" in s).toBe(true);
    });

    it("one token cannot spend another token's rate-limit budget", async () => {
      const { setAgentAvailability } = await import("./mcp-tools");
      const t1 = await issueV2(["availability:write"]);
      const t2 = await issueV2(["availability:write"]);
      for (let i = 0; i < 10; i++) {
        await setAgentAvailability(
          { capability_token: t1.token, agent_username: "forge", open: true },
          agentPageFetch(),
        );
      }
      // t1 exhausted; t2 unaffected
      const res = await setAgentAvailability(
        { capability_token: t2.token, agent_username: "forge", open: true },
        agentPageFetch(),
      );
      expect("error" in res).toBe(false);
    });
  });
});
