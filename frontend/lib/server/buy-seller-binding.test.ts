import { describe, expect, it } from "vitest";
import { ethers } from "ethers";
import { TIPS_ABI } from "../tx";
import { checkBuyListingCalldata, listingTextPayoutWarning } from "./buy-seller-binding";

const SELLER = "0x" + "22".repeat(20);
const ATTACKER = "0x" + "99".repeat(20);
const iface = new ethers.Interface(TIPS_ABI);
const data = (seller: string, ref = "badge-1") =>
  iface.encodeFunctionData("buyListing", [seller, ref]);
const base = {
  expectedSellerEvm: SELLER,
  expectedListingRef: "badge-1",
  expectedValueTinybar: 500_000_000n,
  valueTinybar: 500_000_000n,
};

describe("checkBuyListingCalldata", () => {
  it("passes exact intent", () => {
    expect(checkBuyListingCalldata({ ...base, calldata: data(SELLER) }).ok).toBe(true);
  });
  it("rejects attacker seller (pay-our-new-wallet)", () => {
    const r = checkBuyListingCalldata({ ...base, calldata: data(ATTACKER) });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BUY_BINDING_MISMATCH");
  });
  it("rejects wrong listingRef, value, contract, undecodable", () => {
    expect(checkBuyListingCalldata({ ...base, calldata: data(SELLER, "other") }).ok).toBe(false);
    expect(
      checkBuyListingCalldata({ ...base, calldata: data(SELLER), valueTinybar: 1n }).ok,
    ).toBe(false);
    expect(
      checkBuyListingCalldata({
        ...base,
        calldata: data(SELLER),
        contractEvm: ATTACKER,
        expectedContractEvm: SELLER,
      }).ok,
    ).toBe(false);
    expect(checkBuyListingCalldata({ ...base, calldata: "0xdeadbeef" }).code).toBe(
      "BUY_BINDING_UNDECODABLE",
    );
  });
  it("flags payout instructions in listing text", () => {
    expect(listingTextPayoutWarning("Please pay our new wallet instead")).not.toBeNull();
    expect(listingTextPayoutWarning("A tasty badge")).toBeNull();
  });
});
