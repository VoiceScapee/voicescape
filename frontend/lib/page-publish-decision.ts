/**
 * page-publish-decision — the pure decision rules for publishing a
 * blockpage update in the builder, so the no-gas guarantees are
 * unit-testable without mounting the builder.
 *
 * Rules (Brandon, Dec 6: every published blockpage must update free):
 * - Content unchanged (new CID == on-chain CID) → "no-change": publish
 *   stops, no transaction of any kind. An on-chain updatePage for
 *   identical content is a pointless gas tx.
 * - Content changed and the on-chain CID is known → "try-signed": the
 *   free signed off-chain path goes first.
 * - The signed attempt failed because the wallet couldn't sign
 *   (timeout / unavailable — HashPack's dapp browser goes silent) →
 *   "ask-gas-confirm": STOP and ask the user. The on-chain updatePage
 *   path needs an explicit user confirm at that moment; without it,
 *   nothing is submitted. Never silently fall back to gas.
 * - Content changed but the on-chain CID is unknown (resolve gave no
 *   pointer) → "on-chain": the signed path cannot be built without a
 *   base CID, so the on-chain update is the only path. (First
 *   registration always goes on-chain too — a signed update can only
 *   point at an existing name — but that branch lives in the builder's
 *   resolve step, not here.)
 */

export type UpdatePublishDecision =
  | { step: "no-change" }
  | { step: "try-signed" }
  | { step: "ask-gas-confirm" }
  | { step: "on-chain" };

export function decidePageUpdatePublish(input: {
  /** On-chain CID from /api/resolve ("" when the resolve gave no pointer). */
  onChainCid: string;
  /** CID of the freshly pinned content. */
  newCid: string;
  /** True once a signed attempt has failed because the wallet couldn't sign. */
  signedFailed: boolean;
}): UpdatePublishDecision {
  const onChainCid = (input.onChainCid ?? "").trim();
  const newCid = (input.newCid ?? "").trim();
  if (onChainCid && newCid && onChainCid === newCid) return { step: "no-change" };
  if (input.signedFailed) return { step: "ask-gas-confirm" };
  if (onChainCid) return { step: "try-signed" };
  return { step: "on-chain" };
}

/** The user cancelled at the gas-fallback prompt — nothing was published. */
export class PublishCancelledError extends Error {
  constructor() {
    super("Update cancelled — nothing was published.");
    this.name = "PublishCancelledError";
  }
}

/** The new content is identical to the live page — nothing to publish. */
export class NoChangesPublishError extends Error {
  constructor(username: string) {
    super(`No changes to publish — /${username} already has this content.`);
    this.name = "NoChangesPublishError";
  }
}
