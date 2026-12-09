import { NextResponse } from "next/server";
import { getActiveChain } from "@/lib/chains";
import { getRegistryAddress } from "@/lib/contracts";
import {
  buildRegistrationFile,
  formatAgentRegistry,
} from "@/lib/erc8004";
import { siteUrl } from "@/lib/seo";
import { loadBlockpage } from "@/lib/server/blockpage-load";
import { evmAddressToAccountId, resolveAccountIdForOwner } from "@/lib/server/agents-directory";

/**
 * GET /<username>/agent-registration.json — ERC-8004-shaped registration
 * file for one registered blockpage.
 *
 * EIP-8004 (DRAFT): an agent's agentURI MUST resolve to its registration
 * file. Voicescape has no ERC-721 Identity Registry and no tokenId, so
 * the file carries a stable derived agentId (documented in the file
 * itself and in lib/erc8004.ts) pointing at the real Registry contract
 * that holds the registration (0.0.10854058). The file is built from a
 * live Registry resolve + the page content the loader serves (on-chain
 * CID, or the signed off-chain CID when a stored signed update applies),
 * so it is true for ANY registered page — not a hardcoded pair.
 *
 *  - 404 when the name is not registered (definitive Registry revert).
 *  - 503 when the Registry could not be reached ("couldn't ask", never
 *    "not registered") or the Registry address is unconfigured.
 *  - The page JSON may be unreadable (slow/unreachable IPFS): the file
 *    still serves from the on-chain identity core — description falls
 *    back to a plain factual sentence and services to web + MCP — never
 *    invented content. The extension says which CID the file was built
 *    from, so a reader can tell.
 *  - Public, unauthenticated, cacheable. No secrets, no chain writes,
 *    no credential issuance, no feedback registry.
 */
export const runtime = "nodejs";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ username: string }> },
) {
  const { username: raw } = await params;
  const username = raw.trim().toLowerCase();
  if (!username) {
    return NextResponse.json({ error: "username required" }, { status: 400 });
  }
  const registryEvm = getRegistryAddress();
  if (!registryEvm) {
    return NextResponse.json(
      { error: "registry unavailable — try again in a moment" },
      { status: 503 },
    );
  }
  // Longer total budget (same 10 s as the desk's WantNext read): the
  // file's description/services/image come from the page JSON, and a
  // cold CID costs resolve ~1 s + cold gateways ~6 s — past the 5 s
  // render budget. The resolve race stays capped at 5 s either way.
  const data = await loadBlockpage(username, { totalBudgetMs: 10_000 });
  if (data.status === "not-registered") {
    return NextResponse.json(
      { error: `no page registered for ${username}` },
      { status: 404 },
    );
  }
  // A free off-chain page has no on-chain registration to describe —
  // the ERC-8004 file is for registered pages only.
  if (data.status === "offchain") {
    return NextResponse.json(
      { error: `no page registered for ${username}` },
      { status: 404 },
    );
  }
  if (data.status === "unavailable") {
    return NextResponse.json(
      { error: "couldn't reach the Registry — try again in a moment" },
      { status: 503 },
    );
  }
  // Owner account id: long-zero EVM addresses decode locally; alias
  // addresses (danny's 0x4FB76e… and the founder's 0x30C63D… are ECDSA
  // aliases, not long-zero) resolve via the mirror node, KV-cached,
  // 5 s bounded. Null on any failure — the file still carries ownerEvm.
  const ownerAccountId =
    evmAddressToAccountId(data.resolved.owner) ??
    (await resolveAccountIdForOwner(data.resolved.owner));
  const file = buildRegistrationFile({
    username,
    origin: siteUrl(),
    agentRegistry: formatAgentRegistry(
      getActiveChain().chainId,
      registryEvm,
    ),
    registryEvm,
    resolved: data.resolved,
    ownerAccountId,
    page: data.page,
    signedUpdate: data.signedUpdate,
    effectiveCid: data.signedUpdate?.cid ?? data.resolved.ipfsHash,
    registeredAt: data.registeredAt,
    registrationTxId: data.registrationTxId,
    isDanny: username === "danny",
  });
  return NextResponse.json(file, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
