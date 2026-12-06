import { describe, expect, it } from "vitest";
import {
  decidePageUpdatePublish,
  NoChangesPublishError,
  PublishCancelledError,
} from "./page-publish-decision";

describe("decidePageUpdatePublish", () => {
  it("no-change publish stops with no tx: identical CID means nothing to publish", () => {
    expect(
      decidePageUpdatePublish({
        onChainCid: "QmOnChain",
        newCid: "QmOnChain",
        signedFailed: false,
      }),
    ).toEqual({ step: "no-change" });
  });

  it("no-change wins even after a failed signed attempt — identical content never needs gas", () => {
    expect(
      decidePageUpdatePublish({
        onChainCid: "QmOnChain",
        newCid: "QmOnChain",
        signedFailed: true,
      }),
    ).toEqual({ step: "no-change" });
  });

  it("changed content with a known on-chain CID tries the free signed path first", () => {
    expect(
      decidePageUpdatePublish({
        onChainCid: "QmOnChain",
        newCid: "QmNew",
        signedFailed: false,
      }),
    ).toEqual({ step: "try-signed" });
  });

  it("sign-failure never silently falls back to gas: it asks the user first", () => {
    expect(
      decidePageUpdatePublish({
        onChainCid: "QmOnChain",
        newCid: "QmNew",
        signedFailed: true,
      }),
    ).toEqual({ step: "ask-gas-confirm" });
  });

  it("changed content with an unknown on-chain CID has no signed base — on-chain is the only path", () => {
    expect(
      decidePageUpdatePublish({
        onChainCid: "",
        newCid: "QmNew",
        signedFailed: false,
      }),
    ).toEqual({ step: "on-chain" });
  });
});

describe("publish flow errors", () => {
  it("PublishCancelledError names the cancel", () => {
    expect(new PublishCancelledError().message).toMatch(/cancelled/i);
  });

  it("NoChangesPublishError names the page", () => {
    expect(new NoChangesPublishError("danny").message).toMatch(/\/danny/);
  });
});
