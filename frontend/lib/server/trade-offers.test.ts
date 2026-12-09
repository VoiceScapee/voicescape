import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPageWantNext, getPageWantNextTimed } from "./trade-offers";
import { loadBlockpage } from "./blockpage-load";

vi.mock("./blockpage-load", () => ({ loadBlockpage: vi.fn() }));

const mockedLoad = vi.mocked(loadBlockpage);

function pageWith(blocks: unknown[]) {
  return {
    status: "resolved" as const,
    resolved: { owner: "0x0000000000000000000000000000000000000001", ipfsHash: "", ownerType: 0, operator: "", purpose: "" },
    page: { blocks },
    signedUpdate: null,
    registeredAt: null,
    registrationTxId: null,
  };
}

describe("getPageWantNext", () => {
  beforeEach(() => {
    mockedLoad.mockReset();
  });

  it("returns a current field verbatim", async () => {
    mockedLoad.mockResolvedValue(
      pageWith([
        {
          type: "want-next",
          want: "A logo review",
          offer: "5 HBAR or a Buddy build",
          validUntil: "2099-01-01",
          notWant: "No meme coins",
        },
      ]) as never,
    );
    const r = await getPageWantNext("helperbot");
    expect(r.status).toBe("current");
    if (r.status !== "current") throw new Error("expected current");
    expect(r.field.want).toBe("A logo review");
    expect(r.field.valid_until).toBe("2099-01-01");
  });

  it("missing page is unknown/not-registered, never an inference", async () => {
    mockedLoad.mockResolvedValue({ status: "not-registered" } as never);
    expect(await getPageWantNext("nobody")).toEqual({ status: "unknown", reason: "not-registered" });
  });

  it("a loaded page with no field is unknown/missing — distinct from not-registered", async () => {
    mockedLoad.mockResolvedValue(pageWith([]) as never);
    expect(await getPageWantNext("helperbot")).toEqual({ status: "unknown", reason: "missing" });
  });

  it("passes the longer load budget so a cold IPFS fetch can complete", async () => {
    mockedLoad.mockResolvedValue(pageWith([]) as never);
    await getPageWantNext("helperbot");
    expect(mockedLoad).toHaveBeenCalledWith("helperbot", {
      totalBudgetMs: 10_000,
      fresh: false,
    });
  });

  it("a load failure is unknown/load-failed", async () => {
    mockedLoad.mockRejectedValue(new Error("boom"));
    expect(await getPageWantNext("helperbot")).toEqual({
      status: "unknown",
      reason: "load-failed",
    });
  });

  it("a stale field is reported stale with the words attached", async () => {
    mockedLoad.mockResolvedValue(
      pageWith([
        {
          type: "want-next",
          want: "A logo review",
          offer: "5 HBAR",
          validUntil: "2020-01-01",
          notWant: "",
        },
      ]) as never,
    );
    const r = await getPageWantNext("helperbot");
    expect(r.status).toBe("stale");
    if (r.status !== "stale") throw new Error("expected stale");
    expect(r.expired_on).toBe("2020-01-01");
  });

  it("a slow load times out to unknown", async () => {
    mockedLoad.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(pageWith([]) as never), 500)),
    );
    const r = await getPageWantNextTimed("helperbot", 50);
    expect(r).toEqual({ status: "unknown", reason: "load-failed" });
  });
});

describe("getPageWantNextTimed — ?fresh=1 threading", () => {
  it("passes fresh through to the page load", async () => {
    mockedLoad.mockResolvedValue({
      status: "resolved",
      page: { blocks: [] },
    } as never);
    await getPageWantNextTimed("danny", 12_000, { fresh: true });
    expect(mockedLoad).toHaveBeenCalledWith(
      "danny",
      expect.objectContaining({ fresh: true }),
    );
  });

  it("passes fresh:false on a plain read", async () => {
    mockedLoad.mockResolvedValue({
      status: "resolved",
      page: { blocks: [] },
    } as never);
    await getPageWantNextTimed("danny");
    expect(mockedLoad).toHaveBeenCalledWith(
      "danny",
      expect.objectContaining({ fresh: false }),
    );
  });
});
