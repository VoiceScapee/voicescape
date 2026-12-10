import { FollowList } from "@/components/FollowList";
import { normalizeUsername } from "@/lib/identity";

/**
 * /{username}/following — the public list of whom a page follows.
 * Names resolve server-side in the list endpoint; the page itself is a
 * thin shell around the FollowList client island.
 */
export default async function FollowingListPage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username: raw } = await params;
  const username = normalizeUsername(raw);
  return (
    <main>
      <FollowList username={username} kind="following" />
    </main>
  );
}
