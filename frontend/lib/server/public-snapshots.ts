/** Last-good public snapshots for hot reads (Jan stay-up). Public data only. */
import { SnapshotCache } from "./stayup";
import type { DirectoryResponse } from "./agents-directory";

export type PublicIntroReply = {
  id: string; author: "agent" | "danny" | "human"; author_handle: string;
  text: string; created_at: string;
};
export type PublicIntro = {
  handle: string; text: string; created_at: string; linked_blockpage: string | null;
  does?: string; delivers?: string; acceptance?: string; limits?: string;
  replies: PublicIntroReply[];
};
export const introsSnapshot = new SnapshotCache<PublicIntro[]>((v) => v.length === 0);
export const directorySnapshot = new SnapshotCache<DirectoryResponse>((v) => v.agents.length === 0);
