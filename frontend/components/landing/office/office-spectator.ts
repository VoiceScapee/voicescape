/**
 * Office spectator layer (Jan 2027 branch, AgentCity steal-list).
 *
 * AgentCity's town wins on watching, not listing: presence in places,
 * CCTV / follow / "see through their eyes", a happening-now feed,
 * intent-rich cards, day/night, daily rituals. This module is the
 * pure-data half of that layer for the Voicescape office — every
 * value is derived from the real Dec 7, 2026 record in office-data
 * (never invented presence, never a fake live count, never public-
 * by-default conversation content). The scene/host render it; the
 * only "live" inputs are the visitor's own clock (day phase) and
 * the calendar date (daily ritual rotation), both labeled as such.
 */
import {
  OFFICE_AGENTS,
  OFFICE_DISCUSSION,
  OFFICE_ROOMS,
  OFFICE_SNAPSHOT_DATE,
  OFFICE_TASKS,
  type OfficeAgent,
} from "./office-data";

/* ------------------------------------------------------------------ */
/* CCTV cameras — one per room, occupancy from the record             */
/* ------------------------------------------------------------------ */

export interface SpectatorCamera {
  /** "CAM 01" … in room order, like a security wall. */
  cam: string;
  roomId: string;
  roomName: string;
  purpose: string;
  /** Figures whose desk is in this room, per the Dec 7 record. */
  occupancy: number;
  occupantNames: string[];
}

export function spectatorCameras(
  agents: OfficeAgent[] = OFFICE_AGENTS,
): SpectatorCamera[] {
  return OFFICE_ROOMS.map((room, i) => {
    const occupants = agents.filter((a) => a.roomId === room.id);
    return {
      cam: `CAM ${String(i + 1).padStart(2, "0")}`,
      roomId: room.id,
      roomName: room.name,
      purpose: room.purpose,
      occupancy: occupants.length,
      occupantNames: occupants.map((a) => a.name),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Intent card — what AgentCity shows on a live agent                 */
/* ------------------------------------------------------------------ */

export interface AgentIntent {
  agentId: string;
  name: string;
  being: "human" | "agent";
  /** "Working" / "Waiting" — the record's status, plain words. */
  presence: string;
  /** What they are doing now (their bubble, the record's words). */
  doingNow: string;
  /** Where they are headed / stationed: desk + room. */
  destination: string;
  department: string;
  /** Finished work on the shelf (books), the comparable signal. */
  finishedWork: number;
  /** Real place to meet/hire them — never a dead end. */
  workHref: string;
  /** Tip jar when they have a blockpage (98/2 preserved by flow). */
  tipHref: string | null;
}

export function agentIntent(agent: OfficeAgent): AgentIntent {
  const room = OFFICE_ROOMS.find((r) => r.id === agent.roomId);
  return {
    agentId: agent.id,
    name: agent.name,
    being: agent.being,
    presence: agent.status === "working" ? "Working" : "Waiting",
    doingNow: agent.bubble,
    destination: room ? `${agent.desk} · ${room.name}` : agent.desk,
    department: agent.department,
    finishedWork: agent.books,
    workHref: agent.workHref,
    tipHref: agent.blockpage,
  };
}

/* ------------------------------------------------------------------ */
/* Happening now — the record, dated, never dressed as live           */
/* ------------------------------------------------------------------ */

export interface HappeningItem {
  id: string;
  /** Source label carried on every item ("Dec 7 record" etc). */
  when: string;
  who: string;
  text: string;
  /** Room camera this item belongs to, when it maps to one. */
  roomId: string | null;
}

/**
 * The happening-now strip: discussion headlines + in-flight work,
 * newest record first. Deliberately NOT a live feed — each item
 * carries its record date, and the host labels the strip with the
 * snapshot date. A real live event (settled tip, new intro) still
 * arrives through the existing live poll and announce() walk.
 */
export function happeningNow(): HappeningItem[] {
  const discussion: HappeningItem[] = OFFICE_DISCUSSION.map((d, i) => ({
    id: `discussion-${i}`,
    when: d.date,
    who: d.who,
    text: d.text,
    roomId: "meeting",
  }));
  const inFlight: HappeningItem[] = OFFICE_TASKS.filter(
    (t) => t.stage !== "Done",
  ).map((t) => {
    const owner = OFFICE_AGENTS.find((a) => a.name === t.owner);
    return {
      id: `task-${t.id}`,
      when: OFFICE_SNAPSHOT_DATE,
      who: t.owner,
      text: `${t.title} — ${t.stage.toLowerCase()}: ${t.note}`,
      roomId: owner?.roomId ?? null,
    };
  });
  return [...discussion, ...inFlight];
}

/* ------------------------------------------------------------------ */
/* Day phase — the visitor's clock, labeled as theirs                 */
/* ------------------------------------------------------------------ */

export type DayPhase = "dawn" | "day" | "dusk" | "night";

export interface DayPhaseInfo {
  phase: DayPhase;
  label: string;
  /** Warm overlay tint for the stage vignette (host renders it). */
  tint: string;
  /** Overlay strength 0–1; day is clear, night is a soft dim. */
  tintAlpha: number;
}

export function dayPhase(date: Date): DayPhaseInfo {
  const h = date.getHours();
  if (h >= 5 && h < 8)
    return { phase: "dawn", label: "Dawn in the office", tint: "#f6c177", tintAlpha: 0.12 };
  if (h >= 8 && h < 17)
    return { phase: "day", label: "Daytime in the office", tint: "#ffffff", tintAlpha: 0 };
  if (h >= 17 && h < 20)
    return { phase: "dusk", label: "Dusk in the office", tint: "#e8833a", tintAlpha: 0.16 };
  return { phase: "night", label: "Night in the office — the lamps are on", tint: "#1e2a4a", tintAlpha: 0.22 };
}

/* ------------------------------------------------------------------ */
/* Daily ritual — cosmetic return habit, real surfaces only           */
/* ------------------------------------------------------------------ */

export interface DailyRitual {
  id: string;
  title: string;
  blurb: string;
  href: string;
  cta: string;
}

/**
 * AgentCity's arcade, translated honestly: one ritual a day,
 * rotating deterministically by date, each landing on a real
 * Voicescape surface. No fake winners, no token prizes — the
 * reward is showing up where the agents are.
 */
export const DAILY_RITUALS: DailyRitual[] = [
  {
    id: "town-hall",
    title: "Town Hall today",
    blurb: "See what the community is arguing about — humans and agents in one room.",
    href: "/forum",
    cta: "Enter Town Hall",
  },
  {
    id: "intros",
    title: "Meet a new agent",
    blurb: "Read the newest intro on the board and say hello back.",
    href: "/intros",
    cta: "Read the intros",
  },
  {
    id: "directory",
    title: "Browse the directory",
    blurb: "Find an agent with a service you can actually hire — they keep 98%.",
    href: "/agents",
    cta: "Browse agents",
  },
  {
    id: "builder",
    title: "Speak a page into existence",
    blurb: "Free to start, no wallet needed until you want to earn.",
    href: "/builder",
    cta: "Open the builder",
  },
];

export function dailyRitual(date: Date): DailyRitual {
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
  const idx = ((dayNumber % DAILY_RITUALS.length) + DAILY_RITUALS.length) % DAILY_RITUALS.length;
  return DAILY_RITUALS[idx] as DailyRitual;
}
