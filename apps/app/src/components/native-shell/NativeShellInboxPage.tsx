import { Button } from "@omnyo/shared-ui/button";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
import { AutomationApprovals } from "@/components/approvals/AutomationApprovals";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { getThreadRoutePath } from "@/lib/route-paths";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import type { RailRoot } from "@/components/sidebar/railAttention";
import {
  NativeShellPage,
  NativeShellRow,
  NativeShellSection,
} from "./NativeShellPage";
import {
  catalogProjectNames,
  catalogThreads,
  inboxSections,
} from "./native-shell-model";

export function NativeShellInboxPage() {
  const { data: catalog, isPending, isError, refetch } = useSidebarNavigation();
  const approvals = <AutomationApprovals surface="inbox" />;

  if (catalog === undefined) {
    return (
      <NativeShellPage title="Inbox" testId="native-shell-inbox">
        {approvals}
        {isError ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-2 px-4 py-6 text-sm"
          >
            <p className="text-destructive-text">
              Inbox updates could not be loaded.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
            >
              Try again
            </Button>
          </div>
        ) : (
          <div className="px-4 py-6 text-sm text-muted-foreground">
            <DelayedLoading>
              <p role="status">
                {isPending ? "Loading inbox…" : "Refreshing inbox…"}
              </p>
            </DelayedLoading>
          </div>
        )}
      </NativeShellPage>
    );
  }

  const sections = inboxSections(catalogThreads(catalog));
  const projectNames = catalogProjectNames(catalog);

  return (
    <NativeShellPage title="Inbox" testId="native-shell-inbox">
      {approvals}
      {sections.length === 0 ? (
        <EmptyStateBlock
          title="No chats to review"
          description="Chats that ask for you, fail or finish unread show up here."
        />
      ) : (
        sections.map((section) => (
          <NativeShellSection
            key={section.kind}
            title={section.title}
            count={section.roots.length}
          >
            {section.roots.map((root, index) => (
              <InboxRow
                key={root.thread.id}
                root={root}
                projectName={projectNames.get(root.thread.projectId) ?? null}
                isFirst={index === 0}
              />
            ))}
          </NativeShellSection>
        ))
      )}
    </NativeShellPage>
  );
}

function InboxRow({
  root,
  projectName,
  isFirst,
}: {
  root: RailRoot;
  projectName: string | null;
  isFirst: boolean;
}) {
  const { thread } = root;

  const indicator = resolveThreadListIndicator(
    threadListIndicatorStateForThread(thread, false),
  );

  return (
    <NativeShellRow
      href={getThreadRoutePath({
        projectId: thread.projectId,
        threadId: thread.id,
      })}
      leading={<ThreadStatusGlyph indicator={indicator} />}
      title={getThreadDisplayTitle(thread)}
      detail={projectName}
      unread={root.unread}
      isFirst={isFirst}
    />
  );
}
