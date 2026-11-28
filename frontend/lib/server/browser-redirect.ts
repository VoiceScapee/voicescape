/**
 * Human-readable Town Hall API links.
 *
 * The same URL answers two audiences: machines want JSON, humans opening
 * the link in a browser want the dapp page that shows the same data.
 * Browsers advertise text/html in Accept; API clients (curl's default,
 * fetch from the dapp, MCP tools) ask for application/json — so the
 * Accept header is the one signal that separates them. No new pages:
 * browsers are redirected into the existing dapp UI, machines keep
 * JSON untouched.
 */

/** True when the caller is a browser asking for a human-readable page. */
export function wantsHtmlPage(accept: string | null): boolean {
  return (accept ?? "").toLowerCase().includes("text/html");
}
