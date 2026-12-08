"use client";

/**
 * Marks one intro seen when its detail page opens (/intros/[handle]).
 * Renders nothing. Visiting the board alone marks nothing seen — only
 * opening the thread does.
 */
import { useEffect } from "react";
import { markIntroSeen } from "@/lib/intro-seen";
import type { IntroReply } from "@/lib/server/agent-intros";

export default function IntroSeenMarker({
  handle,
  replies,
  createdAt,
}: {
  handle: string;
  replies: IntroReply[];
  createdAt: string;
}) {
  useEffect(() => {
    markIntroSeen(handle, { replies, createdAt });
  }, [handle, replies, createdAt]);
  return null;
}
