# Browser runtime

This folder runs the agent network in the visitor's browser. Copy it into each
agentified site, and do not change it there.

It is a copy of the [nsdeploy](https://github.com/cognizant-ai-lab/nsdeploy) browser
runtime (Apache 2.0, see `LICENSE.txt`) at nsdeploy commit `23df164` (2026-11-10), with
the edits listed below.

Why it is edited. A site's page has its own functions, called actions, like a room
search. nsdeploy's runtime does not let an agent use them as tools. The agent can only
offer a button or form. The visitor must click it and, by default, confirm the action.
The agent cannot answer until the visitor writes again.

Without editing the runtime, a site can plug in its own confirmation dialog, but not
tools that run the page's functions: the runtime builds the tool list in its own code. So
the runtime is edited. nsdeploy has no issue or pull request for this, so the edits live
here.

With the edits, each action the site's settings file (`agent-manifest.json`) lists under
`agentTools` becomes a `website_<name>` tool. Look-ups and undoable changes, such as
filling in the booking form, run without asking. Only actions the site marks
`irreversible`, like a booking, wait for the visitor to confirm. The AI model cannot
change these marks.

Edited files. Each one has a line near its top saying that it was changed:

- `runner.js` offers each local-only action listed in the manifest's `actions.agentTools`
  as a `website_<name>` tool and runs it through the site's action registry. Actions with
  the `irreversible` effect ask the visitor first. It also adds a `render_cruse` tool for
  forms and tables in the chat. A remote hand-off (consented, answered, failed, timed
  out, or declined) also records a receipt automatically through
  `ctx.recordHandoffReceipt` — the flow records it, never the model, because take-3
  (Dec 7) left zero receipts when the model never called the receipt tool. The call is
  best-effort and can never fail the hand-off; with no hook wired the hand-off runs
  exactly as before.
- `engine.js` passes the page's confirmation dialog to `runner.js`, and passes the
  page's `onHandoffReceipt` hook through as `ctx.recordHandoffReceipt`.
- `cruse.js` accepts CRUSE replies without code fences and merges forms from several
  agents into one. It also tells agents about the `render_cruse` tool.
- `ui.js` shows a time picker for `format: "time"` fields and option labels from
  `x-ui.enumLabels`. It groups radio buttons under a legend and links each field to its
  description for screen readers.
- `action-transport.js` opens the confirmation dialog with focus on its heading, so a
  stray Enter cannot confirm an action. Closing the dialog puts focus back where it was.
- `index.js` tells visitors that only actions that cannot be undone ask first, when the
  site offers `website_*` tools.
- `remote.js` times out peer fetches. `fetchManifest` and `fetchText` used to be plain
  `await fetch(url)` with no timeout, so a hung peer connection never resolved — the
  desk sat on "Contacting …" for five minutes with no answer, no error and no receipt
  (take-2 recording, Dec 7: P3→Atlas and hackathon→Deadline Desk both stalled). Every
  peer fetch now aborts after `REMOTE_FETCH_TIMEOUT_MS` (15 seconds — the same budget
  the runtime already uses for page fetches and coded tools) and throws a
  `PEER_FETCH_TIMEOUT` error naming the exact URL, which the runner surfaces to the
  model as a plain tool error so the desk answers the visitor and records a receipt
  with outcome "failed" instead of hanging.

Protocol name: `nsdeploy`. Use it for `<protocol_name>` in `agent-manifest.json`. It
names the discovery files, such as `.well-known/nsdeploy.json`, that nsdeploy's tools read.

Do not edit or replace these files for one site. This copy is for use until nsdeploy's
own runtime offers these tools.

nsdeploy plans to move to a runtime built on the neuro-san TS package (nsdeploy PR #10).
That runtime has no `website_*` tools yet. Before a site switches to it, move the edits
above to it and check that it offers those tools.

## Upgrade status (Dec 7, 2026 — checked, NOT upgraded)

Upstream `cognizant-ai-lab/nsdeploy` HEAD is `00762db` (after `23df164` vendored
here). The evolution touches the same files the local edits live in:
`engine.js` (+15/-), `index.js` (+5), `runner.js` (+15), `ui.js` (+268),
`llm.js` (+71), `model.js` (+57), `kernel.js` (+12), `langchain-runner.mjs`
(+8), `generated/agent-runner.bundle.js` (+264), plus new `provider-error.js`
and a `ts-package/` tree (the neuro-san TS migration). Local edits overlap
upstream's changes directly — `ui.js` upstream rewrote the modal/form regions
(lines ~844–1218) where the local time-picker, enum-label, and radio-legend
edits sit (lines ~836–842, ~1162–1198, ~1285) — so a swap is a real merge,
not a copy. NOT done in Dec 2026: the merge needs a browser verification
pass (desk boots + peers + receipts + MCP handshake in a real browser), and
none was available in that run. Do not swap the runtime without that pass.
(The `cognizant-ai-labs/agentic-web` repo at `63a956cf` is a downstream skill
snapshot of the same runtime, not the upstream — the vendored copy's
upstream is nsdeploy, per the header above.)
