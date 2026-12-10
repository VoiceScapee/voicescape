/**
 * AER-1 canonical JSON (draft-zambo-aer1-26 §3.1 / §7.1).
 *
 * The canonical form used for every digest in this module:
 *   - member names sorted by Unicode code point at every object level,
 *   - no whitespace outside strings,
 *   - string escaping exactly as Python's json.dumps(ensure_ascii=True):
 *     `"` and `\` escaped; U+0008/09/0A/0C/0D as \b \t \n \f \r; every
 *     other code point outside U+0020–U+007E (including U+007F DELETE)
 *     as \uXXXX lowercase hex, with a surrogate pair above U+FFFF.
 *   - no Unicode normalization, ever (§4: normalization breaks the
 *     commitment like any other transformation).
 *
 * Pure (string ops + node:crypto only): shared by the receipt minter,
 * the desk-receipt source hashes, and the tests. No browser or network
 * APIs.
 */

import { createHash } from "node:crypto";

/**
 * Compare two strings by Unicode code point — NOT by UTF-16 code unit.
 * JS's default string sort compares UTF-16 code units, which orders an
 * astral character (lead surrogate 0xD800) before a BMP character in
 * U+E000–U+FFFF, while code-point order puts the BMP character first.
 * Member names in our payloads are ASCII, so the two orders agree
 * there — but the comparator is correct by construction, not by luck.
 */
export function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const na = ia.next();
    const nb = ib.next();
    if (na.done && nb.done) return 0;
    if (na.done) return -1;
    if (nb.done) return 1;
    const ca = na.value.codePointAt(0) ?? 0;
    const cb = nb.value.codePointAt(0) ?? 0;
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
}

/** Escape one string per §7.1 (Python json.dumps ensure_ascii=True). */
export function escapeJsonString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (cp === 0x08) out += "\\b";
    else if (cp === 0x09) out += "\\t";
    else if (cp === 0x0a) out += "\\n";
    else if (cp === 0x0c) out += "\\f";
    else if (cp === 0x0d) out += "\\r";
    else if (cp < 0x20 || cp > 0x7e) {
      if (cp > 0xffff) {
        // Surrogate pair, each half as \uXXXX lowercase hex.
        const v = cp - 0x10000;
        const hi = 0xd800 + (v >> 10);
        const lo = 0xdc00 + (v & 0x3ff);
        out += "\\u" + hi.toString(16).padStart(4, "0");
        out += "\\u" + lo.toString(16).padStart(4, "0");
      } else {
        out += "\\u" + cp.toString(16).padStart(4, "0");
      }
    } else {
      out += ch;
    }
  }
  return out + '"';
}

export type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

/**
 * Canonical JSON of a value: objects with member names sorted by
 * Unicode code point at every level, no whitespace outside strings,
 * §7.1 string escaping. Numbers must be finite integers (our committed
 * payloads carry amounts as strings, never floats — a float has no
 * canonical integer form and would make two honest implementations
 * diverge). Throws on undefined, non-finite numbers, or non-integer
 * numbers rather than emitting a guess.
 */
export function canonicalJson(value: CanonicalValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error("canonicalJson: numbers must be finite integers");
    }
    return String(value);
  }
  if (typeof value === "string") return escapeJsonString(value);
  if (Array.isArray(value)) {
    return "[" + value.map((v) => canonicalJson(v)).join(",") + "]";
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).sort(compareCodePoints);
    const parts: string[] = [];
    for (const k of keys) {
      const v = (value as { [key: string]: CanonicalValue })[k];
      if (v === undefined) throw new Error("canonicalJson: undefined member value");
      parts.push(escapeJsonString(k) + ":" + canonicalJson(v));
    }
    return "{" + parts.join(",") + "}";
  }
  throw new Error("canonicalJson: unsupported value");
}

/** SHA-256 hex (lowercase) of UTF-8 bytes or raw bytes. */
export function sha256Hex(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  return createHash("sha256").update(bytes).digest("hex");
}

/** `"sha256:"` + lowercase hex digest — the digest-string form of §3. */
export function sha256Digest(data: string | Uint8Array): string {
  return `sha256:${sha256Hex(data)}`;
}

/**
 * Canonical base64 (RFC 4648, standard padding, zero pad bits) of raw
 * bytes — the spelling §4 requires for canonical_bytes. Buffer's
 * base64 output is the canonical spelling.
 */
export function base64Canonical(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}
