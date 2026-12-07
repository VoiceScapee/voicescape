// remote.js — the RemoteNetworkLoader intrinsic: fetch a peer origin's published
// agent network (manifest + HOCON + coded-tool bundle) and make it runnable
// locally. This is the "fetch-and-run-locally" cross-origin composition model:
// there is no agent server — the caller's browser runs the peer's published files.
//
// [Voicescape edit, Dec 7 2026: peer fetches time out. Both fetch helpers used to
// be plain `await fetch(url)` with no timeout, so a hung peer connection never
// resolved — the desk sat on "Contacting …" for five minutes with no answer, no
// error and no receipt (take-2 recording, Dec 7: P3→Atlas and hackathon→Deadline
// Desk both stalled). Every peer fetch now aborts after REMOTE_FETCH_TIMEOUT_MS
// and throws a PEER_FETCH_TIMEOUT error, which the runner surfaces to the model
// as a plain tool error ("Error from tool …: Peer didn't answer in 15 seconds
// (GET …)") so the desk answers the visitor plainly and records a receipt with
// outcome "failed" instead of hanging. See README.]

// How long a peer fetch may take before it fails cleanly. 15s matches the
// runtime's own fetch patterns in this directory — AbortSignal.timeout(15000)
// in form-actions.js (pageDocument), the sandbox coded-tool default (15000) and
// the action-transport non-execute timeout (15000) — and healthy peer fetches
// measured ~1.1–1.3s on Dec 7, so 15s is ~10x headroom for a slow network. It
// also sits inside the desk A2A route's 25s cold-start budget, so a timed-out
// hand-off fails cleanly before the outer budget is hit.
export const REMOTE_FETCH_TIMEOUT_MS = 15000;

function formatTimeout(ms) {
  return ms >= 1000 ? `${ms / 1000} seconds` : `${ms} milliseconds`;
}

function peerTimeoutError(url, timeoutMs) {
  const error = new Error(`Peer didn't answer in ${formatTimeout(timeoutMs)} (GET ${url})`);
  error.code = "PEER_FETCH_TIMEOUT";
  error.url = url;
  return error;
}

// Run one peer fetch step with the timeout. The timer covers headers AND body:
// aborting the controller errors a pending resp.json()/resp.text() too, so a
// peer that sends headers and then stalls the body fails the same clean way.
// The race rejects with the plain timeout error even if the underlying fetch
// ignores the abort signal, so a hung connection can never stall the desk.
async function withPeerTimeout(url, timeoutMs, step) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(peerTimeoutError(url, timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([step(controller.signal), timeout]);
  } catch (err) {
    // A fetch that honours the abort rejects with AbortError at the same moment
    // the timer fires; normalise it to the same plain timeout error.
    if (err?.name === "AbortError" || err?.name === "TimeoutError") {
      throw peerTimeoutError(url, timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchManifest(originUrl, { timeoutMs = REMOTE_FETCH_TIMEOUT_MS } = {}) {
  const base = originUrl.replace(/\/$/, "");
  const url = `${base}/agent-manifest.json`;
  const manifest = await withPeerTimeout(url, timeoutMs, async (signal) => {
    const resp = await fetch(url, { signal });
    if (!resp.ok) throw new Error(`manifest fetch ${resp.status} for ${url}`);
    return resp.json();
  });
  return { manifest, base, url };
}

export async function fetchText(url, { timeoutMs = REMOTE_FETCH_TIMEOUT_MS } = {}) {
  return withPeerTimeout(url, timeoutMs, async (signal) => {
    const resp = await fetch(url, { signal });
    if (!resp.ok) throw new Error(`fetch ${resp.status} for ${url}`);
    return resp.text();
  });
}

// Resolve a relative path against an origin base.
export function resolveUrl(base, path) {
  if (/^https?:\/\//i.test(path)) return path;
  return base.replace(/\/$/, "") + (path.startsWith("/") ? path : "/" + path);
}

// Caches compiled peer sessions and enforces cycle + depth limits across hops.
export class RemoteRegistry {
  constructor({ maxDepth = 5, trace } = {}) {
    this.maxDepth = maxDepth;
    this.trace = trace;
    this.cache = new Map(); // key: `${origin}::${agentName}` -> Session
  }

  cacheKey(origin, agentName) {
    return `${origin}::${agentName}`;
  }

  get(origin, agentName) {
    return this.cache.get(this.cacheKey(origin, agentName));
  }

  set(origin, agentName, session) {
    this.cache.set(this.cacheKey(origin, agentName), session);
  }

  checkCycle(chain, origin, agentName) {
    const key = this.cacheKey(origin, agentName);
    if (chain.includes(key)) {
      const error = new Error(`composition cycle detected: ${[...chain, key].join(" -> ")}`);
      error.code = "COMPOSITION_CYCLE";
      throw error;
    }
    if (chain.length >= this.maxDepth) {
      const error = new Error(`composition depth limit (${this.maxDepth}) exceeded`);
      error.code = "COMPOSITION_DEPTH";
      throw error;
    }
  }
}
