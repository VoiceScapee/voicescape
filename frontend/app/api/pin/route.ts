import { NextRequest, NextResponse } from "next/server";
// Server-only: the Pinata JWT must never reach the browser.
import { publishAudioFile, publishImageFile, publishPageJson, publishRefundPromiseDocument, MAX_REFUND_PROMISE_BYTES } from "../../../lib/server/publish.js";
import { defaultAuthPort } from "@/lib/server/townhall/auth";
import { sessionCredentialFrom } from "@/lib/server/townhall/route-auth";
import { agentQuotaKey, requireAgentScopeForUsername } from "@/lib/server/townhall/agent-scope";
import { globalQuotaStore, quotaExceededBody, quotaLimitFromEnv } from "@/lib/server/quota";
import { ipGate } from "@/lib/server/rate-limit";
import {
  AUDIO_KINDS,
  IMAGE_KINDS,
  MAX_AUDIO_BYTES_SAFETY,
  sniffMediaKind,
  validateAudioUpload,
  validateImageUpload,
} from "@/lib/server/media-safety";
import { checkContent, checkPageJson } from "@/lib/server/townhall/content-filter";
import { isValidPage } from "@/lib/schema";
import { getKvStore } from "@/lib/server/store";
import {
  claimPinDedupe,
  lookupPinDedupe,
  releasePinDedupe,
  storePinDedupe,
  waitPinDedupe,
} from "@/lib/server/pin-dedupe";
import { recordClientError } from "@/lib/server/client-errors";

/** Best-effort server-error aggregate for JSON-pin failures. Never throws. */
async function trackPin(code: string): Promise<void> {
  try {
    await recordClientError(getKvStore(), "/api/pin", code, "server", null, Date.now(), {
      action: code,
    });
  } catch {
    /* tracking never blocks the response */
  }
}

export const runtime = "nodejs";

/**
 * Privacy: the upload filename is fully user-controlled and persists in
 * Pinata metadata. Replace it with a neutral name — PII like
 * "john-smith-555-1234.mp3" must never reach storage. Only the safe
 * audio extension is preserved.
 */
function safeAudioFilename(raw: unknown): string {
  const name = typeof raw === "string" ? raw : "";
  const dot = name.lastIndexOf(".");
  let ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (!/^[a-z0-9]{2,5}$/.test(ext)) ext = "bin";
  return `audio-${Date.now()}.${ext}`;
}

/** Same privacy rule for images: neutral name, real extension only. */
const IMAGE_EXT: Record<string, string> = { jpeg: "jpg", png: "png", gif: "gif", webp: "webp" };
function safeImageFilename(kind: string): string {
  return `image-${Date.now()}.${IMAGE_EXT[kind] ?? "bin"}`;
}

/**
 * POST /api/pin — pin to IPFS via Pinata. Two modes:
 *
 * 1. JSON body → pins a Voicescape page document (existing behavior).
 *    Returns { cid, provider }.
 * 2. multipart/form-data with a "file" field → pins a user-uploaded
 *    audio file ("upload your own music") or an image (feed posts, NFT
 *    artwork). The server re-validates MIME + size from the magic bytes.
 *    Returns { cid, provider }.
 */
export async function POST(req: NextRequest) {
  // Per-IP flood bound in front of the per-wallet pin quotas.
  const gated = await ipGate(
    req,
    "pin",
    "IP_RATE_LIMIT_PIN",
    120,
    "too many pin requests from this network — try again later",
  );
  if (gated) return gated;

  // Pinning is a write: require a signed-in wallet session. The credential
  // travels in the x-vs-session header (works for JSON and multipart).
  // Agent tokens are accepted ONLY for JSON page-doc pins scoped to the
  // token's own agent username (enforced below); everything else about
  // this route stays human-only via the fail-closed port default.
  const verified = await defaultAuthPort().verifySession(sessionCredentialFrom(req), {
    allowAgent: true,
  });
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 401 });
  }
  const session = verified.session;

  const contentType = req.headers.get("content-type") ?? "";
  const wallet = session.address.toLowerCase();
  // Agent-token writes count against the agent's own quota bucket — never
  // the human's — so a rogue or buggy agent cannot burn the human's
  // pin allowance (or the operator's Pinata funds).
  const quotaKey = agentQuotaKey(session) ?? wallet;
  const isAgent = agentQuotaKey(session) !== null;

  if (contentType.includes("multipart/form-data")) {
    // Audio/image uploads are human-only in v1: an agent token may only pin its
    // own page document (JSON below). The human can upload the agent's
    // profile audio from their own session.
    if (isAgent) {
      return NextResponse.json(
        { error: "agent tokens can only pin page documents, not audio or image files" },
        { status: 403 },
      );
    }
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart body" }, { status: 400 });
    }
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: 'Expected a "file" field in the multipart body.' },
        { status: 400 },
      );
    }
    // Sniff the real bytes first: the multipart branch serves audio AND
    // images (feed-post composer, NFT artwork). The client-declared
    // Content-Type is never trusted — magic bytes decide the branch, and
    // a disguised executable passes neither check. Bound the read at the
    // audio cap (25 MB) so a huge upload can't fill memory before
    // validation runs.
    if (file.size > MAX_AUDIO_BYTES_SAFETY) {
      return NextResponse.json({ error: "file too large (max 25 MB)" }, { status: 400 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The specific kind ("mp3", "png" …) — the branch is by category.
    const kind = sniffMediaKind(bytes);

    // Per-bucket daily quota, checked after session verify and after the
    // kind is known (a non-media upload burns no quota). Pinning costs
    // real Pinata allowance: fail CLOSED (503) when the quota store is
    // down, so unchecked pinning can never burn the free-tier allowance.
    // Audio: AUDIO_DAILY_QUOTA default 3. Images: IMAGE_DAILY_QUOTA
    // default 10 (own bucket — image pins never eat the audio allowance).
    const consumeQuota = async (bucket: string, limit: number, label: string) => {
      try {
        const q = await globalQuotaStore().consume(bucket, wallet, limit);
        if (q.allowed) return null;
        console.warn(
          `[quota] ${bucket}: wallet ${verified.session.address} hit daily limit ${limit}`,
        );
        return NextResponse.json(
          quotaExceededBody(q, `daily ${label} pin limit reached (${limit}/day)`),
          { status: 429 },
        );
      } catch (e) {
        console.error(`[pin] quota store unreachable: ${e instanceof Error ? e.message : String(e)}`);
        return NextResponse.json(
          { error: "temporarily unavailable — please retry in a moment" },
          { status: 503 },
        );
      }
    };

    try {
      if (AUDIO_KINDS.includes(kind)) {
        const blocked = await consumeQuota("pin:audio", quotaLimitFromEnv("AUDIO_DAILY_QUOTA", 3), "audio");
        if (blocked) return blocked;
        const screen = validateAudioUpload(bytes, file.type);
        if (!screen.ok) {
          return NextResponse.json({ error: screen.reason }, { status: 400 });
        }
        const { cid, provider } = await publishAudioFile(bytes, safeAudioFilename(file.name), file.type);
        return NextResponse.json({ cid, provider });
      }
      if (IMAGE_KINDS.includes(kind)) {
        const blocked = await consumeQuota("pin:image", quotaLimitFromEnv("IMAGE_DAILY_QUOTA", 10), "image");
        if (blocked) return blocked;
        const screen = validateImageUpload(bytes, file.type);
        if (!screen.ok) {
          return NextResponse.json({ error: screen.reason }, { status: 400 });
        }
        // JPEGs ship EXIF-stripped (validateImageUpload.cleaned).
        const mime = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" }[kind as "jpeg" | "png" | "gif" | "webp"];
        const { cid, provider } = await publishImageFile(
          screen.cleaned ?? bytes,
          safeImageFilename(kind),
          mime,
        );
        return NextResponse.json({ cid, provider });
      }
      return NextResponse.json({ error: "file is not an audio or image file" }, { status: 400 });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const pinataDown = message.includes("PINATA_UNAVAILABLE");
      if (pinataDown) {
        console.error("[pin] Pinata unavailable (media): publishing service misconfigured or down");
      }
      const status = pinataDown
        ? 503
        : message.includes("too large") || message.includes("non-audio") || message.includes("non-image")
          ? 400
          : 502;
      // User-facing copy: no env var names, no config URLs. The draft is
      // safe in the builder's local state — the user can retry later.
      const userMessage = pinataDown
        ? "Publishing is temporarily unavailable — your work is saved, please try again later."
        : message;
      return NextResponse.json({ error: userMessage }, { status });
    }
  }

  // Read the raw bytes: the pin-dedupe key is the SHA-256 of exactly
  // what the client sent, so a byte-identical retry hashes identically.
  let rawBody: string;
  let body: unknown;
  try {
    rawBody = await req.text();
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Refund-promise document pin (seller UI): { kind: "refund-promise",
  // document: "<plain text>" }. The seller digests + wallet-signs over
  // exactly these bytes; IPFS serves them unchanged at the gateway URL
  // the declaration carries. Human session only in v1 (the builder
  // flow); same per-wallet pin quota bucket as page JSON.
  if (
    typeof body === "object" &&
    body !== null &&
    (body as { kind?: unknown }).kind === "refund-promise"
  ) {
    if (isAgent) {
      return NextResponse.json(
        { error: "agent tokens can only pin page documents, not refund promises" },
        { status: 403 },
      );
    }
    const document = (body as { document?: unknown }).document;
    if (typeof document !== "string" || !document.trim()) {
      return NextResponse.json({ error: "Refund promise document is empty." }, { status: 400 });
    }
    const bytes = new TextEncoder().encode(document);
    if (bytes.byteLength > MAX_REFUND_PROMISE_BYTES) {
      return NextResponse.json(
        { error: `Refund promise too large (max ${MAX_REFUND_PROMISE_BYTES / 1024} KB).` },
        { status: 413 },
      );
    }
    const screen = checkContent(document, "refund promise");
    if (!screen.allowed) {
      await trackPin("content-blocked");
      return NextResponse.json({ error: screen.reason }, { status: 400 });
    }
    try {
      const pinQ = await globalQuotaStore().consume(
        "pin:json",
        quotaKey,
        quotaLimitFromEnv("PIN_DAILY_QUOTA", 20),
      );
      if (!pinQ.allowed) {
        return NextResponse.json(
          quotaExceededBody(pinQ, "daily pin limit reached"),
          { status: 429 },
        );
      }
    } catch {
      return NextResponse.json(
        { error: "temporarily unavailable — please retry in a moment" },
        { status: 503 },
      );
    }
    try {
      const { cid, provider } = await publishRefundPromiseDocument(bytes);
      return NextResponse.json({ cid, provider, url: `https://gateway.pinata.cloud/ipfs/${cid}` });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const pinataDown = message.includes("PINATA_UNAVAILABLE");
      if (pinataDown) console.error("[pin] Pinata unavailable (refund promise)");
      return NextResponse.json(
        {
          error: pinataDown
            ? "Publishing is temporarily unavailable — your work is saved, please try again later."
            : message,
        },
        { status: pinataDown ? 503 : 502 },
      );
    }
  }

  // Agent scope: the pinned page document must belong to the token's own
  // agent username. Checked before quota so a rejected scope never burns
  // anyone's allowance.
  if (isAgent) {
    const pageUsername =
      typeof body === "object" && body !== null
        ? (body as { username?: unknown }).username
        : undefined;
    const gate = requireAgentScopeForUsername(session, pageUsername);
    if (!gate.ok) {
      await trackPin("scope-rejected");
      return NextResponse.json({ error: gate.error }, { status: gate.status });
    }
  }

  // Validation runs BEFORE quota now: a page the server refuses (PII,
  // invalid schema) never burned allowance in the first place, so it
  // must not spend a unit — and the dedupe lookup below must only ever
  // serve content that passed these gates.
  const piiBlock = checkPageJson(body);
  if (piiBlock) {
    await trackPin("content-blocked");
    return NextResponse.json({ error: piiBlock }, { status: 400 });
  }
  // Schema: a JSON pin is always a Voicescape page document. Reject
  // anything the page renderer would refuse to display — pinning an
  // invalid page mints a permanent, unloadable IPFS object (this bit
  // us on /forge, whose hand-written JSON was missing its theme).
  // User-facing copy: no schema jargon.
  if (!isValidPage(body)) {
    await trackPin("invalid-page");
    return NextResponse.json(
      { error: "This page can't be published because something's missing. Please rebuild it in the builder and try again." },
      { status: 400 },
    );
  }

  // Dedupe: an unchanged draft re-pinned (retry after a timeout,
  // double-click on Publish) sends byte-identical JSON, and Pinata
  // returns the SAME CID for the same bytes — so serve the cached
  // result with no quota spent and no second Pinata call. The cache
  // key is per quota bucket, so a wallet can never read another
  // wallet's (or agent's) pin.
  const kv = getKvStore();
  const cached = await lookupPinDedupe(kv, quotaKey, rawBody);
  if (cached) {
    return NextResponse.json({ ...cached, deduped: true });
  }
  // Exactly one concurrent caller owns the pin (atomic setNx). A loser
  // waits briefly for the winner's result; on timeout it falls through
  // to a normal pin (its own quota unit, same as before this change).
  const claimed = await claimPinDedupe(kv, quotaKey, rawBody);
  if (!claimed) {
    const waited = await waitPinDedupe(kv, quotaKey, rawBody);
    if (waited) {
      return NextResponse.json({ ...waited, deduped: true });
    }
  }

  // JSON pins are cheap per call but the Pinata free allowance is finite:
  // per-wallet daily quota before pinning. PIN_DAILY_QUOTA default 20.
  // Agent tokens draw from their own bucket (quotaKey), never the human's.
  const pinLimit = quotaLimitFromEnv("PIN_DAILY_QUOTA", 20);
  let pinQ;
  try {
    pinQ = await globalQuotaStore().consume("pin:json", quotaKey, pinLimit);
  } catch (e) {
    // Quota store unreachable: fail CLOSED (503).
    console.error(`[pin] quota store unreachable: ${e instanceof Error ? e.message : String(e)}`);
    await releasePinDedupe(kv, quotaKey, rawBody);
    await trackPin("quota-store-down");
    return NextResponse.json(
      { error: "temporarily unavailable — please retry in a moment" },
      { status: 503 },
    );
  }
  if (!pinQ.allowed) {
    console.warn(
      `[quota] pin:json: wallet ${verified.session.address} hit daily limit ${pinLimit}`,
    );
    await releasePinDedupe(kv, quotaKey, rawBody);
    await trackPin("quota-exceeded");
    return NextResponse.json(
      quotaExceededBody(pinQ, `daily page pin limit reached (${pinLimit}/day)`),
      { status: 429 },
    );
  }

  try {
    // Content gates (PII filter + schema) already ran above, before
    // quota and before the dedupe lookup — only validated content pins.
    const { cid, provider } = await publishPageJson(body);
    // Best-effort: a cache failure never fails a pin that succeeded.
    await storePinDedupe(kv, quotaKey, rawBody, { cid, provider });
    return NextResponse.json({ cid, provider });
  } catch (e) {
    await releasePinDedupe(kv, quotaKey, rawBody);
    const message = e instanceof Error ? e.message : String(e);
    const pinataDown = message.includes("PINATA_UNAVAILABLE");
    if (pinataDown) {
      console.error("[pin] Pinata unavailable (page JSON): publishing service misconfigured or down");
    }
    const status = pinataDown
      ? 503
      : message.includes("page JSON too large")
        ? 413
        : 502;
    await trackPin(pinataDown ? "pinata-down" : status === 413 ? "page-too-large" : "pin-failed");
    // User-facing copy: no env var names, no config URLs. The draft is
    // safe in the builder's local state — the user can retry later.
    const userMessage = pinataDown
      ? "Publishing is temporarily unavailable — your work is saved, please try again later."
      : message;
    return NextResponse.json({ error: userMessage }, { status });
  }
}
