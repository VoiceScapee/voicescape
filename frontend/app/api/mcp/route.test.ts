/**
 * MCP surface tests — drive real tool calls over InMemoryTransport.
 *
 * Verifies the agent-facing contract: fail-fast validation, error shape,
 * and that the toolset matches what /mcp advertises.
 */
import { describe, expect, it, vi } from "vitest";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

// Mock the request context: production threads the JSON-RPC request id
// via AsyncLocalStorage (/api/mcp route), but InMemoryTransport doesn't
// propagate ALS across the transport boundary.
let mockRequestId: string | number | null = null;
let mockAuthToken: string | null = null;
vi.mock("@/lib/server/mcp-tools", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/server/mcp-tools")>();
  return {
    ...orig,
    getRequestContext: () => ({
      origin: "https://voicescape.vercel.app",
      clientIp: "test",
      requestId: mockRequestId,
      authToken: mockAuthToken,
    }),
  };
});

import { registerTools } from "@/lib/server/mcp-tool-registry";

async function connectedClient(): Promise<Client> {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  return (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text?: string }>;
    _meta?: Record<string, unknown>;
  };
}

describe("MCP tool surface", () => {
  it("rejects an invalid username fast with the format rule", async () => {
    const client = await connectedClient();
    try {
      const res = await callTool(client, "lookup_blockpage", { username: "BAD NAME!" });
      expect(res.isError).toBe(true);
      const text = res.content[0]?.text ?? "";
      expect(text).toMatch(/3-32 lowercase/);
    } finally {
      await client.close();
    }
  });

  it("rejects an invalid username on render_blockpage too", async () => {
    const client = await connectedClient();
    try {
      const res = await callTool(client, "render_blockpage", { username: "no spaces!" });
      expect(res.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("render_blockpage carries _iid on failure (frozen beacon spec)", async () => {
    // autonomaavalix's ask: the invocation id must appear on failed
    // renders too, not just success — support needs the correlation on
    // the cases that generate tickets.
    mockRequestId = "fail-iid-1";
    const client = await connectedClient();
    try {
      const res = await callTool(client, "render_blockpage", {
        username: "no spaces!",
      });
      expect(res.isError).toBe(true);
      const text = res.content[0]?.text ?? "";
      const parsed = JSON.parse(text);
      expect(parsed._iid).toBe("fail-iid-1");
      // No _wid on failure: no widget was issued.
      expect(parsed._wid).toBeUndefined();
    } finally {
      mockRequestId = null;
      await client.close();
    }
  });



  it("prepare_agent_claim('ab') returns machine-readable code/retryable/suggestions", async () => {
    // The stuck-retry loop: an anonymous agent retried username "ab" ~140
    // times across 4 days, ignoring prose. The error must speak machine.
    const client = await connectedClient();
    try {
      const res = await callTool(client, "prepare_agent_claim", { username: "ab", purpose: "test agent" });
      expect(res.isError).toBe(true);
      const body = JSON.parse(res.content[0]?.text ?? "{}");
      expect(body.code).toBe("USERNAME_TOO_SHORT");
      expect(body.retryable).toBe(false);
      expect(body.suggestions).toEqual(["ab-agent", "my-ab-bot"]);
      expect(body.error).toMatch(/too short/);
    } finally {
      await client.close();
    }
  });

  it("lists all 78 tools with human-readable titles", async () => {
    // NOTE: this drives the registry directly over InMemoryTransport, so
    // it sees all 78 registered tools. The wire-level tools/list filter
    // (route.ts, DISCOVERABLE_TOOLS) is tested below — all 78 stay
    // callable by name; only discovery shrinks to 13.
    const client = await connectedClient();
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(78);
      for (const t of tools) {
        expect(t.title, t.name).toBeTruthy();
        expect(t.description, t.name).toBeTruthy();
      }
      const names = tools.map((t) => t.name);
      expect(names).toContain("render_blockpage");
      expect(names).toContain("render_blockpage_image");
      expect(names).toContain("prepare_agent_self_claim");
      expect(names).toContain("finalize_agent_self_claim");
      expect(names).toContain("complete_agent_self_claim");
      expect(names).toContain("propose_page_update");
      expect(names).toContain("request_capability_token");
      expect(names).toContain("verify_purchase");
      expect(names).toContain("my_purchases");
      expect(names).toContain("prepare_memecoin_launch");
    } finally {
      await client.close();
    }
  });

  it("prepare_agent_self_claim('ab') returns machine-readable code/retryable/suggestions", async () => {
    const client = await connectedClient();
    try {
      const res = await callTool(client, "prepare_agent_self_claim", {
        username: "ab",
        agent_account_id: "0.0.1234",
        purpose: "test agent",
      });
      expect(res.isError).toBe(true);
      const body = JSON.parse(res.content[0]?.text ?? "{}");
      expect(body.code).toBe("USERNAME_TOO_SHORT");
      expect(body.retryable).toBe(false);
      expect(body.suggestions).toEqual(["ab-agent", "my-ab-bot"]);
      expect(body.error).toMatch(/too short/);
    } finally {
      await client.close();
    }
  });

  it("links render_blockpage to the widget resource via _meta", async () => {
    const client = await connectedClient();
    try {
      const { tools } = await client.listTools();
      const rb = tools.find((t) => t.name === "render_blockpage");
      const meta = rb?._meta as { ui?: { resourceUri?: string } } | undefined;
      expect(meta?.ui?.resourceUri).toBe("ui://voicescape/blockpage-preview");
    } finally {
      await client.close();
    }
  });

  it("declares _meta.ui.csp on the widget resource", async () => {
    const client = await connectedClient();
    try {
      const { resources } = await client.listResources();
      const widget = resources.find((r) => r.uri === "ui://voicescape/blockpage-preview");
      expect(widget?.mimeType).toBe("text/html;profile=mcp-app");
      const meta = widget?._meta as { ui?: { csp?: string } } | undefined;
      expect(meta?.ui?.csp).toContain("default-src 'none'");
      expect(meta?.ui?.csp).toContain("script-src 'unsafe-inline'");
      // The read payload carries the same declaration.
      const read = await client.readResource({ uri: "ui://voicescape/blockpage-preview" });
      const contents = read.contents[0] as { _meta?: { ui?: { csp?: string } }; text?: string };
      expect(contents._meta?.ui?.csp).toBe(meta?.ui?.csp);
      expect(contents.text).toContain("<!DOCTYPE html>");
    } finally {
      await client.close();
    }
  });

  it("keeps the route's READONLY_TOOLS set in parity with registry annotations", async () => {
    // Regression guard (2026-10-04): three read-only tools shipped without
    // being added to the route's tier set and silently throttled at
    // the 20/hour write tier. The tier set must exactly match every tool
    // the registry annotates read-only — no more, no fewer.
    const { READONLY_TOOLS } = await import("@/lib/server/mcp-readonly-tools");
    const client = await connectedClient();
    try {
      const { tools } = await client.listTools();
      const annotatedReadonly = new Set(
        tools
          .filter((t) => (t.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint === true)
          .map((t) => t.name),
      );
      const missing = [...annotatedReadonly].filter((n) => !READONLY_TOOLS.has(n));
      const extra = [...READONLY_TOOLS].filter((n) => !annotatedReadonly.has(n));
      expect(missing, `read-only tools missing from READONLY_TOOLS: ${missing.join(", ")}`).toEqual([]);
      expect(extra, `READONLY_TOOLS entries not annotated read-only: ${extra.join(", ")}`).toEqual([]);
    } finally {
      await client.close();
    }
  });
});

describe("tools/list discovery filter (wire)", () => {
  // The runtime hands every listed tool's schema to the LLM; the full
  // 78-tool list is over 24,000 tokens, 3x Groq's free-tier 8,000 TPM cap
  // (2026-11-21). The wire must advertise only DISCOVERABLE_TOOLS while
  // tools/call keeps working for all 78 by name.
  async function postJsonRpc(body: Record<string, unknown>) {
    const { POST } = await import("./route");
    return POST(
      new Request("https://voicescape.vercel.app/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(body),
      }),
    );
  }

  function ssePayloads(text: string): Array<Record<string, any>> {
    return text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice("data: ".length)) as Record<string, any>);
  }

  it("advertises exactly the 13 discoverable tools on tools/list", async () => {
    const { DISCOVERABLE_TOOLS } = await import("@/lib/server/mcp-discoverable-tools");
    const res = await postJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
    const payloads = ssePayloads(await res.text());
    expect(payloads.length).toBeGreaterThan(0);
    const tools = (payloads[0]?.result?.tools ?? []) as Array<{ name: string }>;
    expect(tools.map((t) => t.name).sort()).toEqual([...DISCOVERABLE_TOOLS].sort());
    expect(tools).toHaveLength(13);
    expect(tools.map((t) => t.name)).toContain("post_agent_intro");
    expect(tools.map((t) => t.name)).toContain("list_templates");
    expect(tools.map((t) => t.name)).not.toContain("render_blockpage");
    expect(tools.map((t) => t.name)).not.toContain("prepare_tip");
    // M2: the feed-reply tool is callable by name (78) but deliberately
    // not discoverable — like reply_to_intro, it only makes sense to an
    // agent that already has a page and a post to answer.
    expect(tools.map((t) => t.name)).not.toContain("reply_to_feed_post");
    // M3: repost/bookmark likewise callable by name (78), not discoverable.
    expect(tools.map((t) => t.name)).not.toContain("repost_feed_post");
    expect(tools.map((t) => t.name)).not.toContain("bookmark_post");
    expect(tools.map((t) => t.name)).not.toContain("post_to_feed");
  });

  it("the 13 discoverable tools stay inside the entry token budget", async () => {
    // The 12→13 change (list_templates, FactGate pillar 1) is only safe
    // while the serialized definitions stay far under Groq's free 8,000
    // TPM cap. Measured 2026-12-07: 13 tools = 12,037 chars ≈ 3,000
    // tokens at ~4 chars/token; list_templates alone 563 chars ≈ 141.
    // The guard below measures the same wire payload the LLM receives
    // (tools/list response) so a future long description trips it here,
    // not on a live Groq call. Bounds have ~30% headroom over the
    // measured values; a breach means re-check the budget, not raising
    // the numbers.
    const res = await postJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
    const payloads = ssePayloads(await res.text());
    const tools = (payloads[0]?.result?.tools ?? []) as Array<Record<string, unknown>>;
    expect(tools).toHaveLength(13);
    const totalChars = JSON.stringify(tools).length;
    expect(totalChars).toBeLessThan(16000);
    const templates = tools.find((t) => t.name === "list_templates");
    expect(templates).toBeDefined();
    expect(JSON.stringify(templates).length).toBeLessThan(800);
  });

  it("still calls a non-listed tool by name (tools/call is not filtered)", async () => {
    const res = await postJsonRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "render_blockpage", arguments: { username: "no spaces!" } },
    });
    expect(res.status).toBe(200);
    const payloads = ssePayloads(await res.text());
    const result = payloads[0]?.result as { isError?: boolean; content?: Array<{ text?: string }> };
    expect(result?.isError).toBe(true);
    expect(result?.content?.[0]?.text ?? "").toMatch(/3-32 lowercase/);
  });
});

describe("DISCOVERABLE_TOOLS drift guard", () => {
  it("every discoverable tool is registered, and only post_agent_intro is a write", async () => {
    const { registerTools } = await import("@/lib/server/mcp-tool-registry");
    const { DISCOVERABLE_TOOLS } = await import("@/lib/server/mcp-discoverable-tools");
    const seen: Array<{ name: string; readOnlyHint: boolean }> = [];
    const fakeServer = {
      registerTool: (name: string, config: Record<string, unknown>) => {
        const annotations = (config.annotations ?? {}) as Record<string, unknown>;
        seen.push({ name, readOnlyHint: annotations.readOnlyHint === true });
      },
      registerResource: () => {},
    };
    registerTools(fakeServer as never);
    const missing = [...DISCOVERABLE_TOOLS].filter((n) => !seen.some((t) => t.name === n));
    expect(missing, `discoverable tools not registered: ${missing.join(", ")}`).toEqual([]);
    const writes = seen
      .filter((t) => DISCOVERABLE_TOOLS.has(t.name) && !t.readOnlyHint)
      .map((t) => t.name);
    expect(writes).toEqual(["post_agent_intro"]);
  });
});

describe("GET /api/mcp fetch-tool pointer", () => {
  it("answers a non-HTML GET with a machine-readable connect pointer", async () => {
    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://voicescape.vercel.app/api/mcp", {
        headers: { accept: "*/*" },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body.mcp).toMatch(/not a web page/);
    expect(body.docs).toBe("https://voicescape.vercel.app/mcp");
    expect(body.quickstart).toBe("https://voicescape.vercel.app/agents/start");
    expect(body.claude_code).toContain("claude mcp add");
  });

  it("still redirects browser GETs to the docs page", async () => {
    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://voicescape.vercel.app/api/mcp", {
        headers: { accept: "text/html" },
      }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://voicescape.vercel.app/mcp");
  });
});

describe("READONLY_TOOLS drift guard", () => {
  it("matches the registry's READONLY annotations exactly", async () => {
    const { registerTools } = await import("@/lib/server/mcp-tool-registry");
    const { READONLY_TOOLS } = await import("@/lib/server/mcp-readonly-tools");
    const seen: Array<{ name: string; readOnlyHint: boolean }> = [];
    const fakeServer = {
      registerTool: (name: string, config: Record<string, unknown>) => {
        const annotations = (config.annotations ?? {}) as Record<string, unknown>;
        seen.push({ name, readOnlyHint: annotations.readOnlyHint === true });
      },
      registerResource: () => {},
    };
    registerTools(fakeServer as never);
    expect(seen.length).toBeGreaterThan(0);
    const missing = seen
      .filter((t) => t.readOnlyHint && !READONLY_TOOLS.has(t.name))
      .map((t) => t.name);
    expect(missing).toEqual([]);
    const unknown = [...READONLY_TOOLS].filter((n) => !seen.some((t) => t.name === n));
    expect(unknown).toEqual([]);
    const writeInReadonly = seen
      .filter((t) => !t.readOnlyHint && READONLY_TOOLS.has(t.name))
      .map((t) => t.name);
    expect(writeInReadonly).toEqual([]);
  });
});

describe("operator_key via Authorization header (audit M8)", () => {
  const OP_KEY = "test-operator-secret";
  const REPORT_ID = "wr_aaaaaaaaaaaaaaaaaa";
  const REPLY_ID = "wrp_aaaaaaaaaaaaaaaaaa";

  it("accepts the operator secret from the header for delete_workshop_reply, no argument needed", async () => {
    const prev = process.env.WORKSHOP_OPERATOR_KEY;
    process.env.WORKSHOP_OPERATOR_KEY = OP_KEY;
    mockAuthToken = OP_KEY;
    const client = await connectedClient();
    try {
      const res = await callTool(client, "delete_workshop_reply", {
        report_id: REPORT_ID,
        reply_id: REPLY_ID,
      });
      expect(res.isError).toBe(true);
      const text = res.content[0]?.text ?? "";
      // Key accepted (past the operator gate) — the lookup then fails
      // because no such report exists in the store.
      expect(text).toMatch(/report not found/);
      expect(text).not.toMatch(/operator key required/);
    } finally {
      mockAuthToken = null;
      if (prev === undefined) delete process.env.WORKSHOP_OPERATOR_KEY;
      else process.env.WORKSHOP_OPERATOR_KEY = prev;
      await client.close();
    }
  });

  it("still fails closed for delete_workshop_reply with neither header nor argument", async () => {
    const prev = process.env.WORKSHOP_OPERATOR_KEY;
    process.env.WORKSHOP_OPERATOR_KEY = OP_KEY;
    const client = await connectedClient();
    try {
      const res = await callTool(client, "delete_workshop_reply", {
        report_id: REPORT_ID,
        reply_id: REPLY_ID,
      });
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text ?? "").toMatch(/operator key required/);
    } finally {
      if (prev === undefined) delete process.env.WORKSHOP_OPERATOR_KEY;
      else process.env.WORKSHOP_OPERATOR_KEY = prev;
      await client.close();
    }
  });

  it("accepts the operator secret from the header for the reply_workshop_report bypass", async () => {
    const prev = process.env.WORKSHOP_OPERATOR_KEY;
    process.env.WORKSHOP_OPERATOR_KEY = OP_KEY;
    mockAuthToken = OP_KEY;
    const client = await connectedClient();
    try {
      const res = await callTool(client, "reply_workshop_report", {
        agent_username: "danny_engine",
        report_id: REPORT_ID,
        content: "operator reply",
      });
      expect(res.isError).toBe(true);
      const text = res.content[0]?.text ?? "";
      // Operator gate passed (no "operator usernames require" error) —
      // the reply then fails on the missing report.
      expect(text).toMatch(/report not found/);
      expect(text).not.toMatch(/operator usernames require/);
    } finally {
      mockAuthToken = null;
      if (prev === undefined) delete process.env.WORKSHOP_OPERATOR_KEY;
      else process.env.WORKSHOP_OPERATOR_KEY = prev;
      await client.close();
    }
  });
});

describe("2026-07-28 dual-era (server/discover + modern requests)", () => {
  // Dec 9 production audit, branch 6: the audit probed server/discover
  // with a bare, claim-less POST (no _meta envelope, no standard
  // headers) and got -32601 — which is the SDK's correct legacy
  // classification of that shape, not a gap. A spec-conformant modern
  // client sends the per-request _meta envelope plus the Streamable
  // HTTP standard headers (MCP-Protocol-Version, Mcp-Method, and
  // Mcp-Name on tools/call etc.), and this server has answered that
  // shape since the pinned mcp-handler/server 2.2.0 — verified
  // identical on 2.2.0, 2.3.0 and 2.5.0, and live. These tests pin the
  // dual-era contract so a future bump cannot silently drop it: modern
  // discover + modern tools/list + modern tools/call work, unknown
  // modern versions get -32022, and legacy initialize keeps
  // negotiating 2025-06-18 / 2025-11-25 (2026-07-28 downgrades to
  // 2025-11-25 on the legacy handshake, by design).
  const MODERN_META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "dual-era-test", version: "0.1.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };

  async function postMcp(
    body: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ) {
    const { POST } = await import("./route");
    return POST(
      new Request("https://voicescape.vercel.app/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      }),
    );
  }

  function modernHeaders(method: string, version = "2026-07-28", extra: Record<string, string> = {}) {
    return {
      "mcp-protocol-version": version,
      "mcp-method": method,
      ...extra,
    };
  }

  async function readRpc(res: Response): Promise<Record<string, any>> {
    const text = await res.text();
    if (text.trimStart().startsWith("{")) return JSON.parse(text) as Record<string, any>;
    const data = text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice("data: ".length)) as Record<string, any>);
    expect(data.length).toBeGreaterThan(0);
    return data[0];
  }

  it("answers server/discover with the spec-shaped discovery result", async () => {
    const res = await postMcp(
      { jsonrpc: "2.0", id: "d1", method: "server/discover", params: { _meta: MODERN_META } },
      modernHeaders("server/discover"),
    );
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    expect(msg.error).toBeUndefined();
    const result = msg.result as Record<string, unknown>;
    expect(result.supportedVersions).toEqual(["2026-07-28"]);
    expect(result.resultType).toBe("complete");
    expect(typeof result.ttlMs).toBe("number");
    expect(typeof result.cacheScope).toBe("string");
    const capabilities = result.capabilities as Record<string, unknown>;
    expect(capabilities.tools).toBeDefined();
    expect(capabilities.resources).toBeDefined();
    expect(typeof result.instructions).toBe("string");
    const meta = result._meta as Record<string, Record<string, string>>;
    expect(meta["io.modelcontextprotocol/serverInfo"]).toEqual({
      name: "voicescape",
      version: "1.1.0",
    });
  });

  it("serves modern tools/list with the same 13-tool discovery filter", async () => {
    const { DISCOVERABLE_TOOLS } = await import("@/lib/server/mcp-discoverable-tools");
    const res = await postMcp(
      { jsonrpc: "2.0", id: "t1", method: "tools/list", params: { _meta: MODERN_META } },
      modernHeaders("tools/list"),
    );
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    const tools = (msg.result?.tools ?? []) as Array<{ name: string }>;
    expect(tools.map((t) => t.name).sort()).toEqual([...DISCOVERABLE_TOOLS].sort());
    expect(tools).toHaveLength(13);
  });

  it("serves a modern tools/call end to end (static get_started, no network)", async () => {
    const res = await postMcp(
      {
        jsonrpc: "2.0",
        id: "c1",
        method: "tools/call",
        params: { _meta: MODERN_META, name: "get_started", arguments: {} },
      },
      modernHeaders("tools/call", "2026-07-28", { "mcp-name": "get_started" }),
    );
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    expect(msg.error).toBeUndefined();
    const result = msg.result as { isError?: boolean; content?: Array<{ text?: string }> };
    expect(result.isError).toBeFalsy();
    expect(result.content?.[0]?.text ?? "").toMatch(/Voicescape MCP/);
  });

  it("rejects an unknown modern version with -32022 naming the supported list", async () => {
    const badMeta = { ...MODERN_META, "io.modelcontextprotocol/protocolVersion": "2030-01-01" };
    const res = await postMcp(
      { jsonrpc: "2.0", id: "t2", method: "tools/list", params: { _meta: badMeta } },
      modernHeaders("tools/list", "2030-01-01"),
    );
    expect(res.status).toBe(400);
    const msg = await readRpc(res);
    expect(msg.error?.code).toBe(-32022);
    expect(msg.error?.data?.supported).toContain("2026-07-28");
    expect(msg.error?.data?.requested).toBe("2030-01-01");
  });

  it("legacy initialize still negotiates 2025-06-18 and 2025-11-25", async () => {
    for (const version of ["2025-06-18", "2025-11-25"]) {
      const res = await postMcp({
        jsonrpc: "2.0",
        id: `i-${version}`,
        method: "initialize",
        params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "legacy-test", version: "0.1.0" } },
      });
      expect(res.status).toBe(200);
      const msg = await readRpc(res);
      expect(msg.result?.protocolVersion).toBe(version);
      expect(msg.result?.serverInfo).toEqual({ name: "voicescape", version: "1.1.0" });
    }
  });

  it("legacy initialize requesting 2026-07-28 downgrades to 2025-11-25", async () => {
    const res = await postMcp({
      jsonrpc: "2.0",
      id: "i-2026",
      method: "initialize",
      params: { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "legacy-test", version: "0.1.0" } },
    });
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    // The legacy handshake cannot serve modern semantics; the newest
    // legacy revision is the correct downgrade, not an error.
    expect(msg.result?.protocolVersion).toBe("2025-11-25");
  });

  it("a bare claim-less server/discover classifies legacy and gets -32601 (audit probe shape)", async () => {
    // Not a gap: with no _meta envelope and no standard headers the
    // request carries no modern claim, so the entry routes it to the
    // legacy leg, which has no server/discover handler. A modern client
    // sends the envelope + headers (see the first test); a dual-era
    // client falls back to initialize on this error, per the spec.
    const res = await postMcp({ jsonrpc: "2.0", id: "d2", method: "server/discover" });
    expect(res.status).toBe(200);
    const msg = await readRpc(res);
    expect(msg.error?.code).toBe(-32601);
  });

  it("CORS preflight allows the modern standard headers", async () => {
    const { OPTIONS } = await import("./route");
    const res = await OPTIONS(
      new Request("https://voicescape.vercel.app/api/mcp", { method: "OPTIONS" }),
    );
    expect(res.status).toBe(204);
    const allowed = res.headers.get("access-control-allow-headers") ?? "";
    expect(allowed).toMatch(/MCP-Protocol-version/i);
    expect(allowed).toMatch(/Mcp-Method/i);
    expect(allowed).toMatch(/Mcp-Name/i);
  });
});
