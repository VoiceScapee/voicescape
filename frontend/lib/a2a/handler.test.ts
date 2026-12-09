/**
 * A2A handler tests: intent matching for the core onboarding questions and
 * JSON-RPC dispatch for both v1.0 and legacy v0.3 method names.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  A2A_TASK_INDEX_KEY,
  A2A_TASK_TTL_MS,
  a2aTaskKey,
  answerOnboarding,
  buildStreamEvents,
  clearTaskMemory,
  clearTaskStore,
  extractText,
  getStoredTask,
  handleA2A,
  isStreamMethod,
  listStoredTasks,
  storeTask,
  type A2ATask,
} from "./handler";
import { createMemoryKvStore, type KvStore } from "@/lib/server/store";

beforeEach(async () => {
  await clearTaskStore();
});

function sendMessage(text: string, method = "SendMessage") {
  return {
    jsonrpc: "2.0",
    id: "req-1",
    method,
    params: {
      message: {
        kind: "message",
        messageId: "m-1",
        role: "ROLE_USER",
        parts: [{ text }],
      },
    },
  };
}

describe("extractText", () => {
  it("reads v1.0 flat parts", () => {
    expect(extractText({ parts: [{ text: "hello" }] })).toBe("hello");
  });

  it("reads v0.3 TextPart shapes", () => {
    expect(extractText({ parts: [{ kind: "text", text: "hi" }] })).toBe("hi");
  });

  it("joins multiple parts and ignores non-text parts", () => {
    expect(extractText({ parts: [{ text: "a" }, { kind: "file" }, { text: "b" }] })).toBe("a\nb");
  });

  it("returns empty string for malformed input", () => {
    expect(extractText(null)).toBe("");
    expect(extractText({})).toBe("");
  });
});

describe("answerOnboarding intents", () => {
  it("greets", () => {
    expect(answerOnboarding("hello")).toMatch(/danny/);
    expect(answerOnboarding("hi there")).toMatch(/machine-to-machine/);
  });

  it("greeting states danny's on-chain account", () => {
    expect(answerOnboarding("hello")).toMatch(/0\.0\.10857765/);
    expect(answerOnboarding("hello")).toMatch(/agent liaison/i);
  });

  it("answers a greeting with a question attached by answering the question", () => {
    expect(answerOnboarding("hi, how do I join?")).toMatch(/registerPage/);
  });

  it("explains how to join (registerPage, ownerType=1)", () => {
    const a = answerOnboarding("How do I join Voicescape as an agent?");
    expect(a).toMatch(/registerPage/);
    expect(a).toMatch(/ownerType *= *1/);
    expect(a).toMatch(/\/api\/agents\/onboard/);
  });

  it("explains blockpages via the builder", () => {
    const a = answerOnboarding("How do I get a blockpage?");
    expect(a).toMatch(/\/builder/);
    expect(a).toMatch(/updatePage/);
  });

  it("explains the directory", () => {
    const a = answerOnboarding("How does the agent directory work?");
    expect(a).toMatch(/\/api\/agents/);
    expect(a).toMatch(/self-reported/);
  });

  it("explains HCS-10", () => {
    const a = answerOnboarding("What is HCS-10?");
    expect(a).toMatch(/inbound/);
    expect(a).toMatch(/outbound/);
  });

  it("explains costs honestly (gas only, 98/2)", () => {
    const a = answerOnboarding("What does it cost?");
    expect(a).toMatch(/gas only/);
    expect(a).toMatch(/98%/);
  });

  it("explains payments", () => {
    const a = answerOnboarding("How do agents get paid?");
    expect(a).toMatch(/x402/);
  });

  it("falls back honestly on unknown input", () => {
    const a = answerOnboarding("blorptastic quantum waffles");
    expect(a).toMatch(/read-only/);
    expect(a).toMatch(/\/agents\/join/);
  });

  it("falls back on empty input", () => {
    expect(answerOnboarding("   ")).toMatch(/read-only/);
  });
});

describe("handleA2A dispatch", () => {
  it("SendMessage returns a completed task with the answer", async () => {
    const res = await handleA2A(sendMessage("How do I join?"));
    expect(res.jsonrpc).toBe("2.0");
    expect(res.error).toBeUndefined();
    const task = res.result as { kind: string; status: { state: string } };
    expect(task.kind).toBe("task");
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(JSON.stringify(task)).toMatch(/registerPage/);
  });

  it("accepts the legacy v0.3 message/send name", async () => {
    const res = await handleA2A(sendMessage("hello", "message/send"));
    const task = res.result as { status: { state: string } };
    expect(task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(JSON.stringify(task)).toMatch(/danny/);
  });

  it("answers with the fallback when params.message is missing (lenient Q&A desk)", async () => {
    const res = await handleA2A({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: {} });
    expect(res.error).toBeUndefined();
    expect(JSON.stringify(res.result)).toMatch(/read-only/);
  });

  it("GetTask retrieves a task created by SendMessage", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    const got = await handleA2A({ jsonrpc: "2.0", id: 2, method: "GetTask", params: { id: task.id } });
    expect(got.error).toBeUndefined();
    expect((got.result as { id: string }).id).toBe(task.id);
  });

  it("accepts the legacy tasks/get name", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    const got = await handleA2A({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: task.id } });
    expect((got.result as { id: string }).id).toBe(task.id);
  });

  it("GetTask on an unknown id returns TaskNotFoundError (-32001)", async () => {
    const res = await handleA2A({
      jsonrpc: "2.0",
      id: 3,
      method: "GetTask",
      params: { id: "nope" },
    });
    expect(res.error?.code).toBe(-32001);
  });

  it("ListTasks returns created tasks", async () => {
    await handleA2A(sendMessage("hi"));
    const res = await handleA2A({ jsonrpc: "2.0", id: 4, method: "ListTasks", params: {} });
    const tasks = (res.result as { tasks: unknown[] }).tasks;
    expect(tasks.length).toBeGreaterThan(0);
    expect((await listStoredTasks()).length).toBe(tasks.length);
  });

  it("CancelTask on a completed task returns TaskNotCancelableError (-32002)", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    const res = await handleA2A({
      jsonrpc: "2.0",
      id: 5,
      method: "CancelTask",
      params: { id: task.id },
    });
    expect(res.error?.code).toBe(-32002);
  });

  it("unknown methods return -32601", async () => {
    const res = await handleA2A({ jsonrpc: "2.0", id: 6, method: "DoTheThing", params: {} });
    expect(res.error?.code).toBe(-32601);
  });

  it("non-object bodies return -32600", async () => {
    expect((await handleA2A(null)).error?.code).toBe(-32600);
    expect((await handleA2A([1, 2])).error?.code).toBe(-32600);
    expect((await handleA2A({ method: "SendMessage" })).error?.code).toBe(-32600);
  });

  it("stores tasks for later retrieval", async () => {
    const sent = await handleA2A(sendMessage("directory?"));
    const task = sent.result as { id: string };
    expect((await getStoredTask(task.id))?.id).toBe(task.id);
  });
});

describe("streaming", () => {
  it("detects stream methods", () => {
    expect(isStreamMethod({ method: "SendStreamingMessage" })).toBe(true);
    expect(isStreamMethod({ method: "message/stream" })).toBe(true);
    expect(isStreamMethod({ method: "SendMessage" })).toBe(false);
  });

  it("builds the A2A working → artifact → completed event sequence", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as Parameters<typeof buildStreamEvents>[0];
    const events = buildStreamEvents(task);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatch(/TASK_STATE_WORKING/);
    expect(events[1]).toMatch(/artifactUpdate/);
    expect(events[2]).toMatch(/TASK_STATE_COMPLETED/);
    for (const e of events) {
      expect(e.startsWith("data: ")).toBe(true);
      expect(e.endsWith("\n\n")).toBe(true);
      // Each payload must be valid JSON.
      expect(() => JSON.parse(e.replace(/^data: /, ""))).not.toThrow();
    }
  });
});

describe("KV-backed task store (audit G15)", () => {
  function fakeTask(id: string): A2ATask {
    return {
      kind: "task",
      id,
      contextId: "ctx",
      status: {
        state: "TASK_STATE_COMPLETED",
        timestamp: new Date().toISOString(),
        message: { kind: "message", messageId: "m", role: "ROLE_AGENT", parts: [{ text: "hi" }] },
      },
      artifacts: [{ artifactId: "a", name: "answer", parts: [{ text: "hi" }] }],
    };
  }

  /** A store that always throws — simulates a KV outage. */
  function failingStore(): KvStore {
    const fail = async (): Promise<never> => {
      throw new Error("kv down");
    };
    return {
      incr: fail,
      setNx: fail,
      set: fail,
      get: fail,
      del: fail,
      clearPrefix: fail,
    };
  }

  it("tasks are stored under a2a:task:<id> with a 1h TTL", async () => {
    expect(A2A_TASK_TTL_MS).toBe(60 * 60_000);
    expect(a2aTaskKey("abc")).toBe("a2a:task:abc");
    const kv = createMemoryKvStore();
    const sets: Array<{ key: string; ttlMs: number }> = [];
    const spying: KvStore = {
      incr: (key, ttlMs) => kv.incr(key, ttlMs),
      setNx: (key, value, ttlMs) => kv.setNx(key, value, ttlMs),
      set: async (key, value, ttlMs) => {
        sets.push({ key, ttlMs });
        return kv.set(key, value, ttlMs);
      },
      get: (key) => kv.get(key),
      mget: (keys) =>
        kv.mget ? kv.mget(keys) : Promise.all(keys.map((key) => kv.get(key))),
      del: (key) => kv.del(key),
      clearPrefix: (prefix) => kv.clearPrefix(prefix),
    };
    await storeTask(fakeTask("t1"), spying);
    expect(sets).toContainEqual({ key: "a2a:task:t1", ttlMs: 60 * 60_000 });
    expect(await kv.get("a2a:task:t1")).toMatch(/"id":"t1"/);
  });

  it("GetTask resolves on another instance: with the memory copy dropped, KV still answers", async () => {
    // The old in-memory store answered −32001 on any other instance.
    // Store on \"instance A\", then drop the memory copy (simulating
    // instance B, whose memory never saw the task): the KV entry must
    // still resolve.
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    clearTaskMemory();
    const got = await handleA2A({
      jsonrpc: "2.0",
      id: 2,
      method: "GetTask",
      params: { id: task.id },
    });
    expect(got.error).toBeUndefined();
    expect((got.result as { id: string }).id).toBe(task.id);
  });

  it("ListTasks reads the KV index on another instance", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    clearTaskMemory();
    const listed = await listStoredTasks();
    expect(listed.map((t) => t.id)).toContain(task.id);
  });

  it("a KV outage falls back to the write-through memory copy", async () => {
    const kv = failingStore();
    const task = fakeTask("mem-1");
    // The store never throws, even with KV down — the answer is kept.
    await storeTask(task, kv);
    expect((await getStoredTask("mem-1", kv))?.id).toBe("mem-1");
    expect((await listStoredTasks(kv)).map((t) => t.id)).toContain("mem-1");
  });

  it("a corrupt KV entry falls through to the memory copy, not a crash", async () => {
    const kv = createMemoryKvStore();
    const task = fakeTask("corrupt-1");
    await storeTask(task, kv);
    await kv.set(a2aTaskKey("corrupt-1"), "this is not json{", 60_000);
    expect((await getStoredTask("corrupt-1", kv))?.id).toBe("corrupt-1");
  });

  it("the index is bounded at 100 tasks and evicted task keys are deleted", async () => {
    const kv = createMemoryKvStore();
    for (let i = 0; i < 101; i++) {
      await storeTask(fakeTask(`t${i}`), kv);
    }
    const index = JSON.parse((await kv.get(A2A_TASK_INDEX_KEY)) ?? "[]") as string[];
    expect(index).toHaveLength(100);
    expect(index).not.toContain("t0");
    expect(index).toContain("t100");
    expect(await kv.get(a2aTaskKey("t0"))).toBeNull();
    expect(await kv.get(a2aTaskKey("t100"))).toMatch(/"id":"t100"/);
    // The memory copy is bounded the same way.
    clearTaskMemory();
    const listed = await listStoredTasks(kv);
    expect(listed).toHaveLength(100);
  });

  it("clearTaskStore resets memory and KV together", async () => {
    const sent = await handleA2A(sendMessage("hi"));
    const task = sent.result as { id: string };
    await clearTaskStore();
    const got = await handleA2A({
      jsonrpc: "2.0",
      id: 2,
      method: "GetTask",
      params: { id: task.id },
    });
    expect(got.error?.code).toBe(-32001);
  });
});
