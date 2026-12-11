"use client";

/**
 * PeerPicker — the help desk's desk floor, on /intros.
 *
 * A row of rooms, one per wired peer-desk group, driven by the site's own
 * manifest (allowed_peers) and by each peer's live manifest — never a
 * hardcoded list. A live desk is a tappable button with a green dot and
 * "Live"; a down desk is shown, honestly, with a grey dot and "Down", as a
 * plain block — never a button, never offered. "Let the desk decide" is
 * always there and stays the default: with no pick, the desk chooses the
 * peer whose job matches the question, exactly as it does today.
 *
 * The floor shows all four group rows with their live counts; the first
 * room starts open and the rest start closed (progressive disclosure —
 * the full 79-card grid used to sit expanded above the ask box). A search
 * box narrows desks by name or blurb within their groups; searching opens
 * every group with a match. The "Show all desks…" row in the desk's
 * conversation strip (public/runtime/ui.js) dispatches
 * SHOW_ALL_DESKS_EVENT and the floor opens every room.
 *
 * Tapping a card only sets the target for the visitor's next question. The
 * desk still re-checks liveness at the moment of the hand-off (a desk can
 * go down between tap and ask), the visitor still approves the hand-off,
 * and the receipt is still recorded — recording it uses the pick up, so
 * the picker resets to "let the desk decide" after that hand-off.
 *
 * Phone-first: cards are full-width rows at 375px (never a squeezed
 * horizontal strip), every tap target is at least 56px tall, names wrap
 * instead of truncating, and status is text as well as a dot — never
 * color alone. Collapsed rooms keep their cards in the DOM (hidden), so
 * nothing about the list is lost when a room is closed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  capabilityBucketsForTags,
  clearPeerPick,
  countCapabilityBuckets,
  fetchPeerDesks,
  filterPeersByQuery,
  groupPeers,
  readPeerPick,
  storePeerPick,
  PEER_GROUPS,
  PEER_PICK_CLEARED_EVENT,
  SHOW_ALL_DESKS_EVENT,
  type CapabilityBucketId,
  type PeerDesk,
} from "@/lib/peer-picker";

export type PeerGroup = {
  label: string;
  peers: PeerDesk[];
};

export type PeerPickerCardsProps = {
  groups: PeerGroup[];
  selectedUrl: string | null;
  loading: boolean;
  loadError: string | null;
  onSelect: (url: string | null) => void;
  /** Search query from the floor's search box; empty means no filtering. */
  query?: string;
  /**
   * Which group rooms are open. Null means the default: the first group
   * open, the rest closed. While searching, every group with a match opens.
   */
  expandedGroups?: Set<string> | null;
  onToggleGroup?: (label: string) => void;
  /** Live desk counts for the Hall's title-bar pill. */
  onDesksLoaded?: (counts: { total: number; live: number } | null) => void;
  /**
   * Shown instead of the "no desks wired" copy when the list is empty
   * because the visitor's filters exclude everything.
   */
  emptyNote?: string;
};

const SECTION: React.CSSProperties = {
  marginTop: 20,
  borderTop: "1px solid var(--vs-border)",
  paddingTop: 18,
};

const HEADING: React.CSSProperties = {
  fontSize: 16,
  fontWeight: 700,
  margin: 0,
  color: "var(--vs-text)",
};

const COPY: React.CSSProperties = {
  fontSize: 14.5,
  lineHeight: 1.6,
  color: "var(--vs-muted)",
  margin: "6px 0 0",
};

const SEARCH_WRAP: React.CSSProperties = {
  marginTop: 14,
};

const ROOM: React.CSSProperties = {
  marginTop: 10,
};

const ROOM_HEADER: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  width: "100%",
  minHeight: 56,
  boxSizing: "border-box",
  textAlign: "left",
  padding: "12px 16px",
  borderRadius: 14,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontFamily: "inherit",
  cursor: "pointer",
};

const ROOM_LABEL: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--vs-text)",
};

const ROOM_COUNT: React.CSSProperties = {
  fontSize: 13,
  lineHeight: 1.4,
  color: "var(--vs-muted)",
  whiteSpace: "nowrap",
};

const ROOM_CHEVRON: React.CSSProperties = {
  fontSize: 13,
  color: "var(--vs-muted)",
  flexShrink: 0,
};

const GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
  gap: 10,
  margin: "10px 0 0",
  padding: 0,
  listStyle: "none",
};

const CARD_BASE: React.CSSProperties = {
  display: "block",
  width: "100%",
  minHeight: 56,
  boxSizing: "border-box",
  textAlign: "left",
  padding: "14px 16px",
  borderRadius: 14,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontFamily: "inherit",
};

const CARD_BUTTON: React.CSSProperties = {
  ...CARD_BASE,
  cursor: "pointer",
};

const CARD_SELECTED: React.CSSProperties = {
  border: "2px solid var(--vs-accent)",
  background: "var(--vs-accent-soft)",
};

const CARD_DOWN: React.CSSProperties = {
  ...CARD_BASE,
  cursor: "default",
};

const CARD_NAME: React.CSSProperties = {
  display: "block",
  fontSize: 16,
  fontWeight: 700,
  lineHeight: 1.35,
  overflowWrap: "break-word",
};

const CARD_BLURB: React.CSSProperties = {
  display: "block",
  fontSize: 14.5,
  lineHeight: 1.5,
  color: "var(--vs-muted)",
  marginTop: 4,
};

const CARD_STATUS: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  fontSize: 13,
  lineHeight: 1.4,
  color: "var(--vs-muted)",
  marginTop: 8,
};

const DOT_LIVE: React.CSSProperties = {
  width: 10,
  height: 10,
  flexShrink: 0,
  borderRadius: "50%",
  background: "var(--vs-live-ok)",
};

const DOT_DOWN: React.CSSProperties = {
  width: 10,
  height: 10,
  flexShrink: 0,
  borderRadius: "50%",
  background: "var(--vs-muted)",
};

const SELECTED_TAG: React.CSSProperties = {
  fontWeight: 700,
  color: "var(--vs-soft-link)",
};

const NOTE: React.CSSProperties = {
  fontSize: 13,
  lineHeight: 1.6,
  color: "var(--vs-muted)",
  margin: "14px 0 0",
};

function StatusLine({ peer, selected }: { peer: PeerDesk; selected: boolean }) {
  return (
    <span style={CARD_STATUS}>
      <span style={peer.live ? DOT_LIVE : DOT_DOWN} aria-hidden="true" />
      {peer.live ? "Live" : "Down — unreachable right now"}
      {selected ? <span style={SELECTED_TAG}>· Selected</span> : null}
    </span>
  );
}

function DeskCard({
  peer,
  selectedUrl,
  onSelect,
}: {
  peer: PeerDesk;
  selectedUrl: string | null;
  onSelect: (url: string | null) => void;
}) {
  if (!peer.live) {
    return (
      <li key={peer.url}>
        <div aria-disabled="true" style={CARD_DOWN}>
          <span style={CARD_NAME}>{peer.name}</span>
          {peer.blurb ? <span style={CARD_BLURB}>{peer.blurb}</span> : null}
          <StatusLine peer={peer} selected={false} />
        </div>
      </li>
    );
  }
  return (
    <li key={peer.url}>
      <button
        type="button"
        aria-pressed={selectedUrl === peer.url}
        onClick={() => onSelect(peer.url)}
        style={
          selectedUrl === peer.url
            ? { ...CARD_BUTTON, ...CARD_SELECTED }
            : CARD_BUTTON
        }
      >
        <span style={CARD_NAME}>{peer.name}</span>
        {peer.blurb ? <span style={CARD_BLURB}>{peer.blurb}</span> : null}
        <StatusLine peer={peer} selected={selectedUrl === peer.url} />
      </button>
    </li>
  );
}

/**
 * The cards themselves: no fetching, no storage — pure render from props,
 * so tests can render every state without a browser. Collapsed rooms keep
 * their lists in the DOM (hidden), so the list is never lost when a room
 * is closed and a search can still find a desk by name.
 */
export function PeerPickerCards({
  groups,
  selectedUrl,
  loading,
  loadError,
  onSelect,
  query = "",
  expandedGroups = null,
  onToggleGroup,
  emptyNote,
}: PeerPickerCardsProps) {
  if (loading) {
    return (
      <p role="status" style={COPY}>
        Checking which desks are live…
      </p>
    );
  }
  if (loadError) {
    return (
      <p role="status" style={COPY}>
        Could not load the desk list. Ask in words — the desk will still check
        before it hands off.
      </p>
    );
  }
  const allPeers = groups.flatMap((g) => g.peers);
  if (allPeers.length === 0) {
    return (
      <p role="status" style={COPY}>
        {emptyNote ??
          "No peer desks are wired in yet. Ask in words — the desk answers from this site and the chain."}
      </p>
    );
  }
  const searching = query.trim().length > 0;
  // Default open room: the first group. While searching, every group with a
  // match opens and groups without one hide; the toggle is inert then.
  const defaultOpen =
    expandedGroups ?? new Set(groups.length ? [groups[0].label] : []);
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      peers: filterPeersByQuery(group.peers, query),
    }))
    .filter((group) => !searching || group.peers.length > 0);
  return (
    <>
      <ul style={GRID}>
        <li>
          <button
            type="button"
            aria-pressed={selectedUrl === null}
            onClick={() => onSelect(null)}
            style={
              selectedUrl === null
                ? { ...CARD_BUTTON, ...CARD_SELECTED }
                : CARD_BUTTON
            }
          >
            <span style={CARD_NAME}>Let the desk decide</span>
            <span style={CARD_BLURB}>
              The desk picks the peer whose job matches your question.
            </span>
            <span style={CARD_STATUS}>
              <span style={SELECTED_TAG}>
                {selectedUrl === null ? "· Selected — default" : "Default"}
              </span>
            </span>
          </button>
        </li>
      </ul>
      {searching && visibleGroups.length === 0 ? (
        <p role="status" style={COPY}>
          No desks match “{query.trim()}” — try a different word, or clear
          the search.
        </p>
      ) : null}
      {visibleGroups.map((group) => {
        const liveCount = group.peers.filter((p) => p.live).length;
        const open = searching ? true : defaultOpen.has(group.label);
        const countText = searching
          ? `${group.peers.length} matching`
          : liveCount === group.peers.length
            ? `${liveCount} live`
            : `${liveCount} of ${group.peers.length} live`;
        // Room ids must be valid tokens: group labels carry spaces and
        // "&", which would split aria-controls into several ids.
        const roomId = `desk-room-${group.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        return (
          <div key={group.label} style={ROOM} role="group" aria-label={group.label}>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={roomId}
              onClick={() => onToggleGroup?.(group.label)}
              style={ROOM_HEADER}
            >
              <span style={ROOM_LABEL}>{group.label}</span>
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={ROOM_COUNT}>{countText}</span>
                <span style={ROOM_CHEVRON} aria-hidden="true">
                  {open ? "▾" : "▸"}
                </span>
              </span>
            </button>
            <div id={roomId} hidden={!open}>
              <ul style={GRID}>
                {group.peers.map((peer) => (
                  <DeskCard
                    key={peer.url}
                    peer={peer}
                    selectedUrl={selectedUrl}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
            </div>
          </div>
        );
      })}
      <p style={NOTE}>
        Live as checked when this page loaded. The desk checks again before it
        hands off, and never sends you to a desk that is down.
      </p>
    </>
  );
}

const FILTER_ROW: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  margin: "14px 0 0",
};

const FILTER_PILL: React.CSSProperties = {
  minHeight: 56,
  boxSizing: "border-box",
  padding: "10px 16px",
  borderRadius: 999,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontSize: 14.5,
  fontWeight: 600,
  cursor: "pointer",
  fontFamily: "inherit",
};

const FILTER_PILL_ACTIVE: React.CSSProperties = {
  borderColor: "var(--vs-accent)",
  background: "var(--vs-accent-soft)",
  color: "var(--vs-soft-link)",
};

const FILTER_COUNT: React.CSSProperties = {
  fontWeight: 400,
  opacity: 0.75,
  marginLeft: 4,
};

const SEARCH_INPUT: React.CSSProperties = {
  width: "100%",
  minHeight: 56,
  boxSizing: "border-box",
  padding: "12px 16px",
  borderRadius: 12,
  border: "1px solid var(--vs-border)",
  background: "var(--vs-glass)",
  color: "var(--vs-text)",
  fontSize: 15,
  fontFamily: "inherit",
  marginTop: 10,
};

const CHIP_LABEL: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--vs-muted)",
  margin: "14px 0 0",
};

/** The mounted picker: fetches the peer list once, keeps the pick in this tab. */
export default function PeerPicker({
  onDesksLoaded,
}: {
  onDesksLoaded?: (counts: { total: number; live: number } | null) => void;
} = {}) {
  const [groups, setGroups] = useState<PeerGroup[]>([]);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  // The show-all listener is registered once; it reads the latest groups
  // through this ref instead of a stale render closure.
  const groupsRef = useRef<PeerGroup[]>([]);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);
  // Filter state: group row + search + capability chips. The filter
  // narrows which cards are shown; it never changes the routing default
  // ("let the desk decide") and never changes what the desk validates.
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [capability, setCapability] = useState<CapabilityBucketId | null>(null);

  const allDesks = useMemo(() => groups.flatMap((g) => g.peers), [groups]);
  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const peer of allDesks) counts.set(peer.group, (counts.get(peer.group) ?? 0) + 1);
    return counts;
  }, [allDesks]);
  // Capability chips, from the live desks just fetched: only buckets with
  // ≥2 live peers render as chips (see countCapabilityBuckets).
  const capabilityChips = useMemo(
    () => countCapabilityBuckets(allDesks),
    [allDesks],
  );
  const filterActive = groupFilter !== null || query.trim() !== "" || capability !== null;
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const kept = allDesks.filter((peer) => {
      if (groupFilter !== null && peer.group !== groupFilter) return false;
      if (capability !== null && !capabilityBucketsForTags(peer.tags).includes(capability)) return false;
      if (q !== "" && !`${peer.name} ${peer.blurb}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return groupPeers(kept);
  }, [allDesks, groupFilter, query, capability]);
  const clearFilters = () => {
    setGroupFilter(null);
    setQuery("");
    setCapability(null);
  };

  useEffect(() => {
    let cancelled = false;
    setSelectedUrl(readPeerPick()?.url ?? null);
    fetchPeerDesks(fetch, "/agent-manifest.json", window.location.origin)
      .then((desks) => {
        if (cancelled) return;
        setGroups(groupPeers(desks));
        setLoading(false);
        onDesksLoaded?.({
          total: desks.length,
          live: desks.filter((d) => d.live).length,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not load the desk list.",
        );
        setLoading(false);
        onDesksLoaded?.(null);
      });
    const onCleared = () => {
      if (!cancelled) setSelectedUrl(null);
    };
    window.addEventListener(PEER_PICK_CLEARED_EVENT, onCleared);
    // "Show all desks…" in the conversation strip: open every room and
    // bring the floor into view.
    const onShowAll = () => {
      if (cancelled) return;
      setExpanded(new Set(groupsRef.current.map((g) => g.label)));
      document
        .getElementById("desk-floor")
        ?.scrollIntoView({ block: "start" });
    };
    window.addEventListener(SHOW_ALL_DESKS_EVENT, onShowAll);
    return () => {
      cancelled = true;
      window.removeEventListener(PEER_PICK_CLEARED_EVENT, onCleared);
      window.removeEventListener(SHOW_ALL_DESKS_EVENT, onShowAll);
    };
  }, []);

  const handleSelect = (url: string | null) => {
    if (url === null) {
      clearPeerPick();
      setSelectedUrl(null);
      return;
    }
    const peer = groups.flatMap((g) => g.peers).find((p) => p.url === url);
    // Down peers are never offered as buttons, so reaching here with a down
    // peer would mean a stale render — refuse rather than store it.
    if (!peer || !peer.live) return;
    storePeerPick({
      name: peer.name,
      url: peer.url,
      pickedAt: new Date().toISOString(),
    });
    setSelectedUrl(url);
  };

  const handleToggleGroup = (label: string) => {
    setExpanded((prev) => {
      const current =
        prev ?? new Set(groups.length ? [groups[0].label] : []);
      const next = new Set(current);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  return (
    <div id="desk-floor" style={SECTION} aria-labelledby="peer-picker-heading">
      <h3 id="peer-picker-heading" tabIndex={-1} style={HEADING}>
        Desk floor
      </h3>
      <p style={COPY}>
        Pick a desk and your next question goes there — or let the desk decide.
        Only desks that are live right now can be picked.
      </p>
      <div style={SEARCH_WRAP}>
        <label htmlFor="desk-floor-search" style={{ ...COPY, margin: 0 }}>
          Search desks
        </label>
        <input
          id="desk-floor-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search desks…"
          className="vs-input"
          style={{ width: "100%", marginTop: 6 }}
          autoComplete="off"
        />
      </div>
      {!loading && !loadError && allDesks.length > 0 && (
        <>
          <div style={FILTER_ROW} role="group" aria-label="Filter desks by group">
            <button
              type="button"
              aria-pressed={groupFilter === null}
              onClick={() => setGroupFilter(null)}
              style={groupFilter === null ? { ...FILTER_PILL, ...FILTER_PILL_ACTIVE } : FILTER_PILL}
            >
              All<span style={FILTER_COUNT}>({allDesks.length})</span>
            </button>
            {PEER_GROUPS.map((label) => (
              <button
                key={label}
                type="button"
                aria-pressed={groupFilter === label}
                onClick={() => setGroupFilter(groupFilter === label ? null : label)}
                style={groupFilter === label ? { ...FILTER_PILL, ...FILTER_PILL_ACTIVE } : FILTER_PILL}
              >
                {label}
                <span style={FILTER_COUNT}>({groupCounts.get(label) ?? 0})</span>
              </button>
            ))}
          </div>
          {capabilityChips.length > 0 && (
            <>
              <p style={CHIP_LABEL}>What they do</p>
              <div style={FILTER_ROW} role="group" aria-label="Filter desks by capability">
                {capabilityChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={capability === chip.id}
                    onClick={() => setCapability(capability === chip.id ? null : chip.id)}
                    style={capability === chip.id ? { ...FILTER_PILL, ...FILTER_PILL_ACTIVE } : FILTER_PILL}
                  >
                    {chip.label}
                    <span style={FILTER_COUNT}>({chip.count})</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {filterActive && (
            <p style={NOTE}>
              <button
                type="button"
                onClick={clearFilters}
                style={{ background: "none", border: "none", padding: 0, color: "var(--vs-soft-link)", cursor: "pointer", fontSize: "inherit", fontFamily: "inherit" }}
              >
                Clear filters
              </button>
            </p>
          )}
        </>
      )}
      <PeerPickerCards
        groups={filteredGroups}
        selectedUrl={selectedUrl}
        loading={loading}
        loadError={loadError}
        onSelect={handleSelect}
        query={query}
        expandedGroups={expanded}
        onToggleGroup={handleToggleGroup}
        onDesksLoaded={onDesksLoaded}
        emptyNote={filterActive ? "No desks match those filters." : undefined}
      />
    </div>
  );
}
