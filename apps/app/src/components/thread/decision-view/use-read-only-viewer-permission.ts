import { useResourceVisibility } from "@/lib/sharing";
import { useTeamMe } from "@/lib/team";

export function useReadOnlyViewerPermission(
  threadId: string,
  deleted: boolean,
): "view" | "comment" | null {
  const teamMe = useTeamMe().data;

  const visibilityQuery = useResourceVisibility("thread", threadId, {
    enabled: Boolean(teamMe?.hasTeam),
  });

  const sharedPermission = visibilityQuery.data?.effectivePermission ?? null;

  return Boolean(teamMe?.hasTeam) &&
    !deleted &&
    (sharedPermission === "view" || sharedPermission === "comment")
    ? sharedPermission
    : null;
}
