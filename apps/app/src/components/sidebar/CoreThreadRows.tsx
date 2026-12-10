import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  SIDEBAR_ROW_BASE_CLASS,
  SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
  SIDEBAR_ROW_SELECTED_STATE_CLASS,
} from "@omnyo/shared-ui/sidebar-row-classes";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { getThreadRoutePath } from "@/lib/route-paths";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import type { SidebarScope } from "./sidebarScope";

/** Only rows from the current server-authorized catalog enter the read surface. */
export function coreThreadGroups(
  catalog: SidebarBootstrapResponse,
  scope: SidebarScope,
) {
  const projects = [...catalog.projects, catalog.personalProject];
  const byId = new Map(projects.map((project) => [project.id, project]));

  const orderedIds = [
    ...new Set([...catalog.orderedProjectIds, ...byId.keys()]),
  ];

  return orderedIds.flatMap((id) => {
    const project = byId.get(id);

    if (!project || (scope.kind === "project" && scope.projectId !== id))
      return [];

    const threads = project.threads.filter(
      (thread) =>
        thread.projectId === id &&
        thread.visibility === "visible" &&
        thread.deletedAt === null &&
        thread.archivedAt === null &&
        thread.shelvedAt === null,
    );

    return threads.length === 0 ? [] : [{ project, threads }];
  });
}

export function CoreThreadRows({
  catalog,
  scope,
  pathname,
  onNavigate,
}: {
  catalog: SidebarBootstrapResponse;
  scope: SidebarScope;
  pathname: string;
  onNavigate: () => void;
}) {
  const groups = coreThreadGroups(catalog, scope);

  return (
    <nav aria-label="Chats" data-core-thread-list="" className="space-y-2 p-2">
      {groups.length === 0 ? (
        <p role="status" className="px-2 text-sm text-muted-foreground">
          No chats in this view.
        </p>
      ) : null}
      {groups.map(({ project, threads }) => (
        <div key={project.id}>
          {scope.kind === "inbox" ? (
            <h3 className="px-2 py-1 text-xs text-muted-foreground">
              {project.name}
            </h3>
          ) : null}
          {threads.map((thread) => {
            const href = getThreadRoutePath({
              projectId: project.id,
              threadId: thread.id,
            });

            const active = pathname === href || pathname.startsWith(`${href}/`);

            return (
              <RouteAnchor
                key={thread.id}
                href={href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                data-sidebar-thread-shortcut-target=""
                data-sidebar-thread-id={thread.id}
                data-sidebar-project-id={project.id}
                className={cn(
                  SIDEBAR_ROW_BASE_CLASS,
                  SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
                  "h-8 min-w-0 px-2",
                  active && SIDEBAR_ROW_SELECTED_STATE_CLASS,
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  {getThreadDisplayTitle(thread)}
                </span>
              </RouteAnchor>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
