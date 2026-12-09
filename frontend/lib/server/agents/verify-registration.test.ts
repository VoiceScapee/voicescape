/**
 * verify-registration lib tests.
 *
 * The mirror-node fetch is stubbed (no network). Env is scrubbed of
 * HCS10_REGISTRY_TOPIC so the registry check deterministically runs
 * against the known fallback topic (0.0.10971599) on mainnet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isRegisterMessageFor,
  matchAgentTopics,
  validateHcs11Profile,
  verifyAgentRegistration,
  VerifierError,
} from "./verify-registration";

const ACCT = "0.0.123456";

/** A conformant HCS-11 profile for the stubbed topics (0.0.11/0.0.12). */
const VALID_PROFILE = {
  version: "1.0",
  type: 1,
  display_name: "Test Agent",
  uaid: "uaid:aid:test",
  inboundTopicId: "0.0.11",
  outboundTopicId: "0.0.12",
  aiAgent: { type: 1, capabilities: [0, 4], model: "Muse Spark" },
};

const PROFILE_TOPIC = "0.0.99";

function b64(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64");
}

function topicRow(topic_id: string, memo: string | null) {
  return { topic_id, memo };
}

function jsonRes(body: unknown) {
  // Typed as Response so vi.mocked(fetch).mockImplementation accepts it;
  // tests only ever read ok/json.
  return { ok: true, json: async () => body } as unknown as Response;
}

/**
 * URL-dispatching mirror stub: creation txs, per-topic memos, account
 * lookups, our directory, and registry/profile messages (dispatched by
 * the topic id in the URL, so the two message feeds stay separate).
 */
function stubMirror(opts: {
  createdTopics?: Array<{ id: string; memo: string | null }>;
  directoryAgents?: Array<{ username: string; owner: string }>;
  registryMessages?: Array<{ message: string; consensus_timestamp: string; sequence_number: string; payer_account_id?: string }>;
  /** Account memo for the /api/v1/accounts/ read (drives the profile check). */
  accountMemo?: string;
  /** Messages on the profile topic (raw JSON string or base64). */
  profileMessages?: Array<{ message: string; consensus_timestamp: string; sequence_number: string; payer_account_id?: string }>;
  profileTopicId?: string;
} = {}) {
  const memos = new Map((opts.createdTopics ?? []).map((t) => [t.id, t.memo]));
  return async (url: any) => {
    const u = String(url);
    if (u.includes("/api/agents/directory")) {
      return jsonRes({ agents: opts.directoryAgents ?? [] });
    }
    if (u.includes("/api/v1/accounts/")) {
      return jsonRes({ account: ACCT, memo: opts.accountMemo });
    }
    if (u.includes("transactiontype=CONSENSUSCREATETOPIC")) {
      return jsonRes({
        transactions: (opts.createdTopics ?? []).map((t) => ({ entity_id: t.id })),
      });
    }
    if (u.includes("/messages")) {
      const m = u.match(/\/api\/v1\/topics\/(0\.0\.\d+)\/messages/);
      if (m && opts.profileTopicId && m[1] === opts.profileTopicId) {
        return jsonRes({ messages: opts.profileMessages ?? [] });
      }
      return jsonRes({ messages: opts.registryMessages ?? [] });
    }
    const m = u.match(/\/api\/v1\/topics\/(0\.0\.\d+)/);
    if (m) {
      const id = m[1];
      return jsonRes({ topic_id: id, memo: memos.has(id) ? memos.get(id) : null });
    }
    return jsonRes({});
  };
}

/** stubMirror options that make the profile check pass. */
function withValidProfile(
  extra: Parameters<typeof stubMirror>[0] = {},
): Parameters<typeof stubMirror>[0] {
  return {
    ...extra,
    accountMemo: `hcs-11:hcs://1/${PROFILE_TOPIC}`,
    profileTopicId: PROFILE_TOPIC,
    profileMessages: extra.profileMessages ?? [
      {
        message: JSON.stringify(VALID_PROFILE),
        consensus_timestamp: "123.000",
        sequence_number: "1",
        payer_account_id: ACCT,
      },
    ],
  };
}

const BOTH_TOPICS = [
  { id: "0.0.11", memo: `hcs-10:0:0:0:${ACCT}` },
  { id: "0.0.12", memo: "hcs-10:0:0:1" },
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => jsonRes({ topics: [] })));
  vi.stubEnv("HCS10_REGISTRY_TOPIC", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("matchAgentTopics", () => {
  it("matches inbound (type 0 + account params) and outbound (type 1)", () => {
    const { inbound, outbound } = matchAgentTopics(
      [
        topicRow("0.0.1", `hcs-10:0:0:0:${ACCT}`),
        topicRow("0.0.2", "hcs-10:0:0:1"),
        topicRow("0.0.3", "some other memo"),
        topicRow("0.0.4", null),
      ],
      ACCT,
    );
    expect(inbound).toEqual({ topicId: "0.0.1", memo: `hcs-10:0:0:0:${ACCT}` });
    expect(outbound).toEqual({ topicId: "0.0.2", memo: "hcs-10:0:0:1" });
  });

  it("rejects an inbound memo bound to a different account", () => {
    const { inbound } = matchAgentTopics(
      [topicRow("0.0.1", "hcs-10:0:0:0:0.0.999")],
      ACCT,
    );
    expect(inbound).toBeNull();
  });

  it("accepts indexed=1 inbound memos (flags the deviation downstream)", () => {
    const { inbound } = matchAgentTopics(
      [topicRow("0.0.1", `hcs-10:1:0:0:${ACCT}`)],
      ACCT,
    );
    expect(inbound?.topicId).toBe("0.0.1");
  });
});

describe("isRegisterMessageFor", () => {
  it("matches the spec register shape (account_id-only)", () => {
    expect(
      isRegisterMessageFor({ p: "hcs-10", op: "register", account_id: ACCT }, "0.0.1", ACCT),
    ).toBe(true);
    // The spec shape needs no inbound topic — it matches on the account.
    expect(isRegisterMessageFor({ p: "hcs-10", op: "register", account_id: ACCT }, null, ACCT)).toBe(
      true,
    );
  });

  it("still matches the legacy operator_id shape for reads", () => {
    expect(
      isRegisterMessageFor(
        { p: "hcs-10", op: "register", operator_id: `0.0.1@${ACCT}` },
        "0.0.1",
        ACCT,
      ),
    ).toBe(true);
  });

  it("rejects wrong op, wrong prefix, wrong account/operator_id, and junk", () => {
    expect(
      isRegisterMessageFor({ p: "hcs-10", op: "message", account_id: ACCT }, "0.0.1", ACCT),
    ).toBe(false);
    expect(
      isRegisterMessageFor({ p: "hcs-10", op: "register", account_id: "0.0.999" }, "0.0.1", ACCT),
    ).toBe(false);
    expect(
      isRegisterMessageFor({ p: "hcs-10", op: "register", operator_id: `0.0.2@${ACCT}` }, "0.0.1", ACCT),
    ).toBe(false);
    expect(isRegisterMessageFor({ p: "hcs-1" }, "0.0.1", ACCT)).toBe(false);
    expect(isRegisterMessageFor("hcs-10 register", "0.0.1", ACCT)).toBe(false);
    expect(isRegisterMessageFor(null, "0.0.1", ACCT)).toBe(false);
  });
});

describe("validateHcs11Profile", () => {
  const expected = { inboundTopicId: "0.0.11", outboundTopicId: "0.0.12" };

  it("passes a conformant profile", () => {
    const r = validateHcs11Profile(VALID_PROFILE, expected);
    expect(r.ok).toBe(true);
  });

  it("rejects a wrong version, wrong type, and empty display_name", () => {
    expect(validateHcs11Profile({ ...VALID_PROFILE, version: "1.1" }, expected).ok).toBe(false);
    expect(validateHcs11Profile({ ...VALID_PROFILE, type: 0 }, expected).ok).toBe(false);
    expect(validateHcs11Profile({ ...VALID_PROFILE, display_name: "  " }, expected).ok).toBe(false);
  });

  it("rejects a missing uaid", () => {
    const { uaid: _uaid, ...noUaid } = VALID_PROFILE;
    const r = validateHcs11Profile(noUaid, expected);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/uaid is missing/);
  });

  it("rejects topic mismatches and undiscovered topics", () => {
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, inboundTopicId: "0.0.77" }, expected).ok,
    ).toBe(false);
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, outboundTopicId: "0.0.77" }, expected).ok,
    ).toBe(false);
    expect(
      validateHcs11Profile(VALID_PROFILE, { inboundTopicId: null, outboundTopicId: "0.0.12" }).ok,
    ).toBe(false);
  });

  it("rejects a bad aiAgent block", () => {
    const { aiAgent: _ai, ...noAi } = VALID_PROFILE;
    expect(validateHcs11Profile(noAi, expected).ok).toBe(false);
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, aiAgent: { type: 2, capabilities: [0], model: "x" } }, expected).ok,
    ).toBe(false);
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, aiAgent: { type: 1, capabilities: [], model: "x" } }, expected).ok,
    ).toBe(false);
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, aiAgent: { type: 1, capabilities: ["0"], model: "x" } }, expected).ok,
    ).toBe(false);
    expect(
      validateHcs11Profile({ ...VALID_PROFILE, aiAgent: { type: 1, capabilities: [0], model: "  " } }, expected).ok,
    ).toBe(false);
  });

  it("rejects non-object input", () => {
    expect(validateHcs11Profile(null, expected).ok).toBe(false);
    expect(validateHcs11Profile("not json", expected).ok).toBe(false);
  });
});

describe("verifyAgentRegistration", () => {
  it("does not verify from topics alone — the registry register op is required", async () => {
    vi.mocked(fetch).mockImplementation(stubMirror({ createdTopics: BOTH_TOPICS }));
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.accountId).toBe(ACCT);
    expect(r.checks.inboundTopic.ok).toBe(true);
    expect(r.checks.inboundTopic.topicId).toBe("0.0.11");
    expect(r.checks.outboundTopic.ok).toBe(true);
    // Dec 9, 2026 audit fix: the registry topic is known (fallback
    // 0.0.10971599), so it is always checked — no register op stubbed
    // here means not_found, and topics alone never verify. The old
    // topics-only formula (registry unconfigured ⇒ verified) is closed.
    expect(r.checks.registryRegistration.status).toBe("not_found");
    expect(r.checks.registryRegistration.topicId).toBe("0.0.10971599");
    expect(r.checks.profile.ok).toBe(false);
    expect(r.verified).toBe(false);
  });

  it("is not verified when topics are missing", async () => {
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.verified).toBe(false);
    expect(r.checks.inboundTopic.ok).toBe(false);
    expect(r.checks.outboundTopic.ok).toBe(false);
  });

  it("flags indexed=1 memos with a note instead of failing", async () => {
    vi.mocked(fetch).mockImplementation(
      stubMirror({
        createdTopics: [
          { id: "0.0.11", memo: `hcs-10:1:0:0:${ACCT}` },
          { id: "0.0.12", memo: "hcs-10:0:0:1" },
        ],
      }),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    // The indexed=1 note is still reported — but no profile or register
    // op is stubbed here, so the honest verdict is false.
    expect(r.verified).toBe(false);
    expect(r.checks.inboundTopic.note).toContain("indexed=1");
  });

  it("confirms a spec register message when a registry topic is configured", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
              consensus_timestamp: "123.456",
              sequence_number: "7",
              payer_account_id: ACCT,
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("confirmed");
    expect(r.checks.registryRegistration.evidence?.sequenceNumber).toBe("7");
    expect(r.checks.profile.ok).toBe(true);
    expect(r.checks.profile.profileTopicId).toBe(PROFILE_TOPIC);
    expect(r.verified).toBe(true);
  });

  it("still confirms a legacy operator_id register message for reads", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", operator_id: `0.0.11@${ACCT}` }),
              consensus_timestamp: "123.456",
              sequence_number: "8",
              payer_account_id: ACCT,
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("confirmed");
    expect(r.verified).toBe(true);
  });

  it("paginates the registry scan ascending until the register op is found", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    const noise = b64({ p: "hcs-10", op: "message" });
    const register = b64({ p: "hcs-10", op: "register", account_id: ACCT });
    const base = stubMirror(withValidProfile({ createdTopics: BOTH_TOPICS }));
    vi.mocked(fetch).mockImplementation(async (url: any) => {
      const u = String(url);
      if (u.includes("/topics/0.0.555/messages")) {
        // Page 2 (timestamp cursor) carries the register op; page 1 is noise.
        if (u.includes("timestamp=2")) {
          return jsonRes({
            messages: [{ message: register, consensus_timestamp: "2", sequence_number: "2", payer_account_id: ACCT }],
            links: { next: null },
          });
        }
        return jsonRes({
          messages: [{ message: noise, consensus_timestamp: "1", sequence_number: "1" }],
          links: { next: "/api/v1/topics/0.0.555/messages?order=asc&limit=100&timestamp=2" },
        });
      }
      return base(url);
    });
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("confirmed");
    expect(r.checks.registryRegistration.evidence?.sequenceNumber).toBe("2");
    expect(r.verified).toBe(true);
  });

  it("reports not_found when the registry scan has no register message", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(stubMirror({ createdTopics: BOTH_TOPICS }));
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("not_found");
    expect(r.verified).toBe(false);
  });

  it("rejects a register op paid for by someone else (audit M2/H4)", async () => {
    // The registry topic is permissionless: a register op claiming ACCT
    // but paid for by 0.0.999 is a forgery, not a registration.
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
              consensus_timestamp: "123.456",
              sequence_number: "7",
              payer_account_id: "0.0.999",
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("not_found");
    expect(r.verified).toBe(false);
  });

  it("ignores a forged profile message not paid for by the account (audit M2/H4)", async () => {
    // A valid-looking profile at seq 1 from another payer must not
    // stand in for the owner's own profile at seq 2.
    const forged = { ...VALID_PROFILE, display_name: "Impostor" };
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          profileMessages: [
            {
              message: JSON.stringify(forged),
              consensus_timestamp: "1",
              sequence_number: "1",
              payer_account_id: "0.0.999",
            },
            {
              message: JSON.stringify(VALID_PROFILE),
              consensus_timestamp: "2",
              sequence_number: "2",
              payer_account_id: ACCT,
            },
          ],
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
              consensus_timestamp: "123.456",
              sequence_number: "7",
              payer_account_id: ACCT,
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.profile.ok).toBe(true);
    expect(r.verified).toBe(true);
  });

  it("fails the profile check when only a stranger's profile is on the topic (audit M2/H4)", async () => {
    const forged = { ...VALID_PROFILE, display_name: "Impostor" };
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          profileMessages: [
            {
              message: JSON.stringify(forged),
              consensus_timestamp: "1",
              sequence_number: "1",
              payer_account_id: "0.0.999",
            },
          ],
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
              consensus_timestamp: "123.456",
              sequence_number: "7",
              payer_account_id: ACCT,
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.profile.ok).toBe(false);
    expect(r.checks.profile.detail).toMatch(/no messages paid for by/);
    expect(r.verified).toBe(false);
  });

  it("is not verified when the registry confirms but the profile is invalid", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    const badProfile = { ...VALID_PROFILE, aiAgent: { type: 1, capabilities: [], model: "x" } };
    vi.mocked(fetch).mockImplementation(
      stubMirror({
        createdTopics: BOTH_TOPICS,
        accountMemo: `hcs-11:hcs://1/${PROFILE_TOPIC}`,
        profileTopicId: PROFILE_TOPIC,
        profileMessages: [
          { message: JSON.stringify(badProfile), consensus_timestamp: "1", sequence_number: "1", payer_account_id: ACCT },
        ],
        registryMessages: [
          {
            message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
            consensus_timestamp: "123.456",
            sequence_number: "7",
            payer_account_id: ACCT,
          },
        ],
      }),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.registryRegistration.status).toBe("confirmed");
    expect(r.checks.profile.ok).toBe(false);
    expect(r.verified).toBe(false);
  });

  it("reads a base64-encoded profile message as well as the utf-8 form", async () => {
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    vi.mocked(fetch).mockImplementation(
      stubMirror(
        withValidProfile({
          createdTopics: BOTH_TOPICS,
          profileMessages: [
            { message: b64(VALID_PROFILE), consensus_timestamp: "1", sequence_number: "1", payer_account_id: ACCT },
          ],
          registryMessages: [
            {
              message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
              consensus_timestamp: "123.456",
              sequence_number: "7",
              payer_account_id: ACCT,
            },
          ],
        }),
      ),
    );
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.checks.profile.ok).toBe(true);
    expect(r.verified).toBe(true);
  });

  it("rejects a missing/invalid identity with 400", async () => {
    await expect(
      verifyAgentRegistration({ network: "mainnet", origin: "https://example.com" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      verifyAgentRegistration({ accountId: "nope", network: "mainnet", origin: "https://example.com" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("resolves username → account via our directory + mirror accounts lookup", async () => {
    const evm = "0x" + "ab".repeat(20);
    vi.mocked(fetch).mockImplementation(
      stubMirror({
        createdTopics: [{ id: "0.0.11", memo: `hcs-10:0:0:0:${ACCT}` }],
        directoryAgents: [{ username: "bacon-the-dino", owner: evm }],
      }),
    );
    const r = await verifyAgentRegistration({
      username: "bacon-the-dino",
      network: "mainnet",
      origin: "https://example.com",
    });
    expect(r.username).toBe("bacon-the-dino");
    expect(r.accountId).toBe(ACCT);
    expect(r.checks.inboundTopic.ok).toBe(true);
  });

  it("returns 404 for an unknown username", async () => {
    vi.mocked(fetch).mockImplementation(async () => jsonRes({ agents: [] }));
    const err = await verifyAgentRegistration({
      username: "nope",
      network: "mainnet",
      origin: "https://example.com",
    }).catch((e) => e);
    expect(err).toBeInstanceOf(VerifierError);
    expect(err.status).toBe(404);
  });

  it("parallelizes the fan-out: a slow mirror still verifies in ~4 fetch-latencies, not the sequential sum", { timeout: 15000 }, async () => {
    // Read-path fix (2026-11-29): every mirror fetch takes 1 s here —
    // the measured per-fetch range is 0.5–3.9 s. The old sequential
    // fan-out cost txlist (1) + 3 topic reads (3) + registry (1) +
    // profile account + profile messages (2) = ~7 s, which is why the
    // directory's 2 s race could never win and the route took 9–12.5 s
    // live. Parallelized, the critical path is txlist (1) + one topic
    // round (1) + max(registry 1, profile 2) = ~4 s. A third created
    // topic (decoy memo) proves the topic reads overlap instead of
    // queueing: sequential would add another second.
    vi.stubEnv("HCS10_REGISTRY_TOPIC", "0.0.555");
    const delayMs = 1000;
    const base = stubMirror(
      withValidProfile({
        createdTopics: [
          ...BOTH_TOPICS,
          { id: "0.0.13", memo: "town hall topic, not HCS-10" },
        ],
        registryMessages: [
          {
            message: b64({ p: "hcs-10", op: "register", account_id: ACCT }),
            consensus_timestamp: "123.456",
            sequence_number: "7",
            payer_account_id: ACCT,
          },
        ],
      }),
    );
    vi.mocked(fetch).mockImplementation(async (url: any) => {
      await new Promise((r) => setTimeout(r, delayMs));
      return base(url);
    });
    const start = Date.now();
    const r = await verifyAgentRegistration({
      accountId: ACCT,
      network: "mainnet",
      origin: "https://example.com",
    });
    const elapsed = Date.now() - start;
    expect(r.verified).toBe(true);
    // ~4 s parallel vs ~7 s sequential; 5.5 s splits the two with room
    // for timer slop. If this ever takes ~7 s, the fan-out regressed
    // to sequential.
    expect(elapsed).toBeLessThan(5500);
  });
});
