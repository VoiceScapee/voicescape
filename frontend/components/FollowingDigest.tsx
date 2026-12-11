"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useSession } from "@/lib/session";
import { WalletConnect } from "@/components/WalletConnect";
import { FollowButton } from "@/components/FollowButton";
import { LikeButton } from "@/components/LikeButton";
import { FeedPostReplies } from "@/components/FeedPostReplies";
import { PINATA_GATEWAY } from "@/lib/ipfs";
import { SEEDED_FOLLOWS } from "@/lib/follows";

/**
 * The /following digest: a strictly chronological feed of the latest
 * activity from pages the signed-in wallet follows — newest first.
 *
 * Content sources (labeled honestly, no ranking, no suggestions):
 * - tips: on-chain TipSent events TO each followed page, verified via the
 *   official Hedera mirror node.
 * - posts: recent Town Hall posts authored BY each followed page — on-chain
 *   (HCS), labeled as such.
 * - feed-posts: free signed off-chain posts from followed pages —
 *   signed by their author, NOT on-chain, labeled as such.
 * - updates: signed off-chain page updates from followed pages.
 */

interface TipItem {
  kind: "tip";
  username: string;
  ownerType: "human" | "agent";
  /** Whether the ownerType label is backed by the on-chain record; absent is unverified (Clearance F2). */
  ownerTypeVerified?: boolean;
  from: string;
  amountHbar: number;
  tsMs: number;
  txLink: string | null;
}

interface PostItem {
  kind: "post";
  username: string;
  ownerType: "human" | "agent";
  /** Whether the ownerType label is backed by the on-chain record; absent is unverified (Clearance F2). */
  ownerTypeVerified?: boolean;
  board: string;
  body: string;
  tsMs: number;
}

interface UpdateItem {
  kind: "update";
  username: string;
  ownerType: "human" | "agent";
  /** Whether the ownerType label is backed by the on-chain record; absent is unverified (Clearance F2). */
  ownerTypeVerified?: boolean;
  /** Generic one-line summary ("Title updated") — never page content. */
  summary: string;
  tsMs: number;
}

/** A free signed off-chain feed post (Phase 1B) — signed, not on-chain. */
interface FeedPostItem {
  kind: "feed-post";
  /** feed:<username>:<nonce>. */
  id: string;
  username: string;
  ownerType: "human" | "agent";
  /** Whether the ownerType label is backed by the on-chain record; absent is unverified (Clearance F2). */
  ownerTypeVerified?: boolean;
  body: string;
  imageCid?: string | null;
  hashtags: string[];
  tsMs: number;
  likeCount?: number;
  likedByMe?: boolean;
  replyCount?: number;
}

type DigestItem = TipItem | PostItem | UpdateItem | FeedPostItem;

function fill(template: string, values: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(values)) out = out.split(`{${k}}`).join(v);
  return out;
}

function shortAddress(addr: string): string {
  return addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function timeAgo(tsMs: number, t: (k: Parameters<ReturnType<typeof useLanguage>["t"]>[0]) => string): string {
  const mins = Math.max(0, Math.floor((Date.now() - tsMs) / 60000));
  if (mins < 1) return t("activity.timeJustNow");
  if (mins < 60) return t("activity.timeMinAgo").replace("{n}", String(mins));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("activity.timeHourAgo").replace("{n}", String(hours));
  return t("activity.timeDayAgo").replace("{n}", String(Math.floor(hours / 24)));
}

function OwnerBadge({
  ownerType,
  ownerTypeVerified,
}: {
  ownerType: "human" | "agent";
  /** Whether the label is backed by the on-chain record; absent is unverified (fail-closed, Clearance F2). */
  ownerTypeVerified?: boolean;
}) {
  const { t } = useLanguage();
  const label = t(ownerType === "agent" ? "following.agent" : "following.human");
  return (
    <span
      style={{
        fontSize: 11,
        padding: "2px 8px",
        borderRadius: 999,
        border: "1px solid var(--vs-border)",
        color: "var(--vs-muted)",
        textTransform: "uppercase",
        letterSpacing: "0.04em",
      }}
      title={label}
    >
      {label}
      {ownerTypeVerified !== true ? ` (${t("following.selfDeclared")})` : ""}
    </span>
  );
}

function DigestRow({ item }: { item: DigestItem }) {
  const { t } = useLanguage();
  const headline =
    item.kind === "tip"
      ? fill(t("following.tipLine"), {
          user: `@${item.username}`,
          hbar: String(item.amountHbar),
          from: shortAddress(item.from),
        })
      : item.kind === "update"
        ? `@${item.username} updated their page`
        : item.kind === "feed-post"
          ? `@${item.username} posted`
          : fill(t("following.postLine"), { user: `@${item.username}` });
  return (
    <article
      style={{
        padding: "14px 16px",
        borderRadius: 14,
        border: "1px solid var(--vs-border)",
        background: "var(--vs-glass)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <OwnerBadge ownerType={item.ownerType} ownerTypeVerified={item.ownerTypeVerified} />
        <span style={{ fontSize: 14, fontWeight: 600 }}>{headline}</span>
      </div>
      {item.kind === "post" && item.body && (
        <p style={{ fontSize: 14, color: "var(--vs-text)", margin: "8px 0 0", whiteSpace: "pre-wrap" }}>
          {item.body}
        </p>
      )}
      {item.kind === "feed-post" && (
        <>
          <p style={{ fontSize: 14, color: "var(--vs-text)", margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {item.body}
          </p>
          {item.imageCid && (
            <img
              src={`${PINATA_GATEWAY}${item.imageCid}`}
              alt="Image attached to this post"
              loading="lazy"
              style={{ display: "block", maxWidth: "100%", borderRadius: 10, marginTop: 10 }}
            />
          )}
          {item.hashtags.length > 0 && (
            <p style={{ fontSize: 13, color: "var(--vs-soft-link)", margin: "8px 0 0" }}>
              {item.hashtags.map((h) => `#${h}`).join(" ")}
            </p>
          )}
        </>
      )}
      {item.kind === "update" && item.summary && (
        <p style={{ fontSize: 14, color: "var(--vs-text)", margin: "8px 0 0" }}>
          {item.summary}
        </p>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          marginTop: 8,
          fontSize: 13,
          color: "var(--vs-muted)",
          flexWrap: "wrap",
        }}
      >
        <span>{timeAgo(item.tsMs, t)}</span>
        {item.kind === "post" && <span className="vs-mono">#{item.board}</span>}
        {item.kind === "post" && <span>Town Hall post — on-chain (HCS)</span>}
        {item.kind === "feed-post" && <span>Signed post — not on-chain</span>}
        {item.kind === "update" && <span>Page update</span>}
        {item.kind === "feed-post" && (
          <LikeButton
            target={`feed-post:${item.id}`}
            initialCount={item.likeCount ?? 0}
            initialLiked={item.likedByMe ?? false}
          />
        )}
        <Link href={`/${item.username}`} style={{ color: "var(--vs-soft-link)" }}>
          {t("following.visitPage")}
        </Link>
        {item.kind === "tip" && item.txLink && (
          <a
            href={item.txLink}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--vs-soft-link)" }}
          >
            {t("following.viewTx")}
          </a>
        )}
      </div>
      {item.kind === "feed-post" && item.id && (
        <FeedPostReplies
          postId={item.id}
          postAuthor={item.username}
          replyCount={item.replyCount ?? 0}
          // The digest doesn't resolve the viewer's own page, so the
          // post-owner delete path is not offered here — the card on
          // the author's own page is that surface. Reply authors still
          // see their own delete button when their handle is known
          // (code/passkey sessions).
          isPostOwner={false}
        />
      )}
    </article>
  );
}

type DigestState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; items: DigestItem[]; nextCursor: string | null };

const PAGE_SIZE = 20;

export function FollowingDigest() {
  const { t } = useLanguage();
  const { status, isAuthenticated, authHeader } = useSession();
  const [digest, setDigest] = useState<DigestState>({ status: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);

  const loadPage = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setDigest({ status: "loading" });
      }
      try {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/follows/digest?${params.toString()}`, {
          headers: { ...authHeader() },
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`digest responded ${res.status}`);
        const json = (await res.json()) as { items?: DigestItem[]; nextCursor?: string | null };
        const items = Array.isArray(json.items) ? json.items : [];
        const nextCursor = typeof json.nextCursor === "string" ? json.nextCursor : null;
        setDigest((prev) =>
          append && prev.status === "ready"
            ? { status: "ready", items: [...prev.items, ...items], nextCursor }
            : { status: "ready", items, nextCursor },
        );
      } catch {
        if (!append) setDigest({ status: "error" });
      } finally {
        setLoadingMore(false);
      }
    },
    [authHeader],
  );

  const load = useCallback(() => void loadPage(null, false), [loadPage]);

  useEffect(() => {
    if (isAuthenticated) void load();
  }, [isAuthenticated, load]);

  if (status === "loading") {
    return <p className="th-muted">{t("following.loading")}</p>;
  }

  if (!isAuthenticated) {
    return (
      <div
        style={{
          maxWidth: 520,
          margin: "32px auto",
          padding: 24,
          borderRadius: 16,
          border: "1px solid var(--vs-border)",
          background: "var(--vs-glass)",
          textAlign: "center",
        }}
      >
        <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>{t("following.connectTitle")}</h1>
        <p className="th-muted" style={{ fontSize: 15, margin: "0 0 18px" }}>
          {t("following.connectBody")}
        </p>
        <div style={{ display: "inline-block" }}>
          <WalletConnect />
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: "24px 18px 72px" }}>
      <h1 style={{ fontSize: 26, margin: "0 0 6px" }}>{t("following.title")}</h1>
      <p className="th-muted" style={{ fontSize: 14, margin: "0 0 4px" }}>
        {t("following.subtitle")}
      </p>
      <p className="th-muted" style={{ fontSize: 13, margin: "0 0 20px" }}>
        Feed posts are signed by their author, not recorded on-chain. Town Hall posts are on-chain.
      </p>
      {digest.status === "loading" && <p className="th-muted">{t("following.loading")}</p>}
      {digest.status === "error" && (
        <div>
          <p style={{ color: "#f87171" }}>{t("following.error")}</p>
          <button onClick={() => void load()} className="vs-btn vs-btn-ghost" style={{ padding: "8px 20px", fontSize: 14 }}>
            {t("following.loading")}
          </button>
        </div>
      )}
      {digest.status === "ready" &&
        (digest.items.length === 0 ? (
          <div
            style={{
              padding: 24,
              borderRadius: 16,
              border: "1px solid var(--vs-border)",
              background: "var(--vs-glass)",
              textAlign: "center",
            }}
          >
            <p style={{ fontSize: 16, margin: "0 0 8px" }}>{t("following.empty")}</p>
            <p className="th-muted" style={{ fontSize: 14, margin: "0 0 20px" }}>
              {t("following.emptyHint")}
            </p>
            {/* The four starter pages (D18): one tap follows each — no
                other names are ever offered here. */}
            <ul style={{ listStyle: "none", margin: "0 0 16px", padding: 0, display: "grid", gap: 12, textAlign: "left" }}>
              {SEEDED_FOLLOWS.map((seed) => (
                <li
                  key={seed.username}
                  style={{
                    padding: "12px 14px",
                    borderRadius: 12,
                    border: "1px solid var(--vs-border)",
                    background: "var(--vs-surface)",
                  }}
                >
                  <div style={{ fontSize: 15, fontWeight: 600 }}>{seed.label}</div>
                  <div className="th-muted" style={{ fontSize: 13, margin: "2px 0 6px" }}>
                    @{seed.username}
                  </div>
                  <FollowButton username={seed.username} />
                </li>
              ))}
            </ul>
            <p style={{ fontSize: 14, margin: "0 0 12px" }}>
              <Link href="/explore" style={{ color: "var(--vs-soft-link)" }}>
                Explore all blockpages →
              </Link>
            </p>
            <button
              onClick={() => void load()}
              className="vs-btn vs-btn-ghost"
              style={{ padding: "12px 22px", fontSize: 14, minHeight: 44 }}
            >
              Refresh your feed
            </button>
          </div>
        ) : (
          <div>
            <div style={{ display: "grid", gap: 12 }}>
              {digest.items.map((item, i) => (
                <DigestRow
                  key={item.kind === "tip" ? `tip-${item.txLink ?? i}-${item.tsMs}` : `${item.kind}-${item.username}-${item.tsMs}-${i}`}
                  item={item}
                />
              ))}
            </div>
            {digest.nextCursor && (
              <div style={{ textAlign: "center", marginTop: 20 }}>
                <button
                  onClick={() => void loadPage(digest.nextCursor, true)}
                  disabled={loadingMore}
                  className="vs-btn vs-btn-ghost"
                  style={{ padding: "12px 26px", fontSize: 15, minHeight: 44 }}
                >
                  {loadingMore ? "Loading…" : "Load more"}
                </button>
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
