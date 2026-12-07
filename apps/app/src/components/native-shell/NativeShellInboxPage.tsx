import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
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
  const { data: catalog } = useSidebarNavigation();

  if (catalog === undefined) {
    return <NativeShellPage title="Inbox" testId="native-shell-inbox" />;
  }

  const sections = inboxSections(catalogThreads(catalog));
  const projectNames = catalogProjectNames(catalog);

  return (
    <NativeShellPage title="Inbox" testId="native-shell-inbox">
      {sections.length === 0 ? (
        <EmptyStateBlock
          title="Nothing needs you"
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
