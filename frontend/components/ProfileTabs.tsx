"use client";

/**
 * ProfileTabs (whole-UI Phase 4, Dec 11 2026) — anchor tab bar for a
 * blockpage: Page / Services (only when the page actually lists
 * services) / Posts / Receipts. These are in-page anchors over the
 * sections that already render (PageRenderer, FeedPostList,
 * DeliveryReceipts) — no new data, no new routes, nothing invented.
 * Saved is deliberately absent: bookmarks (M3) are not in this build,
 * and a tab with nothing behind it would be a dead promise.
 *
 * 44px targets, labels always, sticky under the top nav, scrolls
 * horizontally at 375px instead of wrapping or shrinking text.
 */
import { T } from "@/components/T";
import type { I18nKey } from "@/lib/i18n/dictionaries";

export interface ProfileTab {
  id: string;
  labelKey: I18nKey;
}

export function profileTabsFor(hasServices: boolean): ProfileTab[] {
  const tabs: ProfileTab[] = [{ id: "profile-page", labelKey: "profile.tabPage" }];
  if (hasServices) tabs.push({ id: "profile-page", labelKey: "profile.tabServices" });
  tabs.push(
    { id: "profile-posts", labelKey: "profile.tabPosts" },
    { id: "profile-receipts", labelKey: "profile.tabReceipts" },
  );
  return tabs;
}

export function ProfileTabs({ hasServices }: { hasServices: boolean }) {
  const tabs = profileTabsFor(hasServices);
  return (
    <nav
      aria-label="Profile sections"
      style={{
        position: "sticky",
        top: 0,
        zIndex: 20,
        display: "flex",
        gap: 8,
        overflowX: "auto",
        padding: "10px 18px",
        background: "var(--vs-bg)",
        borderBottom: "1px solid var(--vs-border)",
        scrollbarWidth: "none",
      }}
    >
      {tabs.map((tab) => (
        <a
          key={tab.labelKey}
          href={`#${tab.id}`}
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            padding: "10px 16px",
            borderRadius: 999,
            border: "1px solid var(--vs-border)",
            background: "var(--vs-surface)",
            color: "var(--vs-text)",
            fontSize: 14,
            fontWeight: 600,
            textDecoration: "none",
            whiteSpace: "nowrap",
          }}
        >
          <T k={tab.labelKey} />
        </a>
      ))}
    </nav>
  );
}
