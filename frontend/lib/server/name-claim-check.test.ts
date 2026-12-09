/**
 * name-claim-check — unit tests (dual-path, Dec 9 2026).
 *
 * The "who wins" rule: on-chain ownership beats everything; otherwise
 * the soft reservation decides the dapp path; the requester's own hold
 * or ownership passes. Registry + reservation are stubbed — no network.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { createMemoryKvStore, type KvStore } from "./store";
import {
  getReservation,
  reserveHandle,
  reserveHandleForAccount,
} from "./claim-reservations";
import { checkNameClaimable } from "./name-claim-check";
import { PrivateKey } from "@hiero-ledger/sdk";

let store: KvStore;
beforeEach(() => {
  store = createMemoryKvStore();
});

function freshKey(): string {
  return PrivateKey.generateECDSA().publicKey.toStringRaw().replace(/^0x/, "").toLowerCase();
}

const OWNER = "0x000000000000000000000000000000000000a11c";
const OTHER = "0x00000000000000000000000000000000000000b0";

/** Registry stub: only "taken" is registered, to OWNER. */
const pageOwner = async (username: string): Promise<string | null> =>
  username === "taken" ? OWNER : null;
const ownsPage = async (username: string, wallet: string) => {
  if (username !== "taken") return { ok: false, status: 404, error: "not registered" };
  return wallet.toLowerCase() === OWNER
    ? { ok: true }
    : { ok: false, status: 403, error: "does not own" };
};
const deps = () => ({ store, pageOwner, ownsPage, reservation: getReservation });

describe("checkNameClaimable", () => {
  it("free name, no holds: claimable", async () => {
    expect(await checkNameClaimable({ username: "fresh" }, deps())).toEqual({ claimable: true });
  });

  it("on-chain owner with their wallet: claimable", async () => {
    expect(
      await checkNameClaimable({ username: "taken", walletAddress: OWNER }, deps()),
    ).toEqual({ claimable: true });
  });

  it("on-chain name, different wallet: contested, on-chain wins", async () => {
    const r = await checkNameClaimable({ username: "taken", walletAddress: OTHER }, deps());
    expect(r).toMatchObject({ claimable: false, contested: true, status: 409 });
    expect((r as { reason: string }).reason).toMatch(/on-chain registration wins/);
  });

  it("on-chain name, no wallet proof: contested", async () => {
    const r = await checkNameClaimable({ username: "taken" }, deps());
    expect(r).toMatchObject({ claimable: false, contested: true, status: 409 });
  });

  it("own account hold passes; another account's hold blocks (not contested)", async () => {
    await reserveHandleForAccount("alice", store);
    expect(
      await checkNameClaimable({ username: "alice", accountUsername: "alice" }, deps()),
    ).toEqual({ claimable: true });
    const r = await checkNameClaimable({ username: "alice", accountUsername: "mallory" }, deps());
    expect(r).toMatchObject({ claimable: false, contested: false, status: 409 });
    expect((r as { reason: string }).reason).toMatch(/Voicescape account/);
  });

  it("key-held reservation blocks an account claim (not contested)", async () => {
    await reserveHandle(
      { username: "keyed", claimant_pubkey: freshKey(), nonce: "n1" },
      store,
    );
    const r = await checkNameClaimable({ username: "keyed", accountUsername: "alice" }, deps());
    expect(r).toMatchObject({ claimable: false, contested: false, status: 409 });
  });

  it("invalid username: 400", async () => {
    const r = await checkNameClaimable({ username: "BAD NAME!" }, deps());
    expect(r).toMatchObject({ claimable: false, status: 400 });
  });
});
