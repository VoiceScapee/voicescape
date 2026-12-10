import { NextRequest, NextResponse } from "next/server";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { defaultRegistryPort } from "@/lib/server/townhall/registry-check";
import { getKvStore } from "@/lib/server/store";
import { computeMutual, readFollowList, USERNAME_RE } from "@/lib/follows";
import { resolveUsernameForOwner } from "@/lib/registry-reverse";
import { accountIdentityAddress } from "@/lib/server/user-signin-codes";

export const runtime = "nodejs";

/**
 * GET /api/follows/mutual?username=<name> — the mutual-follow signal
 * between the signed-in viewer and a page.
 *
 * Response: { username, youFollowThem, theyFollowYou, mutual }.
 * Requires a session (code/passkey/wallet — allowCode: true): "you" is
 * only defined for a signed-in viewer, so signed-out callers get 401
 * and the UI simply hides the signal.
 *
 * theyFollowYou needs the viewer's page name: code/passkey sessions
 * carry it; wallet sessions resolve it through the Registry reverse
 * lookup. When the viewer's name cannot be determined, theyFollowYou is
 * false — the signal stays silent rather than guessing.
 */
export async function GET(req: NextRequest) {
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowCode: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const name = (req.nextUrl.searchParams.get("username") ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(name)) {
    return NextResponse.json({ error: "invalid username" }, { status: 400 });
  }
  try {
    const store = getKvStore();
    const viewerWallet = verified.session.address;
    const youFollowThem = (await readFollowList(store, viewerWallet)).includes(name);

    let theyFollowYou = false;
    const viewerUsername =
      verified.session.username ?? (await resolveUsernameForOwner(viewerWallet).catch(() => null));
    if (viewerUsername) {
      const page = await defaultRegistryPort().resolvePage(name).catch(() => null);
      // On-chain owner when registered, else the handle-derived identity
      // address a free off-chain page's follows live under (dual-path).
      const ownerAddress = page?.owner ?? accountIdentityAddress(name, null);
      if (/^0x[0-9a-fA-F]{40}$/.test(ownerAddress)) {
        theyFollowYou = (await readFollowList(store, ownerAddress.toLowerCase())).includes(
          viewerUsername.toLowerCase(),
        );
      }
    }
    return NextResponse.json({ username: name, ...computeMutual(youFollowThem, theyFollowYou) });
  } catch (err) {
    console.error("[follows/mutual] failed:", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "could not load the follow signal" }, { status: 503 });
  }
}
