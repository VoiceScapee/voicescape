/**
 * GuardrailPills component tests (source assertions, repo convention).
 *
 * Phase A honesty contract: Tier V solid pills only, check mark +
 * "verified" in the accessible name (never color-alone), absence
 * renders nothing, no Tier S self-described pills, no cap amounts
 * or internal details, and the directory route projects an allowlist
 * trust summary — never the full trust object (leak lesson).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "GuardrailPills.tsx"), "utf8");
const agentRowSrc = readFileSync(join(here, "AgentRow.tsx"), "utf8");
const hallSrc = readFileSync(join(here, "HelpDeskHall.tsx"), "utf8");
const profileSrc = readFileSync(
  join(here, "..", "app", "[username]", "BlockpageClient.tsx"),
  "utf8",
);
const directoryRouteSrc = readFileSync(
  join(here, "..", "app", "api", "agents", "directory", "route.ts"),
  "utf8",
);
const dictionariesSrc = readFileSync(
  join(here, "..", "lib", "i18n", "dictionaries.ts"),
  "utf8",
);

describe("GuardrailPills (Tier V, absence renders nothing)", () => {
  it("renders nothing when no pill is supported", () => {
    expect(src).toContain("if (shown.length === 0) return null");
  });

  it("solid Tier V style with check mark and verified accessible name", () => {
    expect(src).toContain('data-guardrail-tier="verified"');
    expect(src).toContain('background: "var(--vs-verified-fill)"');
    expect(src).toContain('t("guardrails.verified")');
    expect(src).toContain("✓");
  });

  it("no Tier S self-described pills in Phase A", () => {
    expect(src).not.toContain("self-described");
    expect(src).not.toContain("Autonomous");
    expect(src).not.toContain("Daily cap");
    expect(src).not.toContain("Allowlist");
  });

  it("never renders cap amounts or internal details", () => {
    expect(src).not.toContain("100 HBAR");
    expect(src).not.toContain("claim_code");
    expect(src).not.toContain("ip_hash");
  });

  it("caps directory cards at 3 pills", () => {
    expect(agentRowSrc).toContain("max={3}");
    expect(agentRowSrc).toContain("<GuardrailPills");
    // The old standalone open-for-work header pill moved into the row.
    expect(agentRowSrc).not.toContain("● Open for work");
  });

  it("desk surface carries the read-only pill", () => {
    expect(hallSrc).toContain("readOnlyDesk: true");
  });

  it("profile pills are agent-only and never on free off-chain pages", () => {
    expect(profileSrc).toContain("<ProfileGuardrailPills");
    expect(profileSrc).toMatch(
      /ownerType === "agent" && !state\.offChain && !state\.oldVersion/,
    );
  });

  it("directory route projects an allowlist trust summary, never a spread", () => {
    expect(directoryRouteSrc).toContain("paymentsVerified: a.trust.paymentsVerified");
    expect(directoryRouteSrc).toContain(
      "payments: { txCount: a.trust.components.payments.txCount }",
    );
    expect(directoryRouteSrc).not.toContain("...a.trust");
    expect(directoryRouteSrc).not.toContain("payerAddresses");
  });

  it("guardrails i18n keys exist in all 20 locales", () => {
    for (const key of [
      "guardrails.ownerDisclosed",
      "guardrails.paymentsMirrorVerified",
      "guardrails.openForWork",
      "guardrails.readOnlyDesk",
      "guardrails.verified",
      "guardrails.explainer",
    ]) {
      const count = dictionariesSrc.split(`"${key}":`).length - 1;
      expect(count, key).toBe(20);
    }
  });
});
