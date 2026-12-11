/**
 * Human onboarding surface fixes (Dec 11 2026), gaps 1/2/4/5:
 * free sign-in in the navbar, builder step 4 renamed + ungated,
 * unified name check wiring, feed Claim CTA listener. Source guards
 * in the house style — the behavior tests live with their units.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("gap 1 — free sign-in in the navbar", () => {
  const nav = read("./NavShell.tsx");
  const session = read("../lib/session.tsx");

  it("NavShell surfaces the free variant in top bar and More sheet", () => {
    expect(nav.match(/<SignInButton variant="free" \/>/g)?.length).toBe(2);
    expect(nav).toContain("<WalletConnect popover />");
  });

  it("free variant is username-first with save-your-code copy", () => {
    expect(session).toContain('freeFirst ? "Sign in free"');
    expect(session).toContain("Free account — pick a name, get a sign-in code.");
    expect(session).toContain("Save the code like a password; it is shown once.");
    expect(session).toContain("Or sign in with a wallet — it unlocks earning:");
  });
});

describe("gap 2 — builder step 4 renamed and ungated", () => {
  const builder = read("../app/builder/page.tsx");
  const onboarding = read("./Onboarding.tsx");

  it("step label is Keep your name, Continue is never wallet-gated", () => {
    expect(builder).toContain('wallet: "Keep your name"');
    expect(builder).not.toContain("nextDisabled={!account}");
    expect(builder).toContain('nextLabel="Continue to publish"');
  });

  it("no 'no sign-up needed' copy remains in builder or sheet", () => {
    expect(builder).not.toContain("no sign-up needed");
    expect(onboarding).not.toContain("no sign-up needed");
    expect(builder).toContain("free with a sign-in code, or claimed on-chain with your wallet");
  });

  it("98% copy uses the qualified form", () => {
    expect(builder).toContain("98% of what settles to your page");
    expect(onboarding).toContain("98% of what settles to your page");
    expect(onboarding).not.toContain("98% lands in your wallet");
  });
});

describe("gap 4 — unified name check + charset", () => {
  const builder = read("../app/builder/page.tsx");
  const resolve = read("../app/api/resolve/route.ts");

  it("resolve reports off-chain holds on the not-registered path", () => {
    expect(resolve).toContain("checkNameHold");
    expect(resolve).toContain("held_by: heldBy");
  });

  it("builder has a held state and account-matching charset", () => {
    expect(builder).toContain('"held"');
    expect(builder).toContain("replace(/[^a-z0-9_-]/g");
    expect(builder).toContain("slice(0, 32)");
    expect(builder).not.toContain("3–24");
  });
});

describe("gap 5 — feed Claim CTA is wired", () => {
  it("HomeGate feed view mounts the onboarding trigger", () => {
    const gate = read("./landing/HomeGate.tsx");
    const feedView = gate.slice(gate.indexOf('view === "feed"'));
    expect(feedView).toContain("<OnboardingTrigger />");
  });
});
