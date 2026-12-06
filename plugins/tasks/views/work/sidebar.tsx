import { SECTION_TITLE_CLASS } from "@/components/ui/section-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-row";
import { cn } from "@/lib/utils";
import type {
  WorkSession,
  WorkSummary,
  WorkView,
} from "../../shared/work-contract";
import type { TasksNavigation, WorkRoute } from "../../shell/routes";
import { WORK_COPY, WORK_VIEW_LABELS } from "./copy";
import { WORK_FOCUS_SCOPE_CLASS, WORK_INSET_FOCUS_RING_CLASS } from "./focus";
import { WorkGlyph, type WorkGlyphName } from "./icons";

const whoseWork = [
  { value: "me", label: WORK_COPY.me },
  { value: "everyone", label: WORK_COPY.everyone },
] as const;

const views: Array<{
  view: WorkView;
  count: keyof WorkSummary["counts"];
  icon: WorkGlyphName;
}> = [
  { view: "all", count: "all", icon: "kanban" },
  { view: "needs_review", count: "needsReview", icon: "review" },
  { view: "in_progress", count: "inProgress", icon: "progress" },
  { view: "in_review", count: "inReview", icon: "pr" },
  { view: "merged", count: "merged", icon: "merge" },
  { view: "live", count: "live", icon: "live" },
  { view: "backlog", count: "backlog", icon: "backlog" },
];

const rowClass = cn(
  "flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors hover:bg-state-hover aria-[current=page]:bg-state-active",
  WORK_INSET_FOCUS_RING_CLASS,
);

interface WorkSidebarProps {
  route: WorkRoute;
  summary: WorkSummary | undefined;
  session: WorkSession | undefined;
  isLoading: boolean;
  onNavigate: TasksNavigation["go"];
}

export function WorkSidebar({
  route,
  summary,
  session,
  isLoading,
  onNavigate,
}: WorkSidebarProps) {
  const github = session?.github;

  const needsAuthHint =
    github?.status === "gh_missing" || github?.status === "gh_signed_out";

  const githubLabel =
    github?.status === "gh_missing"
      ? WORK_COPY.githubMissing
      : github?.status === "gh_signed_out"
        ? WORK_COPY.githubSignedOut
        : (github?.message ?? WORK_COPY.prUnavailable);

  return (
    <nav
      className={cn(
        "flex h-full min-h-0 flex-col gap-4 overflow-y-auto bg-sidebar px-2 pb-3 pt-3",
        WORK_FOCUS_SCOPE_CLASS,
      )}
      aria-label={WORK_COPY.title}
      data-work-sidebar=""
      aria-busy={isLoading}
    >
      <div className="space-y-3 px-0.5">
        <div className="px-2 text-sm font-semibold">{WORK_COPY.title}</div>
        <SegmentedControl
          ariaLabel={WORK_COPY.whoseWork}
          options={whoseWork}
          size="sm"
          value={route.who}
          fullWidth
          onValueChange={(who) => onNavigate({ ...route, who, itemKey: null })}
        />
      </div>
      <div>
        <div className={cn(SECTION_TITLE_CLASS, "px-2 pb-1")}>
          {WORK_COPY.views}
        </div>
        {views.map(({ view, count, icon }) => {
          const value = summary?.counts[count];
          const attention = view === "needs_review" && (value ?? 0) > 0;
          const label = WORK_VIEW_LABELS[view];

          return (
            <button
              type="button"
              key={view}
              className={rowClass}
              aria-label={value === undefined ? label : `${label} ${value}`}
              aria-current={
                route.view === view && route.projectId === null
                  ? "page"
                  : undefined
              }
              onClick={() =>
                onNavigate({ ...route, view, projectId: null, itemKey: null })
              }
            >
              <WorkGlyph
                name={icon}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {value === undefined ? null : attention ? (
                <StatusBadge tone="warning" className="tabular-nums">
                  {value}
                </StatusBadge>
              ) : (
                <span className="tabular-nums text-muted-foreground">
                  {value}
                </span>
              )}
            </button>
          );
        })}
        {route.view === "needs_review" &&
        session?.currentUser.githubLogin === null ? (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            {WORK_COPY.noGithubLogin}
          </p>
        ) : null}
      </div>
      <div>
        <div className={cn(SECTION_TITLE_CLASS, "px-2 pb-1")}>
          {WORK_COPY.projects}
        </div>
        {summary?.projects.map((project) => (
          <button
            type="button"
            key={project.projectId}
            className={rowClass}
            aria-label={`${project.prefix} · ${project.name} ${project.count}`}
            aria-current={
              route.projectId === project.projectId ? "page" : undefined
            }
            onClick={() =>
              onNavigate({
                ...route,
                view: "all",
                projectId: project.projectId,
                itemKey: null,
              })
            }
          >
            <span
              className="size-2.5 shrink-0 rounded-sm"
              style={{ backgroundColor: project.color }}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">
              {project.prefix} · {project.name}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {project.count}
            </span>
          </button>
        ))}
      </div>
      <div className="mt-auto border-t border-border-hairline pt-2">
        <button
          type="button"
          className={rowClass}
          onClick={() => onNavigate({ kind: "all" })}
        >
          <WorkGlyph name="kanban" className="size-3.5 shrink-0" />
          {WORK_COPY.allTasks}
        </button>
        <button
          type="button"
          className={rowClass}
          onClick={() => onNavigate({ kind: "manage" })}
        >
          <WorkGlyph name="display" className="size-3.5 shrink-0" />
          {WORK_COPY.manage}
        </button>
        {github && github.status !== "ready" ? (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            {githubLabel}
            {needsAuthHint ? (
              <span className="mt-1 block">{WORK_COPY.githubHint}</span>
            ) : null}
          </p>
        ) : null}
      </div>
    </nav>
  );
}
