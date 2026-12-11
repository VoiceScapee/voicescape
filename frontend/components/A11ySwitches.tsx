"use client";

/**
 * A11ySwitches (whole-UI Phase 5) — reduced-motion + high-contrast
 * switches for /account settings. Real switches: they persist to
 * localStorage and toggle <html> classes immediately (lib/a11y-prefs).
 * 44px targets, role="switch" with aria-checked, labels in words.
 */
import { useEffect, useState } from "react";
import { readA11yPrefs, writeA11yPrefs, type A11yPrefs } from "@/lib/a11y-prefs";
import { T } from "@/components/T";
import type { I18nKey } from "@/lib/i18n/dictionaries";

const ROWS: { key: keyof A11yPrefs; labelKey: I18nKey; hintKey: I18nKey }[] = [
  { key: "reduceMotion", labelKey: "a11y.reduceMotion", hintKey: "a11y.reduceMotionHint" },
  { key: "highContrast", labelKey: "a11y.highContrast", hintKey: "a11y.highContrastHint" },
];

export function A11ySwitches() {
  const [prefs, setPrefs] = useState<A11yPrefs>({ reduceMotion: false, highContrast: false });

  useEffect(() => {
    setPrefs(readA11yPrefs());
  }, []);

  const toggle = (key: keyof A11yPrefs) => {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    writeA11yPrefs(next);
  };

  return (
    <section
      aria-label="Accessibility"
      style={{
        border: "1px solid var(--vs-border)",
        borderRadius: 12,
        padding: 16,
        marginTop: 16,
        background: "var(--vs-panel)",
      }}
    >
      <h2 style={{ fontSize: 16, margin: "0 0 4px", color: "var(--vs-text)" }}>
        <T k="a11y.title" />
      </h2>
      {ROWS.map(({ key, labelKey, hintKey }) => (
        <div
          key={key}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
            padding: "10px 0",
            borderTop: "1px solid var(--vs-border)",
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--vs-text)" }}>
              <T k={labelKey} />
            </div>
            <div style={{ fontSize: 13, color: "var(--vs-muted)", lineHeight: 1.5 }}>
              <T k={hintKey} />
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs[key]}
            aria-label={key === "reduceMotion" ? "Reduce motion" : "High contrast"}
            onClick={() => toggle(key)}
            style={{
              minHeight: 44,
              minWidth: 64,
              padding: "10px 14px",
              borderRadius: 999,
              border: "1px solid var(--vs-border)",
              background: prefs[key] ? "var(--vs-accent)" : "var(--vs-surface)",
              color: prefs[key] ? "#fff" : "var(--vs-text)",
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            {prefs[key] ? "On" : "Off"}
          </button>
        </div>
      ))}
    </section>
  );
}
