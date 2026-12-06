import { describe, expect, it } from "vitest";
import { countUnread, toEvmAddress, tsMsOf } from "./useUnreadNotifications";

describe("useUnreadNotifications helpers (C3)", () => {
  it("counts only notifications newer than last seen", () => {
    const notifs = [
      { type: "tip", txId: "a", timestamp: "1796000000.000000000" },
      { type: "reply", id: "b", tsMs: 1796000001000 },
      { type: "follow", id: "c", tsMs: 1795000000000 },
    ];
    expect(tsMsOf(notifs[0])).toBe(1796000000000);
    expect(countUnread(notifs, 1795500000000)).toBe(2);
    expect(countUnread(notifs, 1796000001000)).toBe(0);
    expect(countUnread([], 0)).toBe(0);
  });

  it("normalizes Hedera account ids to EVM form, passes 0x through", () => {
    expect(toEvmAddress("0.0.10424063")).toBe("0x00000000000000000000000000000000009f0eff");
    expect(toEvmAddress("0xABCDEF0000000000000000000000000000000000")).toBe(
      "0xabcdef0000000000000000000000000000000000",
    );
    expect(toEvmAddress(null)).toBeNull();
    expect(toEvmAddress("not-an-address")).toBeNull();
  });
});
