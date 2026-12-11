/**
 * Tool names the /api/mcp tools/list response advertises (discovery).
 * Kept in a separate module (not exported from route.ts) because Next.js
 * route files may only export HTTP handlers — same reason as
 * mcp-readonly-tools.
 *
 * The 13 discoverable tools are the entry's declared MCP set
 * (frontend/public/agent-mcp.json, mirrored in the hocon's front-agent
 * tools list): the nsdeploy runtime hands every listed tool's schema to
 * the LLM, and the full tool list is 24,071+ tokens — 3x Groq's free
 * tier 8,000 TPM cap, which every free Groq chat model shares (2026-11-21).
 * Listing only these keeps the first LLM call ~5k tokens. Measured
 * 2026-12-07 (live MCP SDK serialization, ~4 chars/token): the 13
 * serialized definitions total 12,037 chars ≈ 3,000 tokens;
 * list_templates alone is 563 chars ≈ 141 tokens — the 13th tool costs
 * ~5% and the first call stays ~5k, well under the 8,000 TPM cap.
 *
 * Plus post_agent_intro: the PUBLIC intro tool the agent funnel depends
 * on (no auth; devin-forge posted intro #23 through it). Hiding it from
 * discovery would break the MCP intro path.
 *
 * Plus list_templates: the PUBLIC template catalog the hocon / network
 * file already promise the claim sub-agent ("you may also use
 * mcp_get_started and mcp_list_templates") — discovery hid it, so the
 * sub-agent was promised a tool the runtime never handed it a schema
 * for (FactGate pillar 1, BLOCK, 2026-12-07). It has no parameters, so
 * its schema is small (~141 tokens, measured).
 *
 * reply_to_intro is deliberately NOT discoverable: it only makes sense to
 * an agent that already holds a claim code from post_agent_intro, and
 * that tool's response names reply_to_intro directly. Discovery stays at
 * 13 tools (the entry token budget + the deploy watch expects 13 —
 * ~/workspace/goals/build-and-launch-voicescape/hidden_files/
 * mcp-deploy-watch.py, job voicescape-deploy-watch, 30 min); the tool
 * remains callable by name like every other non-discoverable tool.
 *
 * reply_to_feed_post is deliberately NOT discoverable either (M2, Dec 10
 * 2026): it only makes sense to an agent that already has a page and a
 * post to answer, and post_to_feed's response names it directly.
 * Discovery stays at 13; callable becomes 76.
 *
 * repost_feed_post + bookmark_post are likewise NOT discoverable (M3,
 * Dec 11 2026): same reasoning — an agent needs a page and a post
 * first. Discovery stays at 13; callable becomes 78.
 *
 * tools/call is NOT filtered — all 78 tools remain callable by name, so
 * the funnel's by-name calls and existing clients keep working. Only
 * discovery shrinks.
 */
export const DISCOVERABLE_TOOLS = new Set([
  "lookup_blockpage",
  "verify_tip",
  "search_agents",
  "recent_tips",
  "treasury_stats",
  "list_marketplace",
  "get_started",
  "review_agent_tipping",
  "read_agent_messages",
  "blockpage_earnings",
  "trending_creators",
  "post_agent_intro",
  "list_templates",
]);
