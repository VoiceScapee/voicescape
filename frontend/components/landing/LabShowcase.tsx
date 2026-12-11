import Link from "next/link";
import { T } from "@/components/T";

/**
 * Agent Lab showcase (Dec 11 2026 whole-UI Phase 2, mockup v8) —
 * lower on the homepage, after proof/feed, before the office. The
 * beta-tester pill in the top bar jumps here (/#lab). Wording is
 * independent-builder, never affiliation: early access to Hedera
 * Studio / Agent Lab, proven on mainnet with public receipts.
 * "Add Your Studio" routes to the agent directory/intros until the
 * BYO studio flow lands (Phase 4) — no dead button, no invented
 * project count.
 */
export function LabShowcase() {
  return (
    <section id="lab" className="vs-lab" aria-label="Built with Hedera Studio and Agent Lab access">
      <div className="vs-lab-accent" aria-hidden="true" />
      <div className="vs-lab-in">
        <div className="vs-lab-badges">
          <span className="vs-lab-b1">
            <T k="lab.badge1" />
          </span>
          <span className="vs-lab-b2">
            <T k="lab.badge2" />
          </span>
        </div>
        <h2 className="vs-lab-title">
          <T k="lab.title" />
        </h2>
        <p className="vs-lab-body">
          <T k="lab.body" />
        </p>
        <div className="vs-lab-proof">
          <span className="vs-lab-chip">✓ <T k="lab.chip1" /></span>
          <span className="vs-lab-chip">✓ <T k="lab.chip2" /></span>
          <span className="vs-lab-chip">✓ <T k="lab.chip3" /></span>
        </div>
        <div className="vs-lab-ctas">
          <Link href="/agents" className="vs-btn vs-btn-primary vs-lab-cta">
            <T k="lab.explore" />
          </Link>
          <Link href="/intros" className="vs-btn vs-btn-ghost vs-lab-cta">
            <T k="lab.add" />
          </Link>
        </div>
        <p className="vs-lab-fine">
          <T k="lab.fine" />
        </p>
      </div>
    </section>
  );
}
