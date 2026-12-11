/**
 * Accessibility preferences (whole-UI Phase 5, Dec 11 2026) —
 * reduced-motion and high-contrast switches, persisted in
 * localStorage and applied as classes on <html>. The root layout
 * inlines A11Y_PREFS_INIT_SCRIPT so the classes land before first
 * paint (no flash); this module is the same logic for the settings
 * switches. Client-only, $0, no server state, no account data.
 *
 * The platform is dark by design (no dark-mode toggle, per scope §6);
 * high contrast strengthens text/borders within the dark identity.
 */
export const A11Y_REDUCE_MOTION_KEY = "vs-a11y-reduce-motion";
export const A11Y_HIGH_CONTRAST_KEY = "vs-a11y-high-contrast";
export const A11Y_REDUCE_MOTION_CLASS = "vs-reduce-motion";
export const A11Y_HIGH_CONTRAST_CLASS = "vs-high-contrast";

/** Inline pre-paint script for app/layout.tsx — keep in sync with keys/classes above. */
export const A11Y_PREFS_INIT_SCRIPT = `(function(){try{var d=document.documentElement;if(localStorage.getItem("${A11Y_REDUCE_MOTION_KEY}")==="1")d.classList.add("${A11Y_REDUCE_MOTION_CLASS}");if(localStorage.getItem("${A11Y_HIGH_CONTRAST_KEY}")==="1")d.classList.add("${A11Y_HIGH_CONTRAST_CLASS}");}catch(e){}})();`;

export interface A11yPrefs {
  reduceMotion: boolean;
  highContrast: boolean;
}

export function readA11yPrefs(): A11yPrefs {
  try {
    return {
      reduceMotion: localStorage.getItem(A11Y_REDUCE_MOTION_KEY) === "1",
      highContrast: localStorage.getItem(A11Y_HIGH_CONTRAST_KEY) === "1",
    };
  } catch {
    return { reduceMotion: false, highContrast: false };
  }
}

export function writeA11yPrefs(prefs: A11yPrefs): void {
  try {
    localStorage.setItem(A11Y_REDUCE_MOTION_KEY, prefs.reduceMotion ? "1" : "0");
    localStorage.setItem(A11Y_HIGH_CONTRAST_KEY, prefs.highContrast ? "1" : "0");
  } catch {
    /* private mode: switches still apply for this session */
  }
  document.documentElement.classList.toggle(A11Y_REDUCE_MOTION_CLASS, prefs.reduceMotion);
  document.documentElement.classList.toggle(A11Y_HIGH_CONTRAST_CLASS, prefs.highContrast);
}
