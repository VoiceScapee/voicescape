/**
 * RefundPromiseEditor source assertions (repo convention): own-wallet
 * signing only, pin-then-sign order, explicit-none honesty, publish
 * step stated, no key/custody language, builder wiring present.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "RefundPromiseEditor.tsx"), "utf8");
const builderSrc = readFileSync(join(here, "..", "app", "builder", "page.tsx"), "utf8");
// Dec 15: copy moved to i18n dictionaries (all 20 locales); assert there.
const dictSrc = readFileSync(join(here, "..", "lib", "i18n", "dictionaries.ts"), "utf8");

describe("RefundPromiseEditor", () => {
  it("signs with the seller's own wallet, pinning before signing", () => {
    expect(src).toContain("getHederaPairing()");
    expect(src).toContain("signWalletMessage({");
    expect(src.indexOf("pinRefundPromiseDocument(documentText)")).toBeLessThan(
      src.indexOf("signWalletMessage({"),
    );
    expect(src).toContain("buildRefundPromiseSignMessage(fields)");
    expect(src).not.toMatch(/privateKey|seed phrase|mnemonic/i);
  });
  it("binds signer to the payment-receiving account and says none plainly", () => {
    expect(dictSrc).toContain("must be signed by that account (payTo)");
    expect(src).toContain('t("refund.connectFirst")');
    expect(dictSrc).toContain("No refund promise declared");
    expect(src).toContain("explicit");
    expect(src).toContain("not a");
    expect(dictSrc).toContain("Voicescape never holds the money");
  });
  it("states the publish step and offers removal", () => {
    expect(dictSrc).toContain("Publish the page");
    expect(dictSrc).toContain("Remove promise");
    expect(src).toContain('t("refund.remove")');
    expect(src).toContain("onChange(undefined)");
  });
  it("is wired into the builder services editor", () => {
    expect(builderSrc).toContain("RefundPromiseEditor");
    expect(builderSrc).toContain("next.refundPromise = refundPromise");
    expect(builderSrc).toContain("delete next.refundPromise");
  });
});
