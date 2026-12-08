/**
 * Peer picker: which desk the visitor wants the next hand-off to go to.
 *
 * The picker on /intros is data-driven, not a hardcoded list: it reads the
 * wired peers from /agent-manifest.json (linking.imports, minus this site
 * itself) and fetches each peer's own manifest for its name, its one-line
 * description, and whether it is live right now. Adding a peer to the
 * manifest adds its card; removing one removes it. No peer is ever
 * invented here: a card's name and blurb come from the peer's published
 * manifest, and a peer whose manifest does not answer is shown as down.
 *
 * The source is linking.imports, not allowed_peers: allowed_peers carries
 * origins (73 peer origins + this site), and most peers live at a path
 * under their origin — nanda-seal under cocvn157.github.io, trustdesk
 * under ghea12.github.io — where the origin root has no manifest at all
 * (404). Each import's url is the agent's address (peer base plus the
 * network name as its last segment), so the picker strips that segment
 * (peerBaseForImport) and fetches the same manifest the desk's own
 * liveness check reads — PEER_MANIFESTS carries the same peer base — and
 * the pick it stores is the same URL the desk validates it against.
 *
 * The pick itself is tab-scoped, like the hand-off receipts: it lives in
 * sessionStorage and never leaves this browser. The desk's model tools read
 * it through website_check_peer_status (see public/site-actions.js, which
 * keeps the storage key and event names below in step with this file), and
 * recording a hand-off receipt uses the pick up, so the picker resets to
 * "let the desk decide" after the hand-off it applied to.
 */

/** Storage key for the visitor's pick. Keep in step with public/site-actions.js. */
export const PEER_PICK_KEY = "voicescape-peer-pick";

/** Dispatched on window when the pick is cleared (for example after a receipt). */
export const PEER_PICK_CLEARED_EVENT = "voicescape:peer-pick-cleared";

/** Dispatched on window when the visitor stores a new pick. */
export const PEER_PICK_CHANGED_EVENT = "voicescape:peer-pick-changed";

/**
 * Dispatched on window when the visitor asks to see every desk at once —
 * the "Show all desks…" row in the help desk's conversation strip
 * (public/runtime/ui.js renderANodes). The desk floor listens and opens
 * every group room. Keep the string in step with ui.js.
 */
export const SHOW_ALL_DESKS_EVENT = "voicescape:show-all-desks";

/** One wired peer desk, with its liveness as checked just now. */
export type PeerDesk = {
  name: string;
  url: string;
  blurb: string;
  group: string;
  live: boolean;
  status: number | "unreachable";
  /** First network's tags, as published (drives the capability chips). */
  tags: string[];
};

/** The visitor's pick: the desk the next hand-off should go to. */
export type PeerPick = {
  name: string;
  url: string;
  pickedAt: string;
};

/**
 * Group labels, in display order. Groups are derived from what each peer
 * publishes about itself (see groupForPeer), so a new peer lands in a group
 * without anyone editing this file.
 */
export const PEER_GROUPS = [
  "Verifiers & checkers",
  "Help desks",
  "Money & work",
  "Peer desks",
] as const;

export type PeerGroup = (typeof PEER_GROUPS)[number];

/** The peer manifest shape the picker reads (only the fields it uses). */
export type PeerManifest = {
  brand?: unknown;
  networks?: Array<{
    name?: unknown;
    description?: unknown;
    tags?: unknown;
  }>;
};

/** How long a peer manifest fetch may take before the peer counts as down. */
export const PEER_MANIFEST_TIMEOUT_MS = 10_000;

/** A card blurb is at most this long; longer descriptions cut at a word. */
export const PEER_BLURB_MAX = 140;

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstNetwork(manifest: PeerManifest) {
  const networks = Array.isArray(manifest.networks) ? manifest.networks : [];
  return networks[0] ?? null;
}

/** The peer's display name: its brand, else its first network, else its slug/host. */
export function peerName(manifest: PeerManifest, url: string): string {
  const brand = asText(manifest.brand);
  if (brand) return brand;
  const networkName = asText(firstNetwork(manifest)?.name);
  if (networkName) return networkName;
  return peerFallbackName(url);
}

/**
 * The peer's display name when its manifest does not answer: the last path
 * segment of its URL (its published slug, e.g. "nanda-seal"), else its host.
 * Several peers can share one host, so the host alone would name them all
 * the same — the slug is the peer's own path.
 */
export function peerFallbackName(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length > 0) return segments[segments.length - 1];
    return parsed.host;
  } catch {
    return url;
  }
}

/** The peer's one-line blurb: its first network's description, cut to 140 chars. */
export function peerBlurb(manifest: PeerManifest): string {
  const description = asText(firstNetwork(manifest)?.description);
  if (!description) return "";
  if (description.length <= PEER_BLURB_MAX) return description;
  const cut = description.slice(0, PEER_BLURB_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Which group a peer belongs in, from what it publishes about itself:
 * directory / conformance / trust tags mark a verifier; payment, x402,
 * bounty, or job tags mark money and work; a "desk" in its brand or network
 * name marks a help desk; anything else is a peer desk. No peer is named
 * here — a new peer groups itself by its own tags and name.
 */
export function groupForPeer(manifest: PeerManifest): PeerGroup {
  const tags = (firstNetwork(manifest)?.tags ?? []) as unknown[];
  const tagText = tags
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.toLowerCase());
  const hasTag = (...wanted: string[]) =>
    wanted.some((w) => tagText.some((t) => t.includes(w)));
  if (hasTag("director", "registry", "conformance", "trust")) {
    return "Verifiers & checkers";
  }
  if (hasTag("x402", "payment", "bounty", "job")) {
    return "Money & work";
  }
  const nameText = `${asText(manifest.brand)} ${asText(firstNetwork(manifest)?.name)}`.toLowerCase();
  if (nameText.includes("desk")) {
    return "Help desks";
  }
  return "Peer desks";
}

/**
 * Capability buckets for the picker's chip filter. A chip renders only
 * for a bucket with ≥2 LIVE peers (see countCapabilityBuckets) — a chip
 * for a bucket with one peer, or zero, is never added. Matching is a
 * plain substring over each tag squashed to lowercase alphanumerics, so
 * "web3-security" matches the "web3" stem and "sly-data" matches "data";
 * the buckets are filters, not a classification claim. Live tag sample
 * (Dec 7 2026, all 79 manifests): Audits & verification 19, Travel &
 * civic guides 8, Data & code 4, On-chain checks 2 — all four ship.
 */
export type CapabilityBucketId = "audits" | "travel" | "data" | "onchain";

export const CAPABILITY_BUCKETS: Array<{
  id: CapabilityBucketId;
  label: string;
  stems: string[];
}> = [
  {
    id: "audits",
    label: "Audits & verification",
    stems: ["audit", "verif", "conform", "trust", "check", "review"],
  },
  {
    id: "travel",
    label: "Travel & civic guides",
    stems: [
      "travel",
      "civic",
      "guide",
      "tour",
      "city",
      "permit",
      "bank",
      "insurance",
      "hotel",
      "aviation",
      "passenger",
    ],
  },
  {
    id: "data",
    label: "Data & code",
    stems: [
      "data",
      "code",
      "developer",
      "dev",
      "api",
      "research",
      "summar",
      "dataset",
      "github",
    ],
  },
  {
    id: "onchain",
    label: "On-chain checks",
    stems: ["onchain", "hedera", "blockchain", "crypto", "token", "wallet", "web3"],
  },
];

/** Squash a tag to lowercase alphanumerics for substring matching. */
function squashTag(tag: string): string {
  return tag.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Which capability buckets a peer's published tags match. */
export function capabilityBucketsForTags(tags: unknown): CapabilityBucketId[] {
  if (!Array.isArray(tags)) return [];
  const squashed = tags
    .filter((t): t is string => typeof t === "string")
    .map(squashTag);
  if (squashed.length === 0) return [];
  return CAPABILITY_BUCKETS.filter((bucket) =>
    bucket.stems.some((stem) => squashed.some((t) => t.includes(stem))),
  ).map((bucket) => bucket.id);
}

/**
 * Capability chips for the picker, from the live desks just fetched:
 * one entry per bucket with ≥2 LIVE peers, with its live count. Buckets
 * below the threshold are left out entirely — never rendered as a chip
 * that filters to one peer or to an empty list.
 */
export function countCapabilityBuckets(
  desks: PeerDesk[],
): Array<{ id: CapabilityBucketId; label: string; count: number }> {
  const counts = new Map<CapabilityBucketId, number>();
  for (const desk of desks) {
    if (!desk.live) continue;
    for (const id of capabilityBucketsForTags(desk.tags)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return CAPABILITY_BUCKETS.filter((b) => (counts.get(b.id) ?? 0) >= 2).map(
    (b) => ({ id: b.id, label: b.label, count: counts.get(b.id) ?? 0 }),
  );
}

/** Order index for a group label, so groups render in PEER_GROUPS order. */
export function groupOrder(group: string): number {
  const index = (PEER_GROUPS as readonly string[]).indexOf(group);
  return index === -1 ? PEER_GROUPS.length : index;
}

/** Group a peer list by group label, groups in display order, peers in list order. */
export function groupPeers(peers: PeerDesk[]): Array<{ label: string; peers: PeerDesk[] }> {
  const byLabel = new Map<string, PeerDesk[]>();
  for (const peer of peers) {
    const list = byLabel.get(peer.group) ?? [];
    list.push(peer);
    byLabel.set(peer.group, list);
  }
  return [...byLabel.entries()]
    .sort((a, b) => groupOrder(a[0]) - groupOrder(b[0]))
    .map(([label, list]) => ({ label, peers: list }));
}

/**
 * Narrow a peer list by a search query (desk-floor search). Matches the
 * peer's name or blurb, case-insensitive, substring — no ranking, no
 * re-ordering: the list order never changes, non-matches just drop out.
 * An empty query returns the list unchanged.
 */
export function filterPeersByQuery(peers: PeerDesk[], query: string): PeerDesk[] {
  const q = query.trim().toLowerCase();
  if (!q) return peers;
  return peers.filter(
    (p) =>
      p.name.toLowerCase().includes(q) || p.blurb.toLowerCase().includes(q),
  );
}

function peerOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The peer's base URL from a linking.import entry.
 *
 * An import's url is the AGENT's address — the peer base plus one last
 * segment, the network name (e.g. ".../deadline-desk-agent.pages.dev" +
 * "/deadline_desk"). The agent manifest lives at the peer base, not under
 * the agent address (".../deadline_desk/agent-manifest.json" is a 404),
 * so the network segment comes off. When the url does not end with its
 * network name, it is used as-is — a future import whose url is already
 * the peer base still works.
 */
export function peerBaseForImport(entry: {
  url: string;
  network?: string;
}): string {
  const url = entry.url.replace(/\/$/, "");
  const network = typeof entry.network === "string" ? entry.network : "";
  if (network && url.endsWith(`/${network}`)) {
    return url.slice(0, url.length - network.length - 1);
  }
  return url;
}

async function fetchPeerManifest(
  fetcher: typeof fetch,
  url: string,
): Promise<PeerDesk> {
  // url is the peer's base URL (its manifest lives under it), not an
  // origin: most peers sit at a path (nanda-seal, trustdesk), and the
  // origin root above them has no manifest.
  const manifestUrl = `${url.replace(/\/$/, "")}/agent-manifest.json`;
  try {
    const res = await fetcher(manifestUrl, {
      signal: AbortSignal.timeout(PEER_MANIFEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        name: peerName({}, url),
        url,
        blurb: "",
        group: "Peer desks",
        live: false,
        status: res.status,
        tags: [],
      };
    }
    const body = (await res.json()) as PeerManifest;
    const networks = Array.isArray(body?.networks) ? body.networks : [];
    const live = networks.length > 0;
    const tags = ((firstNetwork(body)?.tags ?? []) as unknown[]).filter(
      (t): t is string => typeof t === "string",
    );
    return {
      name: peerName(body, url),
      url,
      blurb: live ? peerBlurb(body) : "",
      group: groupForPeer(body),
      live,
      status: res.status,
      tags,
    };
  } catch {
    return {
      name: peerName({}, url),
      url,
      blurb: "",
      group: "Peer desks",
      live: false,
      status: "unreachable",
      tags: [],
    };
  }
}

/**
 * Fetch the wired peers and their liveness right now.
 *
 * Reads linking.imports from the site's own manifest: the exact agent URLs
 * the desk wires (79 today), minus this site itself (Voicescape is not a
 * pickable peer). Each import's url is the agent's address — the peer base
 * plus the network name as its last segment — so the manifest is fetched
 * from the peer base (peerBaseForImport), never from the agent address
 * (404) and never from the origin root (also 404 for a subpath peer).
 * allowed_peers cannot be the source: it carries origins, and most peers
 * live at a path under their origin where the origin root has no manifest
 * (404) — fetching the origin would report a live peer as down, and a
 * pick stored as an origin URL would never validate against the desk's
 * peer list. Each import's manifest is fetched in parallel,
 * like website_check_peer_status, so one slow peer does not hold up the
 * list: live only on 200 with a networks list, exactly the rule
 * website_check_peer_status uses. A peer whose manifest does not answer
 * is returned as down, never thrown — a down peer is a fact for the
 * picker to show, not a failure of the list.
 *
 * @throws when the site's own manifest cannot be read at all — then there
 * is no peer list to show, and the caller says so plainly.
 */
export async function fetchPeerDesks(
  fetcher: typeof fetch,
  manifestUrl: string,
  selfOrigin: string,
): Promise<PeerDesk[]> {
  const res = await fetcher(manifestUrl, {
    signal: AbortSignal.timeout(PEER_MANIFEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Could not read the peer list: HTTP ${res.status}.`);
  }
  const manifest = (await res.json()) as {
    linking?: { imports?: unknown };
  };
  const imports = Array.isArray(manifest.linking?.imports)
    ? manifest.linking.imports
    : [];
  const urls = imports
    .map((entry) =>
      entry && typeof entry === "object"
        ? entry as { url?: unknown; network?: unknown }
        : undefined,
    )
    .filter(
      (e): e is { url: string; network?: string } =>
        !!e && typeof e.url === "string",
    )
    .map((entry) => peerBaseForImport(entry))
    .filter((u) => peerOrigin(u) !== null && peerOrigin(u) !== selfOrigin);
  const desks = await Promise.all(
    urls.map((url) => fetchPeerManifest(fetcher, url)),
  );
  return desks;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function dispatchPickEvent(type: string): void {
  try {
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent(type));
    }
  } catch {
    // Events are best-effort: the stored pick is the source of truth.
  }
}

/** The visitor's current pick, or null when the desk should decide. */
export function readPeerPick(): PeerPick | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(PEER_PICK_KEY);
    if (!raw) return null;
    const pick = JSON.parse(raw) as Partial<PeerPick>;
    if (typeof pick.name !== "string" || typeof pick.url !== "string") return null;
    return { name: pick.name, url: pick.url, pickedAt: typeof pick.pickedAt === "string" ? pick.pickedAt : "" };
  } catch {
    return null;
  }
}

/** Store the visitor's pick for the next hand-off. */
export function storePeerPick(pick: PeerPick): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(PEER_PICK_KEY, JSON.stringify(pick));
  } catch {
    return;
  }
  dispatchPickEvent(PEER_PICK_CHANGED_EVENT);
}

/** Clear the pick (the desk decides again) and tell the picker to reset. */
export function clearPeerPick(): void {
  const store = storage();
  if (store) {
    try {
      store.removeItem(PEER_PICK_KEY);
    } catch {
      // Best-effort: the pick is gone from the caller's point of view.
    }
  }
  dispatchPickEvent(PEER_PICK_CLEARED_EVENT);
}
