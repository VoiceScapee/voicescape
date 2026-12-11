/**
 * Unified name check (human onboarding, Dec 11 2026): off-chain holds
 * must stop the builder promising "available" for names that 409 at
 * publish. Deps are injected — no store, no network.
 */
import { describe, expect, it } from "vitest";
import { checkNameHold, type NameHoldDeps } from "./name-availability";

const none: NameHoldDeps = {
  hasFreeAccount: async () => false,
  hasFreePage: async () => false,
  hasIntro: async () => false,
  hasReservation: async () => false,
};

describe("checkNameHold", () => {
  it("returns null when nothing holds the name", async () => {
    expect(await checkNameHold("fresh-name", none)).toBeNull();
  });

  it("free account is the strongest hold", async () => {
    const deps = {
      ...none,
      hasFreeAccount: async () => true,
      hasFreePage: async () => true,
      hasIntro: async () => true,
    };
    expect(await checkNameHold("held-name", deps)).toBe("free-account");
  });

  it("free page, reservation, and intro holds each surface", async () => {
    expect(
      await checkNameHold("a-name", { ...none, hasFreePage: async () => true }),
    ).toBe("free-page");
    expect(
      await checkNameHold("a-name", { ...none, hasReservation: async () => true }),
    ).toBe("reserved");
    expect(
      await checkNameHold("a-name", { ...none, hasIntro: async () => true }),
    ).toBe("intro");
  });

  it("a failing check falls through instead of marking names taken", async () => {
    const deps = {
      ...none,
      hasFreeAccount: async () => {
        throw new Error("kv down");
      },
      hasIntro: async () => true,
    };
    expect(await checkNameHold("a-name", deps)).toBe("intro");
    const allDown: NameHoldDeps = {
      hasFreeAccount: async () => {
        throw new Error("kv down");
      },
      hasFreePage: async () => {
        throw new Error("kv down");
      },
      hasIntro: async () => {
        throw new Error("kv down");
      },
      hasReservation: async () => {
        throw new Error("kv down");
      },
    };
    expect(await checkNameHold("a-name", allDown)).toBeNull();
  });

  it("normalizes case and whitespace", async () => {
    const seen: string[] = [];
    const deps = {
      ...none,
      hasFreeAccount: async (u: string) => {
        seen.push(u);
        return false;
      },
    };
    await checkNameHold("  Mixed_Name ", deps);
    expect(seen).toEqual(["mixed_name"]);
  });
});
