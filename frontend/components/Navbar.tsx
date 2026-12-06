/**
 * Navbar — kept as a re-export only (nav simplification, Dec 5 2026).
 *
 * The grouped-dropdown Navbar (LEARN 5 / COMMUNITY 10 / CREATE 3) is
 * retired: NavShell is the single nav component, mounted once in the
 * root layout. This file stays so any missed import keeps working.
 */
export { default } from "./NavShell";
export { default as Navbar } from "./NavShell";
