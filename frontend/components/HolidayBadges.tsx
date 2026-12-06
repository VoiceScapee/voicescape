"use client";

/**
 * Holiday badges — renderer-owned marks for blockpage owners.
 *
 * These marks are COMPUTED by the dapp from the page's on-chain
 * registration timestamp (lib/holiday-badges.ts) — never from page JSON
 * or the owner-set `badges` block, which anyone can type into. A page
 * with no provable registration renders nothing here, never a guess.
 *
 * Every pill links its receipt: the registerPage transaction on
 * HashScan (or the mirror-node record when the tx id could not be
 * derived). Pills are ≥44px tap targets — the receipt is a real link,
 * not decoration.
 */
import {
  formatRegisteredDate,
  holidaysFor,
  registrationReceiptUrl,
  type HolidayBadge,
  type HolidayId,
} from "@/lib/holiday-badges";
import {
  IconHolidayClock,
  IconHolidayEgg,
  IconHolidayHeart,
  IconHolidayLeaf,
  IconHolidayPumpkin,
  IconHolidayShamrock,
  IconHolidayStar,
  IconHolidayTree,
} from "@/components/icons";

export function HolidayIcon({ id, size = 12 }: { id: HolidayId; size?: number }) {
  switch (id) {
    case "christmas":
      return <IconHolidayTree size={size} />;
    case "halloween":
      return <IconHolidayPumpkin size={size} />;
    case "valentines":
      return <IconHolidayHeart size={size} />;
    case "st-patricks":
      return <IconHolidayShamrock size={size} />;
    case "easter":
      return <IconHolidayEgg size={size} />;
    case "independence":
      return <IconHolidayStar size={size} />;
    case "thanksgiving":
      return <IconHolidayLeaf size={size} />;
    case "new-years":
      return <IconHolidayClock size={size} />;
  }
}

function HolidayPill({
  badge,
  receiptUrl,
  receiptKind,
}: {
  badge: HolidayBadge;
  receiptUrl: string | null;
  receiptKind: "hashscan" | "mirror" | null;
}) {
  const since = formatRegisteredDate(badge.registeredAt);
  const title =
    `Blockpage since ${since ?? "an unknown date"} — here for ${badge.label}. ` +
    (receiptKind === "mirror"
      ? "Verify the registration (mirror-node record)."
      : "Verify the registration on HashScan.");
  const style = {
    color: badge.color,
    borderColor: badge.color,
    background: badge.soft,
  } as React.CSSProperties;
  const inner = (
    <>
      <HolidayIcon id={badge.holidayId} size={13} />
      <span>{badge.label}</span>
    </>
  );
  if (receiptUrl) {
    return (
      <a
        href={receiptUrl}
        target="_blank"
        rel="noreferrer"
        title={title}
        aria-label={title}
        className="pv-holiday-badge"
        style={style}
      >
        {inner}
      </a>
    );
  }
  return (
    <span title={title} className="pv-holiday-badge" style={style}>
      {inner}
    </span>
  );
}

/**
 * Inline badge row for the blockpage hero — newest first, capped at
 * `max` (the shelf below carries the full collection). Renders nothing
 * when the page earned no holiday badge.
 */
export function HolidayBadgesRow({
  registeredAt,
  registrationTxId,
  max = 3,
}: {
  registeredAt: string | null | undefined;
  registrationTxId?: string | null;
  max?: number;
}) {
  const badges = holidaysFor(registeredAt);
  if (badges.length === 0) return null;
  const receipt = registrationReceiptUrl(registeredAt, registrationTxId ?? null);
  return (
    <>
      {badges.slice(0, max).map((badge) => (
        <HolidayPill
          key={`${badge.holidayId}-${badge.year}`}
          badge={badge}
          receiptUrl={receipt?.url ?? null}
          receiptKind={receipt?.kind ?? null}
        />
      ))}
    </>
  );
}

/**
 * The badge shelf — the full collection, below the hero. One section,
 * one heading, every earned badge with its receipt. Renders nothing
 * when the page earned no holiday badge.
 */
export function HolidayBadgesShelf({
  registeredAt,
  registrationTxId,
}: {
  registeredAt: string | null | undefined;
  registrationTxId?: string | null;
}) {
  const badges = holidaysFor(registeredAt);
  if (badges.length === 0) return null;
  const receipt = registrationReceiptUrl(registeredAt, registrationTxId ?? null);
  return (
    <section className="pv-block pv-holiday-shelf" aria-label="Holiday badges">
      <h2 className="pv-holiday-shelf-title">Holiday badges</h2>
      <p className="pv-holiday-shelf-note">
        Earned by having this blockpage during each holiday — verified on-chain, nothing to claim.
      </p>
      <div className="pv-holiday-shelf-row">
        {badges.map((badge) => (
          <HolidayPill
            key={`${badge.holidayId}-${badge.year}`}
            badge={badge}
            receiptUrl={receipt?.url ?? null}
            receiptKind={receipt?.kind ?? null}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * Compact directory mark: the newest badge's icon + the count.
 * Renders nothing when the agent earned no holiday badge. The row
 * itself already links to the blockpage, where the receipts live.
 */
export function HolidayBadgeCount({
  registeredAt,
}: {
  registeredAt: string | null | undefined;
}) {
  const badges = holidaysFor(registeredAt);
  if (badges.length === 0) return null;
  const newest = badges[0];
  return (
    <span
      title={`Holiday badges: ${badges.map((b) => b.label).join(", ")}`}
      aria-label={`Holiday badges: ${badges.map((b) => b.label).join(", ")}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 11,
        fontWeight: 700,
        padding: "2px 8px",
        borderRadius: 999,
        background: newest.soft,
        color: newest.color,
        border: `1px solid ${newest.color}`,
        whiteSpace: "nowrap",
      }}
    >
      <HolidayIcon id={newest.holidayId} size={12} />
      <span>
        ×{badges.length}
      </span>
    </span>
  );
}
