import { Button } from "@omnyo/shared-ui/button";
import { useGrantedThreadReadOnly } from "@/hooks/cache-owners/thread-open-read-authority";
import { GrantedReadStatus } from "@/components/thread/GrantedReadStatus";
import { useLocation } from "react-router-dom";
import { useOptimisticPathname } from "@/components/ui/app-route-anchor";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useTeamMe } from "@/lib/team";
import { useSidebarScope } from "./sidebarScope";
import { CoreThreadRows } from "./CoreThreadRows";
import { ThreadListPlaceholder } from "./ThreadListPlaceholder";

/** Real navigation while the selected automatic/bundled renderer starts. */
export function CoreThreadList({ onNavigate }: { onNavigate: () => void }) {
  const navigation = useSidebarNavigation();
  const grantedRead = useGrantedThreadReadOnly();
  const scope = useSidebarScope();
  const location = useLocation();
  const optimisticPathname = useOptimisticPathname();
  const catalog = navigation.isPlaceholderData ? undefined : navigation.data;

  const legacy = catalog !== undefined && catalog.readPrincipal === undefined;
  const team = useTeamMe({ enabled: legacy });
  const reader = catalog?.readPrincipal ?? team.data;

  if (
    (navigation.isError && catalog === undefined) ||
    (!grantedRead && legacy && team.isError)
  ) {
    return (
      <div role="alert" className="space-y-2 p-3 text-sm">
        <p>Couldn’t load chats.</p>
        <Button
          type="button"
          variant="soft"
          size="xs"
          onClick={() => {
            void navigation.refetch();

            if (legacy) void team.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (catalog === undefined || (!grantedRead && reader === undefined)) {
    return <ThreadListPlaceholder state={{ kind: "loading" }} />;
  }

  if (!grantedRead && reader?.role !== "owner" && !reader?.hasExecutionHost)
    return null;

  return (
    <>
      <GrantedReadStatus />
      <CoreThreadRows
        catalog={catalog}
        scope={scope}
        pathname={optimisticPathname ?? location.pathname}
        onNavigate={onNavigate}
      />
    </>
  );
}
