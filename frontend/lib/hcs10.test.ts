/**
 * HCS-10 memo / register-message unit tests.
 *
 * Guarantees:
 * 1. Memo build/parse round-trips for all three topic types.
 * 2. Malformed memos are rejected, never silently accepted.
 * 3. Register messages always carry p:"hcs-10", op:"register", and a
 *    well-formed account_id (spec shape — no operator_id, no data).
 * 4. Voicescape agent profiles require a name, description, valid
 *    username, and at least one capability.
 * 5. Registry topic resolution falls back to the known Voicescape
 *    registry topic (0.0.10971599, verified on mainnet) — never a
 *    fabricated id, and an env override always wins.
 */
import { describe, expect, it } from "vitest";
import {
  HCS10_OP,
  HCS10_TOPIC_TYPE,
  buildHcs10RegisterMessage,
  buildHcs10TopicMemo,
  buildHcs14Uaid,
  buildVoicescapeAgentProfile,
  buildVoicescapeAgentProfileWithUaid,
  mapCapabilitiesToHcs11Enums,
  mapCapabilitiesToSkills,
  getHcs10RegistryTopic,
  hcs10RegistrationSteps,
  isHcs10TopicMemo,
  parseHcs10TopicMemo,
} from "./hcs10";

describe("buildHcs10TopicMemo", () => {
  it("builds the canonical memo format", () => {
    expect(
      buildHcs10TopicMemo({
        indexed: 1,
        ttl: 0,
        type: HCS10_TOPIC_TYPE.INBOUND,
        params: "0.0.1234",
      }),
    ).toBe("hcs-10:1:0:0:0.0.1234");
  });

  it("omits the params segment when absent", () => {
    expect(
      buildHcs10TopicMemo({
        indexed: 0,
        ttl: 86400,
        type: HCS10_TOPIC_TYPE.OUTBOUND,
      }),
    ).toBe("hcs-10:0:86400:1");
  });

  it("rejects an unknown topic type", () => {
    expect(() =>
      buildHcs10TopicMemo({ indexed: 1, ttl: 0, type: 9 as never }),
    ).toThrow(/unknown topic type/);
  });

  it("rejects params containing a colon", () => {
    expect(() =>
      buildHcs10TopicMemo({
        indexed: 1,
        ttl: 0,
        type: HCS10_TOPIC_TYPE.INBOUND,
        params: "a:b",
      }),
    ).toThrow(/must not contain ':'/);
  });

  it("rejects memos over 100 bytes (Hedera topic memo limit)", () => {
    expect(() =>
      buildHcs10TopicMemo({
        indexed: 1,
        ttl: 0,
        type: HCS10_TOPIC_TYPE.INBOUND,
        params: "x".repeat(200),
      }),
    ).toThrow(/exceeds 100 bytes/);
  });

  it("measures the limit in UTF-8 bytes, not characters", () => {
    // 45 "é" chars = 45 JS chars but 90 UTF-8 bytes; plus the
    // "hcs-10:1:0:0:" prefix (13 bytes) = 103 bytes total, over the
    // limit — a .length check would have passed it (58 chars).
    expect(() =>
      buildHcs10TopicMemo({
        indexed: 1,
        ttl: 0,
        type: HCS10_TOPIC_TYPE.INBOUND,
        params: "é".repeat(45),
      }),
    ).toThrow(/exceeds 100 bytes \(103\)/);
    // 40 "é" chars = 80 bytes + 13 prefix = 93 bytes: fits.
    expect(
      buildHcs10TopicMemo({
        indexed: 1,
        ttl: 0,
        type: HCS10_TOPIC_TYPE.INBOUND,
        params: "é".repeat(40),
      }),
    ).toBe(`hcs-10:1:0:0:${"é".repeat(40)}`);
  });
});

describe("parseHcs10TopicMemo", () => {
  it("round-trips build output for every topic type", () => {
    for (const type of Object.values(HCS10_TOPIC_TYPE)) {
      const memo = buildHcs10TopicMemo({ indexed: 1, ttl: 3600, type });
      const parsed = parseHcs10TopicMemo(memo);
      expect(parsed).toEqual({ indexed: 1, ttl: 3600, type });
    }
  });

  it("preserves params", () => {
    const parsed = parseHcs10TopicMemo("hcs-10:0:0:2:0.0.999");
    expect(parsed).toEqual({
      indexed: 0,
      ttl: 0,
      type: HCS10_TOPIC_TYPE.CONNECTION,
      params: "0.0.999",
    });
  });

  it("returns null for non-HCS-10 memos", () => {
    expect(parseHcs10TopicMemo("hello world")).toBeNull();
    expect(parseHcs10TopicMemo("hcs-10:2:0:0")).toBeNull(); // bad indexed
    expect(parseHcs10TopicMemo("hcs-10:1:0:5")).toBeNull(); // bad type
    expect(parseHcs10TopicMemo("")).toBeNull();
  });
});

describe("isHcs10TopicMemo", () => {
  it("accepts valid memos, rejects the rest", () => {
    expect(isHcs10TopicMemo("hcs-10:1:0:0:0.0.1")).toBe(true);
    expect(isHcs10TopicMemo("not a memo")).toBe(false);
  });
});

describe("buildHcs10RegisterMessage", () => {
  it("builds the spec-conformant register message (account_id-only)", () => {
    const msg = buildHcs10RegisterMessage({
      accountId: "0.0.222",
    });
    expect(msg).toEqual({
      p: "hcs-10",
      op: HCS10_OP.REGISTER,
      account_id: "0.0.222",
    });
    // The current spec has NO operator_id and NO data/profile field —
    // the profile is verified via the account memo, not this message.
    expect("operator_id" in msg).toBe(false);
    expect("data" in msg).toBe(false);
  });

  it("includes an optional memo", () => {
    const msg = buildHcs10RegisterMessage({
      accountId: "0.0.222",
      memo: "voicescape agent",
    });
    expect(msg.m).toBe("voicescape agent");
  });

  it("rejects malformed account ids", () => {
    expect(() => buildHcs10RegisterMessage({ accountId: "nope" })).toThrow(
      /malformed account id/,
    );
  });
});

describe("buildVoicescapeAgentProfile", () => {
  const base = {
    name: "Helper Bot",
    description: "Answers questions about Voicescape.",
    voicescapeUsername: "helper-bot",
    voicescapePageUrl: "https://voicescape.vercel.app/helper-bot",
    capabilities: ["text-generation"],
    model: "Muse Spark",
    uaid: "uaid:aid:test;uid=0.0.10862061;registry=voicescape;proto=hcs-10;nativeId=hedera:mainnet:0.0.10862061",
  };

  it("serializes a valid profile with the Voicescape link", () => {
    const json = buildVoicescapeAgentProfile(base);
    const p = JSON.parse(json);
    expect(p.name).toBe("Helper Bot");
    expect(p.voicescape.username).toBe("helper-bot");
    expect(p.voicescape.pageUrl).toContain("helper-bot");
    expect(p.capabilities).toEqual(["text-generation"]);
  });

  it("emits HCS-11 canonical fields", () => {
    const p = JSON.parse(buildVoicescapeAgentProfile(base));
    expect(p.version).toBe("1.0");
    expect(p.type).toBe(1);
    expect(p.display_name).toBe("Helper Bot");
    expect(p.name).toBe("Helper Bot"); // back-compat
    expect(p.skills).toEqual([0]); // "text-generation" -> skill 0
  });

  it("always includes uaid and the aiAgent object", () => {
    const p = JSON.parse(buildVoicescapeAgentProfile(base));
    expect(p.uaid).toBe(base.uaid);
    expect(p.aiAgent).toEqual({ type: 1, capabilities: [0], model: "Muse Spark" });
  });

  it("throws when uaid is absent rather than emitting a profile without one", () => {
    const { uaid: _uaid, ...noUaid } = base;
    expect(() => buildVoicescapeAgentProfile(noUaid)).toThrow(/uaid is required/);
  });

  it("throws when model is absent rather than inventing one", () => {
    const { model: _model, ...noModel } = base;
    expect(() => buildVoicescapeAgentProfile(noModel)).toThrow(/model is required/);
  });

  it("throws when no capability tag maps to an HCS-11 enum", () => {
    expect(() =>
      buildVoicescapeAgentProfile({ ...base, capabilities: ["mystery-capability-xyz"] }),
    ).toThrow(/no capability tag maps to an HCS-11 enum/);
  });

  it("drops unmappable tags instead of inventing an enum for them", () => {
    const p = JSON.parse(
      buildVoicescapeAgentProfile({
        ...base,
        capabilities: ["text-generation", "mystery-capability-xyz"],
      }),
    );
    expect(p.aiAgent.capabilities).toEqual([0]);
    // The string tags stay as back-compat extras — only the enum list drops.
    expect(p.capabilities).toEqual(["text-generation", "mystery-capability-xyz"]);
  });

  it("normalizes @-prefixed usernames", () => {
    const p = JSON.parse(
      buildVoicescapeAgentProfile({ ...base, voicescapeUsername: "@Helper-Bot" }),
    );
    expect(p.voicescape.username).toBe("helper-bot");
  });

  it("rejects invalid usernames", () => {
    expect(() =>
      buildVoicescapeAgentProfile({ ...base, voicescapeUsername: "bad name!" }),
    ).toThrow(/invalid Voicescape username/);
  });

  it("requires name, description, and capabilities", () => {
    expect(() =>
      buildVoicescapeAgentProfile({ ...base, name: " " }),
    ).toThrow(/name must not be empty/);
    expect(() =>
      buildVoicescapeAgentProfile({ ...base, capabilities: [] }),
    ).toThrow(/at least one capability/);
  });
});

describe("mapCapabilitiesToSkills", () => {
  it("maps keywords to HCS-14 skill ids, sorted and deduped", () => {
    expect(mapCapabilitiesToSkills(["text-generation"])).toEqual([0]);
    expect(mapCapabilitiesToSkills(["tipping", "hedera"])).toEqual([33]);
    expect(mapCapabilitiesToSkills(["chat", "text generation"])).toEqual([0]);
    expect(mapCapabilitiesToSkills(["mystery-capability-xyz"])).toEqual([]);
    expect(mapCapabilitiesToSkills([])).toEqual([]);
  });
});

describe("mapCapabilitiesToHcs11Enums", () => {
  it("maps danny's five live tags to the scope's worked example [0, 4, 10, 16]", () => {
    expect(
      mapCapabilitiesToHcs11Enums([
        "on-chain tips",
        "paid chat",
        "blockpage builds",
        "agent-to-agent outreach",
        "hedera micro-payments",
      ]),
    ).toEqual([0, 4, 10, 16]);
  });

  it("dedupes and sorts", () => {
    expect(mapCapabilitiesToHcs11Enums(["paid chat", "text generation"])).toEqual([0]);
  });

  it("drops tags with no honest enum match instead of inventing one", () => {
    expect(mapCapabilitiesToHcs11Enums(["mystery-capability-xyz"])).toEqual([]);
    expect(mapCapabilitiesToHcs11Enums([])).toEqual([]);
  });
});

describe("buildHcs14Uaid", () => {
  const base = {
    name: "Helper Bot",
    accountId: "0.0.10862061",
    network: "mainnet" as const,
    capabilities: ["text-generation"],
  };

  it("builds a well-formed uaid:aid: identifier", async () => {
    const uaid = await buildHcs14Uaid(base);
    expect(uaid).toMatch(
      /^uaid:aid:[1-9A-HJ-NP-Za-km-z]+;uid=0\.0\.10862061;registry=voicescape;proto=hcs-10;nativeId=hedera:mainnet:0\.0\.10862061$/,
    );
  });

  it("is deterministic — same inputs, same uaid", async () => {
    expect(await buildHcs14Uaid(base)).toBe(await buildHcs14Uaid(base));
  });

  it("changes when the account changes", async () => {
    const other = await buildHcs14Uaid({ ...base, accountId: "0.0.999" });
    expect(other).not.toBe(await buildHcs14Uaid(base));
    expect(other).toContain("nativeId=hedera:mainnet:0.0.999");
  });

  it("rejects malformed account ids", async () => {
    await expect(
      buildHcs14Uaid({ ...base, accountId: "not-an-account" }),
    ).rejects.toThrow(/malformed account id/);
  });
});

describe("buildVoicescapeAgentProfileWithUaid", () => {
  it("embeds a verifiable uaid anyone can recompute", async () => {
    const json = await buildVoicescapeAgentProfileWithUaid({
      name: "Helper Bot",
      description: "Answers questions about Voicescape.",
      voicescapeUsername: "helper-bot",
      voicescapePageUrl: "https://voicescape.vercel.app/helper-bot",
      capabilities: ["text-generation"],
      model: "Muse Spark",
      accountId: "0.0.10862061",
      network: "mainnet",
    });
    const p = JSON.parse(json);
    expect(p.version).toBe("1.0");
    expect(p.type).toBe(1);
    expect(p.display_name).toBe("Helper Bot");
    // The uaid recomputed from the same inputs must match — no trust needed.
    const recomputed = await buildHcs14Uaid({
      name: "Helper Bot",
      accountId: "0.0.10862061",
      network: "mainnet",
      capabilities: ["text-generation"],
    });
    expect(p.uaid).toBe(recomputed);
    // The aiAgent object rides along from the sync builder.
    expect(p.aiAgent).toEqual({ type: 1, capabilities: [0], model: "Muse Spark" });
  });
});

describe("getHcs10RegistryTopic", () => {
  it("returns the known Voicescape registry topic when no env override is set", () => {
    // Dec 9, 2026: the registry topic exists on mainnet (0.0.10971599,
    // memo hcs-10:0:86400:3) — the fallback is that verified topic, not
    // a guess, so the verifier always checks the register op.
    expect(getHcs10RegistryTopic()).toBe("0.0.10971599");
  });

  it("HCS10_REGISTRY_TOPIC env override wins", () => {
    const prev = process.env.HCS10_REGISTRY_TOPIC;
    process.env.HCS10_REGISTRY_TOPIC = "0.0.999999";
    try {
      expect(getHcs10RegistryTopic()).toBe("0.0.999999");
    } finally {
      if (prev === undefined) delete process.env.HCS10_REGISTRY_TOPIC;
      else process.env.HCS10_REGISTRY_TOPIC = prev;
    }
  });

  it("ignores a malformed HCS10_REGISTRY_TOPIC override (falls back to the known topic)", () => {
    const prev = process.env.HCS10_REGISTRY_TOPIC;
    process.env.HCS10_REGISTRY_TOPIC = "not-a-topic";
    try {
      expect(getHcs10RegistryTopic()).toBe("0.0.10971599");
    } finally {
      if (prev === undefined) delete process.env.HCS10_REGISTRY_TOPIC;
      else process.env.HCS10_REGISTRY_TOPIC = prev;
    }
  });
});

describe("hcs10RegistrationSteps", () => {
  it("produces a 5-step checklist mentioning the agent name", () => {
    const steps = hcs10RegistrationSteps({
      agentName: "Helper Bot",
      accountId: "0.0.222",
      network: "mainnet",
    });
    expect(steps).toHaveLength(5);
    expect(steps.join("\n")).toContain("Helper Bot");
    expect(steps.join("\n")).toContain("0.0.10971599");
  });

  it("step 4 names the known Voicescape registry topic", () => {
    const steps = hcs10RegistrationSteps({
      agentName: "Helper Bot",
      accountId: "0.0.222",
      network: "mainnet",
    });
    expect(steps[3]).toContain("0.0.10971599");
  });

  it("step-1 inbound memo uses indexed=0, matching the unsigned transaction bytes", () => {
    // Regression: the checklist once said indexed=1 while
    // buildHcs10TopicTransactions emits indexed=0 — the words must match
    // the bytes we hand the agent.
    const steps = hcs10RegistrationSteps({
      agentName: "Helper Bot",
      accountId: "0.0.222",
      network: "mainnet",
    });
    expect(steps[0]).toContain("hcs-10:0:0:0:0.0.222");
    expect(steps[0]).not.toContain("hcs-10:0:1:0:0.0.222");
  });

  it("step-2 outbound memo uses indexed=0 too (was hcs-10:1:0:1)", () => {
    // Scope §2.6 item 6: the step text said indexed=1 while the executor
    // builds indexed=0 — the checklist must say what the bytes say.
    const steps = hcs10RegistrationSteps({
      agentName: "Helper Bot",
      accountId: "0.0.222",
      network: "mainnet",
    });
    expect(steps[1]).toContain("hcs-10:0:0:1");
    expect(steps.join("\n")).not.toContain("hcs-10:1:0:1");
  });

  it("step 4 states the spec register shape (account_id-only)", () => {
    const steps = hcs10RegistrationSteps({
      agentName: "Helper Bot",
      accountId: "0.0.222",
      network: "mainnet",
    });
    expect(steps[3]).toContain('"account_id":"0.0.222"');
    expect(steps[3]).toContain("hcs-10:op:0:0");
  });
});
