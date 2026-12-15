import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read=(p:string)=>readFileSync(p,"utf8");
describe("Dec15 breakdown fixes",()=>{
 it("feed fallback + paused copy",()=>{const s=read("components/EveryoneFeed.tsx");expect(s).toContain('href="/explore"');expect(read("lib/i18n/dictionaries.ts")).toContain("Live feed paused");});
 it("one primary CTA, wallet secondary",()=>{expect(read("lib/i18n/dictionaries.ts")).toContain('"wallet.signInWithWallet": "Wallet"');});
 it("discord compact + reserved space",()=>{expect(read("components/DiscordCornerButton.tsx")).toContain("vs-discord-label");expect(read("components/landing/LandingHome.tsx")).toContain("paddingBottom: 96");});
 it("jargon bridge + milestone counts",()=>{expect(read("components/landing/LandingHome.tsx")).toContain("passkey = your phone unlock");expect(read("components/landing/office/office-data.ts")).toContain("milestone · live count paused");});
});
