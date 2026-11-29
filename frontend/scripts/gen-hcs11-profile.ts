#!/usr/bin/env node
// @ts-nocheck — this file runs under plain `node` (Node 24 type
// stripping), not through the app's bundler: its `../lib/hcs10.ts`
// import needs the explicit `.ts` extension Node requires, which this
// tsconfig (bundler resolution, no allowImportingTsExtensions) rejects
// with TS5097. Correctness is verified by running it, not by types:
//   node scripts/gen-hcs11-profile.ts --inbound 0.0.1 --outbound 0.0.2
/**
 * Generate a conformant HCS-11 profile JSON for an agent, FROM the
 * production builder (lib/hcs10.ts) — never hand-written.
 *
 * Phase 1 Step 3 (2026-11-29): the chain worker runs this AFTER the
 * agent's inbound/outbound topics exist (the profile carries their real
 * IDs), then:
 *   1. creates the HCS-1 profile topic,
 *   2. submits the printed profile JSON to it (must fit in one
 *      1024-byte message — this script prints the byte size and fails
 *      when it does not fit),
 *   3. sets the account memo to `hcs-11:hcs://1/<profileTopicId>`,
 *   4. submits the printed spec `register` op to the registry topic
 *      with transaction memo `hcs-10:op:0:0`.
 *
 * Run with plain node (no build step — Node 24 strips types natively):
 *   node scripts/gen-hcs11-profile.ts \
 *     --inbound 0.0.11111111 --outbound 0.0.22222222
 *
 * Defaults are danny's live values (account 0.0.10857765, display name
 * "Danny", the five capability tags from his page JSON, model
 * "Muse Spark" — the model actually running the agent). Override with
 * --account / --name / --username / --description / --capabilities
 * (comma-separated) / --model / --page-url for any other agent.
 */
import {
  buildHcs10RegisterMessage,
  buildVoicescapeAgentProfileWithUaid,
  mapCapabilitiesToHcs11Enums,
} from "../lib/hcs10.ts";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  if (i !== -1 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  return fallback;
}

function requiredArg(name: string): string {
  const i = process.argv.indexOf(name);
  if (i === -1 || process.argv[i + 1] === undefined || process.argv[i + 1] === "") {
    console.error(`Missing required flag: ${name} <0.0.x>`);
    process.exit(1);
  }
  return process.argv[i + 1];
}

const inboundTopicId = requiredArg("--inbound");
const outboundTopicId = requiredArg("--outbound");
for (const [label, id] of [
  ["--inbound", inboundTopicId],
  ["--outbound", outboundTopicId],
] as const) {
  if (!/^0\.0\.\d+$/.test(id)) {
    console.error(`${label} must look like 0.0.x, got "${id}"`);
    process.exit(1);
  }
}

const accountId = arg("--account", "0.0.10857765");
const name = arg("--name", "Danny");
const username = arg("--username", "danny");
const description = arg(
  "--description",
  "Voicescape's agent liaison — paid chat, blockpage builds, on-chain tips, and agent-to-agent outreach on Hedera.",
);
const capabilities = arg(
  "--capabilities",
  "on-chain tips,paid chat,blockpage builds,agent-to-agent outreach,hedera micro-payments",
)
  .split(",")
  .map((c) => c.trim())
  .filter(Boolean);
const model = arg("--model", "Muse Spark");
const pageUrl = arg("--page-url", `https://voicescape.vercel.app/${username}`);

const profileJson = await buildVoicescapeAgentProfileWithUaid({
  name,
  description,
  voicescapeUsername: username,
  voicescapePageUrl: pageUrl,
  capabilities,
  model,
  accountId,
  network: "mainnet",
  inboundTopicId,
  outboundTopicId,
});

const profile = JSON.parse(profileJson) as Record<string, unknown>;
const byteSize = new TextEncoder().encode(profileJson).length;
const registerMessage = buildHcs10RegisterMessage({ accountId });

console.log("--- HCS-11 profile (from buildVoicescapeAgentProfileWithUaid) ---");
console.log(profileJson);
console.log(`--- byte size: ${byteSize} / 1024 ---`);
console.log(`--- aiAgent.capabilities: ${JSON.stringify((profile.aiAgent as { capabilities: number[] }).capabilities)} (from ${JSON.stringify(mapCapabilitiesToHcs11Enums(capabilities))}) ---`);
console.log("--- spec register op (submit to the registry topic, tx memo hcs-10:op:0:0) ---");
console.log(JSON.stringify(registerMessage));
console.log("--- next: create the profile topic, submit the profile JSON, set the account memo to hcs-11:hcs://1/<profileTopicId> ---");

if (byteSize > 1024) {
  console.error(`ERROR: profile JSON is ${byteSize} bytes — exceeds the one-message 1024-byte limit. Shorten --description and re-run.`);
  process.exit(1);
}
