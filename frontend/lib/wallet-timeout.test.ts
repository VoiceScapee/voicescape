import { describe, expect, it } from "vitest";
import { WalletTimeoutError } from "./wallet-timeout";
import { WalletTimeoutError as TxWalletTimeoutError } from "./tx";

describe("WalletTimeoutError", () => {
  it("carries the tx id and never claims failure", () => {
    const e = new WalletTimeoutError("0.0.123@1700000000.000000000");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("WalletTimeoutError");
    expect(e.txId).toBe("0.0.123@1700000000.000000000");
    expect(e.message).toContain("may still have gone through");
    expect(e.message.toLowerCase()).not.toContain("failed");
  });

  it("lib/tx re-exports the same class (instanceof works across paths)", () => {
    expect(TxWalletTimeoutError).toBe(WalletTimeoutError);
    expect(new WalletTimeoutError("0.0.1@1.1")).toBeInstanceOf(TxWalletTimeoutError);
  });
});
