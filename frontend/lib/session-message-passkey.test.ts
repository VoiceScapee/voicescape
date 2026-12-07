/**
 * Passkey session lifecycle tests — createSession accepts the
 * "passkey" auth method and the stored record round-trips through
 * serialize/restore. No network.
 */
import { describe, expect, it } from "vitest";
import { createSession, restoreSession, serializeSession } from "./session-message";

const NOW = Date.now();
const EXPIRY = NOW + 90 * 24 * 3600 * 1000; // 90 days, the passkey lifetime

describe("createSession with authMethod passkey", () => {
  it("stores authMethod passkey with the username", () => {
    const s = createSession({
      token: "tok-passkey",
      address: "0x0000000000000000000000000000000000000001",
      chainId: 296,
      adapterId: "passkey",
      expiresAtMs: EXPIRY,
      username: "testhandle",
      authMethod: "passkey",
    });
    expect(s.authMethod).toBe("passkey");
    expect(s.username).toBe("testhandle");
    expect(s.adapterId).toBe("passkey");
  });

  it("keeps code sessions as code and wallet sessions without authMethod", () => {
    const code = createSession({
      token: "tok-code",
      address: "0x0000000000000000000000000000000000000001",
      chainId: 296,
      adapterId: "code",
      expiresAtMs: EXPIRY,
      username: "testhandle",
      authMethod: "code",
    });
    expect(code.authMethod).toBe("code");
    const wallet = createSession({
      token: "tok-wallet",
      address: "0x0000000000000000000000000000000000000001",
      chainId: 296,
      adapterId: "hashpack",
      expiresAtMs: EXPIRY,
    });
    expect(wallet.authMethod).toBeUndefined();
  });

  it("round-trips a passkey session through serialize/restore", () => {
    const s = createSession({
      token: "tok-passkey",
      address: "0x0000000000000000000000000000000000000001",
      chainId: 296,
      adapterId: "passkey",
      expiresAtMs: EXPIRY,
      username: "testhandle",
      authMethod: "passkey",
    });
    const { session } = restoreSession(serializeSession(s), NOW);
    expect(session?.authMethod).toBe("passkey");
    expect(session?.username).toBe("testhandle");
    expect(session?.token).toBe("tok-passkey");
  });
});
