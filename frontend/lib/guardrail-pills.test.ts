/**
 * Guardrail pills Phase A derivation tests.
 *
 * Tier V only: a pill exists only when its data source supports it.
 * The payments pill needs BOTH mirror-verified AND at least one
 * settled payment — paymentsVerified defaults true, so alone it
 * would claim proof where no payment exists.
 */
import { describe, expect, it } from "vitest";
import { guardrailPillIds } from "./guardrail-pills";

describe("guardrailPillIds (Phase A, Tier V only)", () => {
  it("renders nothing with no data — absence is honest", () => {
    expect(guardrailPillIds({})).toEqual([]);
    expect(
      guardrailPillIds({
        ownerTypeVerified: false,
        paymentsVerified: false,
        paymentsTxCount: 0,
        openForWork: false,
        readOnlyDesk: false,
      }),
    ).toEqual([]);
    expect(
      guardrailPillIds({
        ownerTypeVerified: null,
        paymentsVerified: null,
        paymentsTxCount: null,
        openForWork: null,
      }),
    ).toEqual([]);
  });

  it("owner disclosure pill only when verified on-chain", () => {
    expect(guardrailPillIds({ ownerTypeVerified: true })).toEqual([
      "owner-disclosed",
    ]);
  });

  it("payments pill requires verified AND settled payments exist", () => {
    // Verified read, zero payments: no pill — nothing was proven.
    expect(
      guardrailPillIds({ paymentsVerified: true, paymentsTxCount: 0 }),
    ).toEqual([]);
    // Payments exist but mirror read failed: no pill.
    expect(
      guardrailPillIds({ paymentsVerified: false, paymentsTxCount: 5 }),
    ).toEqual([]);
    // Count unknown: no pill.
    expect(guardrailPillIds({ paymentsVerified: true })).toEqual([]);
    expect(
      guardrailPillIds({ paymentsVerified: true, paymentsTxCount: 3 }),
    ).toEqual(["payments-mirror-verified"]);
  });

  it("open-for-work only when the signed flag is open", () => {
    expect(guardrailPillIds({ openForWork: true })).toEqual(["open-for-work"]);
  });

  it("read-only desk pill for desk surfaces", () => {
    expect(guardrailPillIds({ readOnlyDesk: true })).toEqual(["read-only-desk"]);
  });

  it("orders pills desk, owner, payments, availability", () => {
    expect(
      guardrailPillIds({
        openForWork: true,
        paymentsVerified: true,
        paymentsTxCount: 1,
        ownerTypeVerified: true,
        readOnlyDesk: true,
      }),
    ).toEqual([
      "read-only-desk",
      "owner-disclosed",
      "payments-mirror-verified",
      "open-for-work",
    ]);
  });
});
