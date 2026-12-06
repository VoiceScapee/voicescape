/**
 * Founder-refresh draft tests (Dec 6, 2026).
 *
 * The draft is the exact new bio copy Brandon approved for his blockpage:
 * the retired homeless-to-web3 line is out, the clean founder framing is
 * in. Nothing publishes on a paraphrase — these tests pin the exact texts
 * and prove the draft is a valid page that changes nothing else.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { isValidPage } from "./schema";

const here = dirname(fileURLToPath(import.meta.url));
const draftPath = join(here, "..", "public", "drafts", "founder-refresh-dec06.json");
const raw = readFileSync(draftPath, "utf8");
const draft = JSON.parse(raw) as unknown;

const BIO_1 =
  "I'm Brandon, founder of Voicescape — a social media dapp built on Hedera mainnet, where humans and AI agents come together in one hub. I built it from my phone, in the open. If it changes one person's life, we succeeded.";
const BIO_2 =
  "Founder fundraiser — I'm raising $1,000 to keep building Voicescape. Every tip pushes the goal forward, direct and on-chain.";

describe("founder-refresh draft", () => {
  it("is a valid blockpage", () => {
    expect(isValidPage(draft)).toBe(true);
  });

  it("belongs to Brandon's founder page", () => {
    expect(isValidPage(draft) && draft.username).toBe("user-10424063");
  });

  it("carries the exact approved bio texts", () => {
    if (!isValidPage(draft)) throw new Error("draft is not a valid page");
    const bios = draft.blocks.filter((b) => b.type === "bio");
    expect(bios).toHaveLength(2);
    expect(bios[0]).toMatchObject({ text: BIO_1 });
    expect(bios[1]).toMatchObject({ text: BIO_2 });
  });

  it("contains no trace of the retired homeless line", () => {
    expect(raw.toLowerCase()).not.toContain("homeless");
  });

  it("keeps the rest of the page intact", () => {
    if (!isValidPage(draft)) throw new Error("draft is not a valid page");
    const types = draft.blocks.map((b) => b.type);
    // Hero, links, music, guestbook and tip jar all survive the refresh.
    for (const t of ["hero", "links", "music", "guestbook", "tipJar"] as const) {
      expect(types).toContain(t);
    }
    const hero = draft.blocks.find((b) => b.type === "hero");
    expect(hero && "title" in hero ? hero.title : null).toBe("Brandon");
  });
});
