/** One-off Turso feed reconciliation. KV is source of truth; extra Turso
 * rows are reported, never deleted. DRY-RUN BY DEFAULT — writes nothing.
 *
 * Usage (deploy day, after Turso env is set from JANUARY-ENV-CHECKLIST):
 *   npx tsx scripts/turso-reconcile.ts            # dry-run report only
 *   npx tsx scripts/turso-reconcile.ts --backfill # upsert missing/mismatched
 *
 * Exit 0 only when the report is ok (no missing/extra/mismatched after any
 * backfill); exit 1 otherwise so deploy scripts can gate on it. */
import { runTursoReconcile } from "../lib/server/turso-reconcile";

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== "--backfill");
  if (unknown.length) throw new Error(`unknown args: ${unknown.join(" ")} (only --backfill)`);
  const dryRun = !args.includes("--backfill");
  const report = await runTursoReconcile({ dryRun });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
