import { useState } from "react";
import { toast } from "sonner";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { SECTION_TITLE_CLASS } from "@/components/ui/section-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ResourceContextMenu } from "@/components/ui/resource-list";
import { StatusBadge } from "@/components/ui/status-row";
import { cn } from "@/lib/utils";
import { errorMessage } from "../../shared/errors";
import type {
  WorkSession,
  WorkSummary,
  WorkView,
} from "../../shared/work-contract";
import type { TasksNavigation, WorkRoute } from "../../shell/routes";
import {
  MILESTONE_COPY,
  WORK_COPY,
  WORK_VIEW_LABELS,
  collapseProjectLabel,
  expandProjectLabel,
  milestoneActionsLabel,
  milestoneProgressLabel,
  newMilestoneLabel,
} from "./copy";
import {
  WORK_FOCUS_SCOPE_CLASS,
  WORK_INSET_FOCUS_RING_CLASS,
  WORK_OUTLINE_SOLID_CLASS,
} from "./focus";
import { WorkGlyph, type WorkGlyphName } from "./icons";
import {
  DeleteMilestoneDialog,
  MilestoneDialog,
  type MilestoneDialogState,
  type MilestoneDialogTarget,
  type MilestoneFields,
} from "./milestone-dialog";
import { EMPTY_FILTERS, milestoneOverdue, shortTargetDate } from "./model";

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
  { view: "backlog", count: "backlog", icon: "backlog" },
  { view: "everything", count: "everything", icon: "progress" },
];

/** Expanded projects, per device; a project missing here follows the route. */
export const WORK_SIDEBAR_EXPANDED_KEY = "tasks:work-sidebar-expanded";

const rowClass = cn(
  "flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors hover:bg-state-hover aria-[current=page]:bg-state-active",
  WORK_INSET_FOCUS_RING_CLASS,
);

/**
 * Row actions show on hover or keyboard focus, and always on touch. They sit
 * over the row's right edge instead of taking width, so every count in the
 * sidebar ends on the same line.
 */
const rowActionClass = cn(
  "absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 pointer-coarse:opacity-100 data-[state=open]:opacity-100",
  WORK_OUTLINE_SOLID_CLASS,
);

/** A row's count gives way to its action, except on touch, where the row keeps room for both. */
const rowCountBehindActionClass =
  "group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 group-has-[[data-state=open]]/row:opacity-0 pointer-coarse:opacity-100!";

const rowWithActionClass = "pointer-coarse:pr-8";

type Project = WorkSummary["projects"][number];

type Milestone = Project["milestones"][number];

/** Writes the sidebar asks the server for; each rejects with the server's message. */
export interface WorkSidebarMilestoneActions {
  create: (projectId: string, fields: MilestoneFields) => Promise<void>;
  update: (milestoneId: string, fields: MilestoneFields) => Promise<void>;
  remove: (milestoneId: string) => Promise<void>;
  /** The saved description, which the summary leaves out. */
  load: (projectId: string, milestoneId: string) => Promise<MilestoneFields>;
}

function readExpanded(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(WORK_SIDEBAR_EXPANDED_KEY) ?? "{}",
    );

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      return {};

    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    return {};
  }
}

function writeExpanded(value: Record<string, boolean>) {
  try {
    localStorage.setItem(WORK_SIDEBAR_EXPANDED_KEY, JSON.stringify(value));
  } catch {
    // INVARIANT: a refused write only forgets the expanded projects on the next load.
    return;
  }
}

function MilestoneRow({
  milestone,
  current,
  now,
  canManage,
  onOpen,
  onEdit,
  onDelete,
}: {
  milestone: Milestone;
  current: boolean;
  now: number;
  canManage: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const overdue = milestoneOverdue(milestone, now);

  const date =
    milestone.targetDate === null
      ? null
      : shortTargetDate(milestone.targetDate, now);

  const label = [
    milestone.name,
    milestoneProgressLabel(milestone.done, milestone.total),
    ...(date ? [date] : []),
    ...(overdue ? [MILESTONE_COPY.overdue] : []),
  ].join(", ");

  return (
    <li
      className="group/row relative flex items-center"
      data-work-milestone-row=""
    >
      <ResourceContextMenu
        label={milestone.name}
        items={[
          {
            label: `Open ${milestone.name}`,
            icon: "ArrowUpRight",
            onSelect: onOpen,
          },
          ...(canManage
            ? [
                { kind: "separator" as const },
                {
                  label: MILESTONE_COPY.edit,
                  icon: "Edit" as const,
                  onSelect: onEdit,
                },
                {
                  label: MILESTONE_COPY.delete,
                  icon: "Trash2" as const,
                  tone: "destructive" as const,
                  onSelect: onDelete,
                },
              ]
            : []),
        ]}
      >
        <button
          type="button"
          className={cn(
            rowClass,
            "min-w-0 flex-1 pl-7",
            canManage && rowWithActionClass,
          )}
          aria-label={label}
          aria-current={current ? "page" : undefined}
          onClick={onOpen}
        >
          <WorkGlyph
            name="milestone"
            className="size-3 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate">{milestone.name}</span>
          <span
            className={cn(
              "flex shrink-0 items-center gap-2 tabular-nums",
              canManage && rowCountBehindActionClass,
            )}
          >
            <span className="text-muted-foreground">
              {milestone.done}/{milestone.total}
            </span>
            {date ? (
              <span
                className={
                  overdue ? "text-attention-text" : "text-muted-foreground"
                }
              >
                {date}
              </span>
            ) : null}
          </span>
        </button>
      </ResourceContextMenu>
      {canManage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={milestoneActionsLabel(milestone.name)}
              className={rowActionClass}
            >
              <Icon name="MoreHorizontal" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}>
              {MILESTONE_COPY.edit}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDelete}>
              {MILESTONE_COPY.delete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

interface SidebarRead {
  error: string | null;
  isLoading: boolean;
  refresh: () => void;
}

interface WorkSidebarProps {
  route: WorkRoute;
  summary: WorkSummary | undefined;
  session: WorkSession | undefined;
  isLoading: boolean;
  summaryRead?: SidebarRead;
  sessionRead?: SidebarRead;
  onNavigate: TasksNavigation["go"];
  /** Owners' milestone writes; without them the sidebar offers no milestone actions. */
  milestoneActions?: WorkSidebarMilestoneActions;
  now?: number;
}

export function WorkSidebar({
  route,
  summary,
  session,
  isLoading,
  summaryRead,
  sessionRead,
  onNavigate,
  milestoneActions,
  now = Date.now(),
}: WorkSidebarProps) {
  const [expanded, setExpanded] = useState(readExpanded);
  const [dialog, setDialog] = useState<MilestoneDialogState | null>(null);

  const [deleting, setDeleting] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const github = session?.github;

  const canManage =
    session?.capabilities.manageMilestones === true &&
    milestoneActions !== undefined;

  const needsAuthHint =
    github?.status === "gh_missing" || github?.status === "gh_signed_out";

  const githubLabel =
    github?.status === "gh_missing"
      ? WORK_COPY.githubMissing
      : github?.status === "gh_signed_out"
        ? WORK_COPY.githubSignedOut
        : (github?.message ?? WORK_COPY.prUnavailable);

  const isExpanded = (projectId: string) =>
    expanded[projectId] ?? route.projectId === projectId;

  const toggle = (projectId: string) => {
    const next = { ...expanded, [projectId]: !isExpanded(projectId) };
    setExpanded(next);
    writeExpanded(next);
  };

  const scope = {
    ...route,
    milestoneId: null,
    filters: EMPTY_FILTERS,
    itemKey: null,
  };

  const edit = (projectId: string, milestone: Milestone) => {
    if (!milestoneActions) return;
    const loading = { kind: "loading" } as const;
    setDialog(loading);

    const finish = (next: MilestoneDialogState) =>
      setDialog((current) => (current === loading ? next : current));

    void milestoneActions.load(projectId, milestone.id).then(
      (fields) => finish({ kind: "edit", milestoneId: milestone.id, fields }),
      (error: unknown) =>
        finish({ kind: "failed", message: errorMessage(error) }),
    );
  };

  const submit = async (
    target: MilestoneDialogTarget,
    fields: MilestoneFields,
  ) => {
    if (!milestoneActions) return;

    if (target.kind === "create")
      await milestoneActions.create(target.projectId, fields);
    else await milestoneActions.update(target.milestoneId, fields);
  };

  const remove = async (milestoneId: string) => {
    if (!milestoneActions) return;

    try {
      await milestoneActions.remove(milestoneId);

      if (route.milestoneId === milestoneId)
        onNavigate({ ...scope, view: route.view });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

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
      {[
        { label: "Work summary", read: summaryRead },
        { label: "Work account", read: sessionRead },
      ].map(({ label, read }) =>
        read?.error ? (
          <LoadError
            key={label}
            title={`${label} unavailable`}
            message={read.error}
            onRetry={read.refresh}
            retryLabel={WORK_COPY.tryAgain}
            className="mx-1"
          />
        ) : null,
      )}
      {session === undefined && sessionRead?.isLoading && !sessionRead.error ? (
        <div
          role="status"
          aria-label="Loading Work account"
          className="sr-only"
        />
      ) : null}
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
            <ResourceContextMenu
              key={view}
              label={label}
              items={[
                {
                  label: `Open ${label}`,
                  icon: "ArrowUpRight",
                  onSelect: () =>
                    onNavigate({ ...scope, view, projectId: null }),
                },
              ]}
            >
              <button
                type="button"
                className={rowClass}
                aria-label={value === undefined ? label : `${label} ${value}`}
                aria-current={
                  route.view === view && route.projectId === null
                    ? "page"
                    : undefined
                }
                onClick={() => onNavigate({ ...scope, view, projectId: null })}
              >
                <WorkGlyph
                  name={icon}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {value === undefined ? (
                  isLoading ? (
                    <Skeleton
                      aria-label={`Loading ${label} count`}
                      className="h-3 w-5"
                    />
                  ) : null
                ) : attention ? (
                  <StatusBadge tone="warning" className="tabular-nums">
                    {value}
                  </StatusBadge>
                ) : (
                  <span className="tabular-nums text-muted-foreground">
                    {value}
                  </span>
                )}
              </button>
            </ResourceContextMenu>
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
        {summary === undefined && isLoading ? (
          <div
            role="status"
            aria-label="Loading Work projects"
            className="space-y-1 px-2"
          >
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                aria-hidden="true"
                className="flex h-8 items-center gap-2"
              >
                <Skeleton className="size-3 rounded-sm" />
                <Skeleton className={row === 1 ? "h-3 w-24" : "h-3 w-28"} />
                <span className="flex-1" />
                <Skeleton className="h-3 w-4" />
              </div>
            ))}
          </div>
        ) : null}
        <ul>
          {summary?.projects.map((project) => {
            const open = isExpanded(project.projectId);
            const hasMilestones = project.milestones.length > 0;
            const listId = `work-milestones-${project.projectId}`;
            const name = `${project.prefix} · ${project.name}`;

            return (
              <li key={project.projectId} data-work-project-row="">
                <div className="group/row relative flex items-center">
                  {hasMilestones ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        open
                          ? collapseProjectLabel(project.name)
                          : expandProjectLabel(project.name)
                      }
                      aria-expanded={open}
                      aria-controls={open ? listId : undefined}
                      onClick={() => toggle(project.projectId)}
                      className={cn(
                        "shrink-0 text-muted-foreground",
                        WORK_OUTLINE_SOLID_CLASS,
                      )}
                    >
                      <Icon
                        name={open ? "ChevronDown" : "ChevronRight"}
                        aria-hidden="true"
                      />
                    </Button>
                  ) : (
                    <span aria-hidden="true" className="size-6 shrink-0" />
                  )}
                  <ResourceContextMenu
                    label={name}
                    items={[
                      {
                        label: `Open ${project.name}`,
                        icon: "ArrowUpRight",
                        onSelect: () =>
                          onNavigate({
                            ...scope,
                            view: "all",
                            projectId: project.projectId,
                          }),
                      },
                      ...(hasMilestones
                        ? [
                            {
                              label: open
                                ? collapseProjectLabel(project.name)
                                : expandProjectLabel(project.name),
                              icon: (open ? "ChevronDown" : "ChevronRight") as
                                | "ChevronDown"
                                | "ChevronRight",
                              onSelect: () => toggle(project.projectId),
                            },
                          ]
                        : []),
                      ...(canManage
                        ? [
                            { kind: "separator" as const },
                            {
                              label: newMilestoneLabel(project.name),
                              icon: "Plus" as const,
                              onSelect: () =>
                                setDialog({
                                  kind: "create",
                                  projectId: project.projectId,
                                  projectName: project.name,
                                }),
                            },
                          ]
                        : []),
                    ]}
                  >
                    <button
                      type="button"
                      className={cn(
                        rowClass,
                        "min-w-0 flex-1 pl-1",
                        canManage && rowWithActionClass,
                      )}
                      aria-label={`${name} ${project.count}`}
                      aria-current={
                        route.projectId === project.projectId &&
                        route.milestoneId === null
                          ? "page"
                          : undefined
                      }
                      onClick={() =>
                        onNavigate({
                          ...scope,
                          view: "all",
                          projectId: project.projectId,
                        })
                      }
                    >
                      <span
                        className="size-2.5 shrink-0 rounded-sm"
                        style={{ backgroundColor: project.color }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      <span
                        className={cn(
                          "tabular-nums text-muted-foreground",
                          canManage && rowCountBehindActionClass,
                        )}
                      >
                        {project.count}
                      </span>
                    </button>
                  </ResourceContextMenu>
                  {canManage ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={newMilestoneLabel(project.name)}
                      onClick={() =>
                        setDialog({
                          kind: "create",
                          projectId: project.projectId,
                          projectName: project.name,
                        })
                      }
                      className={rowActionClass}
                    >
                      <Icon name="Plus" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
                {open && hasMilestones ? (
                  <ul
                    id={listId}
                    aria-label={`${project.name} ${MILESTONE_COPY.milestones.toLowerCase()}`}
                  >
                    {project.milestones.map((milestone) => (
                      <MilestoneRow
                        key={milestone.id}
                        milestone={milestone}
                        now={now}
                        current={route.milestoneId === milestone.id}
                        canManage={canManage}
                        onOpen={() =>
                          onNavigate({
                            ...scope,
                            view: "everything",
                            projectId: project.projectId,
                            milestoneId: milestone.id,
                          })
                        }
                        onEdit={() => edit(project.projectId, milestone)}
                        onDelete={() =>
                          setDeleting({
                            id: milestone.id,
                            name: milestone.name,
                          })
                        }
                      />
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="mt-auto border-t border-border-hairline pt-2">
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
      {canManage ? (
        <>
          <MilestoneDialog
            target={dialog}
            onOpenChange={(open) => {
              if (!open) setDialog(null);
            }}
            onSubmit={submit}
          />
          <DeleteMilestoneDialog
            milestone={deleting}
            onOpenChange={(open) => {
              if (!open) setDeleting(null);
            }}
            onConfirm={remove}
          />
        </>
      ) : null}
    </nav>
  );
}
