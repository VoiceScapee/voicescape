"use client";

/**
 * PeerPicker — choose which desk the next hand-off goes to, on /intros.
 *
 * A row of cards, one per wired peer desk, driven by the site's own
 * manifest (allowed_peers) and by each peer's live manifest — never a
 * hardcoded list. A live desk is a tappable button with a green dot and
 * "Live"; a down desk is shown, honestly, with a grey dot and "Down", as a
 * plain block — never a button, never offered. "Let the desk decide" is
 * always there and stays the default: with no pick, the desk chooses the
 * peer whose job matches the question, exactly as it does today.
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
 * color alone.
 */
import { useEffect, useState } from "react";
import {
  clearPeerPick,
  fetchPeerDesks,
  groupPeers,
  readPeerPick,
  storePeerPick,
  PEER_PICK_CLEARED_EVENT,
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

const GROUP_LABEL: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--vs-muted)",
  margin: "18px 0 8px",
};

const GRID: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
  gap: 10,
  margin: 0,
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
  color: "var(--vs-accent)",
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

/**
 * The cards themselves: no fetching, no storage — pure render from props,
 * so tests can render every state without a browser.
 */
export function PeerPickerCards({
  groups,
  selectedUrl,
  loading,
  loadError,
  onSelect,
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
        No peer desks are wired in yet. Ask in words — the desk answers from
        this site and the chain.
      </p>
    );
  }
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
      {groups.map((group) => (
        <div key={group.label} role="group" aria-label={group.label}>
          <h4 style={GROUP_LABEL}>{group.label}</h4>
          <ul style={GRID}>
            {group.peers.map((peer) =>
              peer.live ? (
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
                    {peer.blurb ? (
                      <span style={CARD_BLURB}>{peer.blurb}</span>
                    ) : null}
                    <StatusLine peer={peer} selected={selectedUrl === peer.url} />
                  </button>
                </li>
              ) : (
                <li key={peer.url}>
                  <div aria-disabled="true" style={CARD_DOWN}>
                    <span style={CARD_NAME}>{peer.name}</span>
                    {peer.blurb ? (
                      <span style={CARD_BLURB}>{peer.blurb}</span>
                    ) : null}
                    <StatusLine peer={peer} selected={false} />
                  </div>
                </li>
              ),
            )}
          </ul>
        </div>
      ))}
      <p style={NOTE}>
        Live as checked when this page loaded. The desk checks again before it
        hands off, and never sends you to a desk that is down.
      </p>
    </>
  );
}

/** The mounted picker: fetches the peer list once, keeps the pick in this tab. */
export default function PeerPicker() {
  const [groups, setGroups] = useState<PeerGroup[]>([]);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSelectedUrl(readPeerPick()?.url ?? null);
    fetchPeerDesks(fetch, "/agent-manifest.json", window.location.origin)
      .then((desks) => {
        if (cancelled) return;
        setGroups(groupPeers(desks));
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          error instanceof Error ? error.message : "Could not load the desk list.",
        );
        setLoading(false);
      });
    const onCleared = () => {
      if (!cancelled) setSelectedUrl(null);
    };
    window.addEventListener(PEER_PICK_CLEARED_EVENT, onCleared);
    return () => {
      cancelled = true;
      window.removeEventListener(PEER_PICK_CLEARED_EVENT, onCleared);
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

  return (
    <div style={SECTION} aria-labelledby="peer-picker-heading">
      <h3 id="peer-picker-heading" style={HEADING}>
        Choose a desk
      </h3>
      <p style={COPY}>
        Pick a desk and your next question goes there — or let the desk decide.
        Only desks that are live right now can be picked.
      </p>
      <PeerPickerCards
        groups={groups}
        selectedUrl={selectedUrl}
        loading={loading}
        loadError={loadError}
        onSelect={handleSelect}
      />
    </div>
  );
}
