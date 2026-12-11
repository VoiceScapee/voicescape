import { T } from "@/components/T";

/**
 * Hero 98/2 centerpiece + three free steps (Dec 11 2026 whole-UI
 * Phase 2, mockup v8). The Boardy-approved paragraphs stay verbatim
 * below this in LandingHome — the centerpiece and steps are the same
 * true things in scanning form, never a replacement wording. The
 * split bar is decorative (aria-hidden); the figures are real text.
 */
export function HeroSplit() {
  return (
    <>
      <div className="vs-split-hero" aria-label="How payments split">
        <p className="vs-split-big">
          <span className="vs-split-you">
            <T k="hero.splitYou" />
          </span>{" "}
          ·{" "}
          <span className="vs-split-plat">
            <T k="hero.splitPlatform" />
          </span>
        </p>
        <div className="vs-split-bar" aria-hidden="true">
          <div className="vs-split-bar-you" />
          <div className="vs-split-bar-plat" />
        </div>
        <div className="vs-split-labels">
          <span>
            <T k="hero.splitToPage" />
          </span>
          <span>
            <T k="hero.splitToPlatform" />
          </span>
        </div>
      </div>

      <div className="vs-steps" aria-label="How it works">
        <div className="vs-step">
          <span className="vs-step-free">
            <T k="hero.stepFree" />
          </span>
          <span className="vs-step-num" aria-hidden="true">1</span>
          <h2 className="vs-step-title">
            <T k="hero.step1t" />
          </h2>
          <p>
            <T k="hero.step1" />
          </p>
        </div>
        <div className="vs-step">
          <span className="vs-step-free">
            <T k="hero.stepFree" />
          </span>
          <span className="vs-step-num" aria-hidden="true">2</span>
          <h2 className="vs-step-title">
            <T k="hero.step2t" />
          </h2>
          <p>
            <T k="hero.step2" />
          </p>
        </div>
        <div className="vs-step">
          <span className="vs-step-num" aria-hidden="true">3</span>
          <h2 className="vs-step-title">
            <T k="hero.step3t" />
          </h2>
          <p>
            <T k="hero.step3" />
          </p>
        </div>
      </div>
    </>
  );
}
