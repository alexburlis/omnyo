import { BotProfiles } from "./bot-profiles.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  AutomationReadProblem,
  AutomationOverview,
  AutomationsOverviewResponse,
} from "./src/rpc-types.js";
import { experimental_useAppNavigate, UrlLink } from "@omnyo/plugin-sdk/app";
import { CREATE_AUTOMATION_PROMPT } from "./composer";
import {
  AutomationLifecycleControl,
  automationIconName,
} from "./detail-view.js";
import { Icon } from "@/components/ui/icon";
import {
  ResourcePagination,
  useResourcePagination,
  useResourceViewportPageSize,
} from "@/components/ui/resource-pagination";
import { COARSE_POINTER_ICON_SIZE_SHRINK_CLASS } from "@/components/ui/coarse-pointer-sizing";
import {
  useCollectionPreference,
  ResourceBrowseCard,
  ResourceBrowseGrid,
  ResourceCollectionPage,
  ResourceCollectionViewport,
  ResourceCreateButton,
  ResourceListPanel,
  ResourceListState,
  ResourceFilterMenu,
  ResourceMeta,
  ResourceRow,
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  ResourceSortMenu,
  ResourceTemplateBrowseCard,
  ResourceToolbar,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  type AutomationStatusFilter,
  formatAutomationTrigger,
  formatOverviewScheduleMetadata,
  formatScheduleStatusLabel,
  getOneShotLifecycle,
  matchesAutomationStatusFilters,
  oneShotLifecycleAllowsToggle,
  PERSONAL_PROJECT_ID,
} from "./lib/format-schedule.js";
import { AutomationMetadataItem, automationErrorMessage } from "./metadata.js";
import { buildAutomationActionItems } from "./actions-menu.js";
import { StarterCatalog } from "./src/recipe-chooser.js";
import { WorkflowCopies, WorkflowGraphs } from "./workflow-panel";

const AUTOMATION_STATUS_FILTER_OPTIONS = [
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
] as const;

export const AUTOMATION_CREATE_TEMPLATES = [
  {
    label: "CI failure triage",
    icon: "AlertCircle",
    description:
      "runs every weekday morning, checks failed main-branch CI, and opens fixer threads only for new failures",
    prompt: `${CREATE_AUTOMATION_PROMPT}runs every weekday morning, checks failed main-branch CI, and opens fixer threads only for new failures.`,
  },
  {
    label: "Dependency drift",
    icon: "ElectricPlugs",
    description:
      "checks weekly for stale dependencies and opens an update thread when risk is low",
    prompt: `${CREATE_AUTOMATION_PROMPT}checks weekly for stale dependencies and opens an update thread when risk is low.`,
  },
  {
    label: "Release readiness",
    icon: "Target",
    description:
      "checks the release branch hourly, summarizes blocking checks, and alerts only when the status changes",
    prompt: `${CREATE_AUTOMATION_PROMPT}checks the release branch hourly, summarizes blocking checks, and alerts only when the status changes.`,
  },
  {
    label: "Stale worktrees",
    icon: "FolderGit",
    description:
      "checks daily for stale worktrees and opens cleanup threads only after they exceed the team's retention window",
    prompt: `${CREATE_AUTOMATION_PROMPT}checks daily for stale worktrees and opens cleanup threads only after they exceed the team's retention window.`,
  },
] as const;

const WORKFLOW_DISCOVERY = [
  {
    id: "weekly-content-feed",
    label: "Weekly Content Feed",
    icon: "News01",
    description:
      "Seven independently reviewed Markdown drafts and a seven-day delivery calendar from your startup’s supplied facts, written with your connected Codex or Claude Code CLI.",
    byline: "Built-in template · Review before saving",
    subPath: "import",
  },
  {
    id: "sentry-auto-solve",
    label: "Sentry Auto-Solve",
    icon: "Workflow",
    description:
      "Poll Sentry every 10 minutes or on signed webhooks, reproduce bugs, solve and independently review fixes, open/auto-merge PRs, and triage Sentry.",
    byline: "State Machine template · Configurable",
    subPath: "graphs/new/sentry-auto-solve",
  },
  {
    id: "import",
    label: "Import a workflow",
    icon: "PackageReceive",
    description:
      "Review a workflow file or pasted JSON, or import and export bot profiles.",
    byline: "File or paste",
    subPath: "import",
  },
] as const;

function WorkflowDiscovery() {
  const navigate = experimental_useAppNavigate();

  return (
    <section
      aria-labelledby="automations-workflow-discovery"
      className="space-y-2"
    >
      <h2
        id="automations-workflow-discovery"
        className="px-1 text-xs font-medium text-muted-foreground"
      >
        Workflow packages
      </h2>
      <ResourceBrowseGrid>
        {WORKFLOW_DISCOVERY.map((item) => (
          <ResourceBrowseCard
            readingId={item.id}
            key={item.id}
            leading={
              <Icon
                name={item.icon}
                className="size-4 text-muted-foreground"
                aria-hidden
              />
            }
            title={item.label}
            description={item.description}
            byline={item.byline}
            openLabel={`Open ${item.label}`}
            onOpen={() =>
              navigate.toPluginPanel("automations", { subPath: item.subPath })
            }
            headerAction={
              <Icon
                name="ChevronRight"
                className="size-3.5 text-subtle-foreground"
                aria-hidden
              />
            }
          />
        ))}
      </ResourceBrowseGrid>
      <Button variant="outline" size="sm" asChild>
        <UrlLink href="https://omnyohq.com/explore?type=workflow">
          Browse Marketplace
          <Icon name="ExternalLink" aria-hidden />
        </UrlLink>
      </Button>
    </section>
  );
}

type OverviewEntry = AutomationsOverviewResponse["automations"][number];

type AutomationProjectFilter = `project:${string}`;

type AutomationSortMode = "project" | "alpha";

type AutomationSortDirection = "asc" | "desc";

export type AutomationCollectionMode =
  | "profiles"
  | "installed"
  | "graphs"
  | "copies"
  | "browse";

type ReadableOverviewAutomation =
  | AutomationOverview
  | Extract<AutomationReadProblem, { problem: "missing-agent-prompt" }>;

interface AutomationDetailRoute {
  projectId: string;
  automationId: string;
}

interface AutomationDetailNavigationOptions {
  editing?: boolean;
}

function routeOf(
  automation: Pick<AutomationOverview, "id" | "projectId">,
): AutomationDetailRoute {
  return { projectId: automation.projectId, automationId: automation.id };
}

function AutomationRowLeading({
  automation,
}: {
  automation: AutomationOverview;
}) {
  if (automationErrorMessage(automation) !== null) {
    return (
      <Icon
        name="CircleX"
        className={cn(
          "text-destructive-text",
          COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
        )}
        aria-label="Failed"
      />
    );
  }

  if (automation.lastRunStatus === "running") {
    return (
      <Icon
        name="Loading"
        className={cn(
          "animate-spin text-subtle-foreground",
          COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
        )}
        aria-label="Running"
      />
    );
  }

  return (
    <Icon
      name={
        automation.execution.mode === "workflow"
          ? "Workflow"
          : automationIconName(automation)
      }
      className={cn(
        "text-muted-foreground",
        COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
      )}
      aria-hidden
    />
  );
}

export function automationProjectLabel(
  project: OverviewEntry["project"],
): string {
  return project.name;
}

function automationProjectFilterId(
  entry: OverviewEntry,
): AutomationProjectFilter {
  const projectId = entry.project.id;

  return `project:${projectId}`;
}

function isAutomationProjectFilter(
  value: string,
): value is AutomationProjectFilter {
  return value.startsWith("project:");
}

function isAutomationStatusFilter(
  value: string,
): value is AutomationStatusFilter {
  return AUTOMATION_STATUS_FILTER_OPTIONS.some((option) => option.id === value);
}

function applyAutomationSortDirection(
  result: number,
  direction: AutomationSortDirection,
): number {
  return direction === "asc" ? result : -result;
}

function automationLifecycleSortRank(automation: AutomationOverview): number {
  const oneShotLifecycle = getOneShotLifecycle({
    enabled: automation.enabled,
    trigger: automation.trigger,
    runCount: automation.runCount,
    lastRunStatus: automation.lastRunStatus,
  });

  if (oneShotLifecycle === "completed" || oneShotLifecycle === "recovered")
    return 3;

  if (!automation.enabled && oneShotLifecycle !== "running") return 2;

  if (oneShotLifecycle === "scheduled") return 1;

  return 0;
}

function AutomationRowMetadata({
  automation,
  project,
}: {
  automation: ReadableOverviewAutomation | null;
  project: OverviewEntry["project"];
}) {
  const projectLabel = automationProjectLabel(project);
  const personalProject = project.id === PERSONAL_PROJECT_ID;

  const scheduleMetadata =
    automation === null
      ? null
      : formatOverviewScheduleMetadata({
          enabled: automation.enabled,
          nextRunAt: automation.nextRunAt,
          trigger: automation.trigger,
          runCount: automation.runCount,
          lastRunStatus: automation.lastRunStatus,
        });

  const errorMessage =
    automation === null ? null : automationErrorMessage(automation);

  return (
    <ResourceMeta
      items={[
        <AutomationMetadataItem
          icon="Folder"
          iconLabel={personalProject ? `Project: ${projectLabel}` : "Project"}
          title={projectLabel}
        >
          {projectLabel}
        </AutomationMetadataItem>,
        automation !== null &&
        "execution" in automation &&
        automation.execution.mode === "workflow" ? (
          <AutomationMetadataItem icon="Workflow" iconLabel="Type">
            Workflow
          </AutomationMetadataItem>
        ) : null,
        automation !== null ? (
          <AutomationMetadataItem icon="DateTime" iconLabel="Schedule">
            {formatAutomationTrigger(automation.trigger)}
          </AutomationMetadataItem>
        ) : null,
        automation !== null && scheduleMetadata !== null ? (
          <AutomationMetadataItem
            icon={scheduleMetadata.isNextRun ? "CalendarCheckOut02" : undefined}
            iconLabel={scheduleMetadata.isNextRun ? "Next run" : undefined}
          >
            {scheduleMetadata.text}
          </AutomationMetadataItem>
        ) : null,
        errorMessage !== null ? (
          <span
            data-automation-error=""
            className="text-destructive-text"
            title={errorMessage}
          >
            {errorMessage}
          </span>
        ) : null,
        automation === null ? "The stored configuration cannot be read." : null,
      ]}
    />
  );
}

export function OverviewRow({
  automation,
  project,
  onNavigate,
  onEnabledChange,
  onRunNow,
  onDelete,
}: {
  automation: AutomationOverview;
  project: OverviewEntry["project"];
  onNavigate: (route: AutomationDetailRoute) => void;
  onEnabledChange: (
    enabled: boolean,
    route: AutomationDetailRoute,
  ) => void | Promise<void>;
  onRunNow: (route: AutomationDetailRoute) => void | Promise<void>;
  onDelete: (route: AutomationDetailRoute, name: string) => void;
}) {
  const route = routeOf(automation);

  const oneShotLifecycle = getOneShotLifecycle({
    enabled: automation.enabled,
    trigger: automation.trigger,
    runCount: automation.runCount,
    lastRunStatus: automation.lastRunStatus,
  });

  const lifecycleLocked = !oneShotLifecycleAllowsToggle(oneShotLifecycle);

  const actionItems = buildAutomationActionItems({
    onRunNow: () => {
      void onRunNow(route);
    },
    onDelete: () => onDelete(route, automation.name),
  });

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: "Open",
      icon: "ArrowUpRight",
      onSelect: () => onNavigate(route),
    },
    ...(!lifecycleLocked
      ? [
          {
            label: automation.enabled ? "Disable" : "Enable",
            icon: "Power" as const,
            onSelect: () => {
              void onEnabledChange(!automation.enabled, route);
            },
          },
        ]
      : []),
    { kind: "separator" },
    ...actionItems,
  ];

  return (
    <ResourceRow
      readingId={automation.id}
      leading={<AutomationRowLeading automation={automation} />}
      title={automation.name}
      description={
        <AutomationRowMetadata automation={automation} project={project} />
      }
      muted={lifecycleLocked}
      contextMenuLabel={automation.name}
      contextMenuItems={contextMenuItems}
      onOpen={() => onNavigate(route)}
      actions={
        <ResourceOverflowMenu
          label={`${automation.name} actions`}
          items={actionItems}
        />
      }
      actionsVisibility="always"
      persistentActions={
        <AutomationLifecycleControl
          checked={automation.enabled && !lifecycleLocked}
          disabled={lifecycleLocked}
          disabledReason={
            lifecycleLocked
              ? oneShotLifecycle === "expired"
                ? "Missed its run time. Edit to reschedule."
                : "Already ran. Edit to reschedule."
              : undefined
          }
          label={`${automation.enabled ? "Disable" : "Enable"} ${automation.name}`}
          onCheckedChange={(enabled) => {
            void onEnabledChange(enabled, route);
          }}
        />
      }
      trailingVisual={<ResourceRowDetailChevron />}
    />
  );
}

function AutomationProblemRow({
  automation,
  project,
  onNavigate,
  onDelete,
}: {
  automation: AutomationReadProblem;
  project: OverviewEntry["project"];
  onNavigate: (
    route: AutomationDetailRoute,
    options?: AutomationDetailNavigationOptions,
  ) => void;
  onDelete: (route: AutomationDetailRoute, name: string) => void;
}) {
  const repairTarget =
    automation.problem === "missing-agent-prompt" ? automation : null;

  const problemLabel = automationProblemLabel(automation);
  const route = routeOf(automation);
  const openOptions = repairTarget === null ? undefined : { editing: true };

  const runDisabledReason =
    repairTarget !== null
      ? "Add a prompt before running this automation."
      : "The stored configuration cannot be read.";

  const actionItems = buildAutomationActionItems({
    runDisabledReason,
    onRunNow: () => {},
    onDelete: () => onDelete(route, automation.name),
  });

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: repairTarget !== null ? "Repair" : "Open",
      icon: "ArrowUpRight",
      onSelect: () => onNavigate(route, openOptions),
    },
    { kind: "separator" },
    ...actionItems,
  ];

  return (
    <ResourceRow
      readingId={automation.id}
      leading={
        <Icon
          name={repairTarget !== null ? "AlertCircle" : "CircleX"}
          className={cn(
            repairTarget !== null
              ? "text-warning-text"
              : "text-destructive-text",
            COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
          )}
          aria-hidden
        />
      }
      title={automation.name}
      state={
        <span
          className={cn(
            "inline-flex shrink-0 self-center items-center whitespace-nowrap rounded-full px-2 py-0.5 text-2xs font-medium",
            repairTarget !== null
              ? "bg-warning/10 text-warning-text"
              : "bg-destructive/10 text-destructive-text",
          )}
        >
          {problemLabel}
        </span>
      }
      description={
        <AutomationRowMetadata automation={repairTarget} project={project} />
      }
      className="items-start"
      contextMenuLabel={automation.name}
      contextMenuItems={contextMenuItems}
      onOpen={() => onNavigate(route, openOptions)}
      actions={
        <ResourceOverflowMenu
          label={`${automation.name} actions`}
          items={actionItems}
        />
      }
      actionsVisibility="always"
      persistentActions={
        repairTarget !== null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onNavigate(route, { editing: true })}
          >
            Edit
          </Button>
        ) : undefined
      }
    />
  );
}

function automationProblemLabel(automation: AutomationReadProblem): string {
  return automation.problem === "missing-agent-prompt"
    ? "Prompt required"
    : "Invalid data";
}

function automationProblemSearchText(
  automation: AutomationReadProblem,
): string {
  return automation.problem === "missing-agent-prompt"
    ? `${automationProblemLabel(automation)} needs prompt missing prompt`
    : `${automationProblemLabel(automation)} invalid stored data`;
}

function matchesAutomationReadStatusFilters(
  automation: OverviewEntry["automation"],
  statusFilters: readonly AutomationStatusFilter[],
): boolean {
  if ("problem" in automation && automation.problem === "invalid-stored-data") {
    return statusFilters.length === 0;
  }

  return matchesAutomationStatusFilters(automation, statusFilters);
}

function automationSearchValues(
  automation: OverviewEntry["automation"],
  projectName: string,
): string[] {
  const values = [automation.name, projectName];

  if ("problem" in automation) {
    values.push(automationProblemSearchText(automation));

    if (automation.problem === "invalid-stored-data") return values;
  }

  values.push(formatScheduleStatusLabel(automation));
  values.push(formatAutomationTrigger(automation.trigger));

  if ("execution" in automation && automation.execution.mode === "workflow")
    values.push("Workflow");

  return values;
}

export function AutomationOverviewView({
  entries,
  error,
  onRetry,
  onOpenDetail,
  onEnabledChange,
  onRunNow,
  onDelete,
  onCreateViaChat,
  activeMode,
  onModeChange,
  libraryProjectId,
}: {
  entries: OverviewEntry[] | null;
  error: string | null;
  onRetry: () => void;
  onOpenDetail: (
    route: AutomationDetailRoute,
    options?: AutomationDetailNavigationOptions,
  ) => void;
  onEnabledChange: (
    enabled: boolean,
    route: AutomationDetailRoute,
  ) => void | Promise<void>;
  onRunNow: (route: AutomationDetailRoute) => void | Promise<void>;
  onDelete: (route: AutomationDetailRoute, name: string) => void;
  onCreateViaChat: (prompt?: string) => void;
  activeMode: AutomationCollectionMode;
  onModeChange: (mode: AutomationCollectionMode) => void;
  libraryProjectId?: string;
}) {
  const [query, setQuery] = useCollectionPreference<string>(
    "automation-query",
    "",
    (value): value is string => typeof value === "string",
  );

  const [projectFilters, setProjectFilters] = useCollectionPreference<
    AutomationProjectFilter[]
  >(
    "automation-projects",
    [],
    (value): value is AutomationProjectFilter[] =>
      Array.isArray(value) &&
      value.every(
        (item) => typeof item === "string" && isAutomationProjectFilter(item),
      ),
  );

  const [statusFilters, setStatusFilters] = useCollectionPreference<
    AutomationStatusFilter[]
  >(
    "automation-status",
    [],
    (value): value is AutomationStatusFilter[] =>
      Array.isArray(value) &&
      value.every(
        (item) => typeof item === "string" && isAutomationStatusFilter(item),
      ),
  );

  const [sortMode, setSortMode] = useCollectionPreference<AutomationSortMode>(
    "automation-sort",
    "alpha",
    (value): value is AutomationSortMode =>
      value === "alpha" || value === "project",
  );

  const [sortDirection, setSortDirection] =
    useCollectionPreference<AutomationSortDirection>(
      "automation-direction",
      "asc",
      (value): value is AutomationSortDirection =>
        value === "asc" || value === "desc",
    );

  const normalizedQuery = query.trim().toLowerCase();

  const projectCounts = useMemo(() => {
    const counts = new Map<AutomationProjectFilter, number>();

    for (const entry of entries ?? []) {
      const project = automationProjectFilterId(entry);
      counts.set(project, (counts.get(project) ?? 0) + 1);
    }

    return counts;
  }, [entries]);

  const projectBucketCount = projectCounts.size;

  const projectOptions = useMemo(() => {
    const options = new Map<AutomationProjectFilter, string>();

    for (const entry of entries ?? []) {
      options.set(
        automationProjectFilterId(entry),
        automationProjectLabel(entry.project),
      );
    }

    return [...options].map(([id, label]) => ({ id, label }));
  }, [entries]);

  useEffect(() => {
    if (entries === null) return;
    setProjectFilters((current) =>
      current.filter((project) => projectCounts.has(project)),
    );
  }, [projectCounts, entries, setProjectFilters]);
  useEffect(() => {
    if (entries !== null && sortMode === "project" && projectBucketCount <= 1) {
      setSortMode("alpha");
      setSortDirection("asc");
    }
  }, [projectBucketCount, sortMode, entries, setSortMode, setSortDirection]);

  const filteredEntries = useMemo(() => {
    if (entries === null) return [];

    return entries.filter((entry) => {
      const { automation, project } = entry;

      if (
        projectFilters.length > 0 &&
        !projectFilters.includes(automationProjectFilterId(entry))
      ) {
        return false;
      }

      if (!matchesAutomationReadStatusFilters(automation, statusFilters)) {
        return false;
      }

      return (
        normalizedQuery.length === 0 ||
        automationSearchValues(automation, project.name).some((value) =>
          value.toLowerCase().includes(normalizedQuery),
        )
      );
    });
  }, [entries, normalizedQuery, projectFilters, statusFilters]);

  const visibleEntries = useMemo(() => {
    return [...filteredEntries].sort((left, right) => {
      if ("problem" in left.automation && "problem" in right.automation) {
        return applyAutomationSortDirection(
          left.automation.name.localeCompare(right.automation.name),
          sortDirection,
        );
      }

      if ("problem" in left.automation) return -1;

      if ("problem" in right.automation) return 1;

      const lifecycleOrder =
        automationLifecycleSortRank(left.automation) -
        automationLifecycleSortRank(right.automation);

      if (lifecycleOrder !== 0) return lifecycleOrder;

      const base =
        sortMode === "project"
          ? automationProjectLabel(left.project).localeCompare(
              automationProjectLabel(right.project),
            ) || left.automation.name.localeCompare(right.automation.name)
          : left.automation.name.localeCompare(right.automation.name);

      return applyAutomationSortDirection(base, sortDirection);
    });
  }, [filteredEntries, sortDirection, sortMode]);

  const [installedViewport, setInstalledViewport] =
    useState<HTMLDivElement | null>(null);

  const installedPageSize = useResourceViewportPageSize(installedViewport);

  const installedPagination = useResourcePagination(visibleEntries, {
    pageSize: installedPageSize,
    resetKey: [
      normalizedQuery,
      projectFilters.join(","),
      statusFilters.join(","),
      sortMode,
      sortDirection,
    ].join("\u0000"),
  });

  const hasInstalledPagination =
    error === null &&
    entries !== null &&
    installedPagination.total > installedPagination.pageSize;

  const handleSortChange = useCallback(
    (nextSort: string) => {
      if (nextSort !== "project" && nextSort !== "alpha") return;

      if (nextSort === "project" && projectBucketCount <= 1) return;

      if (nextSort === sortMode) {
        setSortDirection((current) => (current === "asc" ? "desc" : "asc"));

        return;
      }

      setSortMode(nextSort);
      setSortDirection("asc");
    },
    [projectBucketCount, sortMode, setSortMode, setSortDirection],
  );

  let body: ReactNode;

  if (error !== null) {
    body = (
      <ResourceListState
        state="error"
        message="Couldn't load automations."
        onRetry={onRetry}
      />
    );
  } else if (entries === null) {
    body = <ResourceListState state="loading" message="Loading automations" />;
  } else if (entries.length === 0) {
    body = (
      <ResourceListState state="empty" message="No automations installed." />
    );
  } else if (visibleEntries.length === 0) {
    body = (
      <ResourceListState
        state="empty"
        message={
          normalizedQuery === ""
            ? "No automations match these filters."
            : projectFilters.length > 0 || statusFilters.length > 0
              ? `No automations match "${query}" with these filters.`
              : `No automations match "${query}"`
        }
      />
    );
  } else {
    body = (
      <ResourceListPanel>
        {installedPagination.items.map((entry) => {
          const { automation, project } = entry;

          return "problem" in automation ? (
            <AutomationProblemRow
              key={automation.id}
              automation={automation}
              project={project}
              onNavigate={onOpenDetail}
              onDelete={onDelete}
            />
          ) : (
            <OverviewRow
              key={automation.id}
              automation={automation}
              project={project}
              onNavigate={onOpenDetail}
              onEnabledChange={onEnabledChange}
              onRunNow={onRunNow}
              onDelete={onDelete}
            />
          );
        })}
      </ResourceListPanel>
    );
  }

  return (
    <ResourceCollectionPage
      id="automations-collection"
      bandClassName="[&_[role=tablist]]:flex-wrap"
      description="Manage scheduled automations, state machines and installed workflows."
      modes={[
        { id: "profiles", label: "My bots" },
        {
          id: "installed",
          label: "Automations",
          count: entries?.length ?? undefined,
        },
        { id: "graphs", label: "State machines" },
        { id: "copies", label: "Installed workflows" },
        { id: "browse", label: "Browse" },
      ]}
      activeMode={activeMode}
      onModeChange={onModeChange}
      actions={
        activeMode === "installed" && (
          <ResourceCreateButton
            label="New automation"
            templates={AUTOMATION_CREATE_TEMPLATES}
            onCreate={onCreateViaChat}
          />
        )
      }
    >
      {activeMode === "profiles" ? (
        <ResourceCollectionViewport>
          <BotProfiles />
        </ResourceCollectionViewport>
      ) : activeMode === "graphs" ? (
        <ResourceCollectionViewport>
          <WorkflowGraphs />
        </ResourceCollectionViewport>
      ) : activeMode === "copies" ? (
        <ResourceCollectionViewport>
          <WorkflowCopies key={libraryProjectId} projectId={libraryProjectId} />
        </ResourceCollectionViewport>
      ) : activeMode === "browse" ? (
        <ResourceCollectionViewport contentClassName="space-y-6">
          <StarterCatalog />
          <WorkflowDiscovery />
          <section
            aria-labelledby="automations-template-discovery"
            className="space-y-2"
          >
            <h2
              id="automations-template-discovery"
              className="px-1 text-xs font-medium text-muted-foreground"
            >
              Automation templates
            </h2>
            <ResourceBrowseGrid>
              {AUTOMATION_CREATE_TEMPLATES.map((template) => (
                <ResourceTemplateBrowseCard
                  key={template.label}
                  title={template.label}
                  description={template.description}
                  onUse={() => onCreateViaChat(template.prompt)}
                />
              ))}
            </ResourceBrowseGrid>
          </section>
        </ResourceCollectionViewport>
      ) : (
        <ResourceCollectionViewport
          scrollId="automations-installed-results"
          viewportRef={setInstalledViewport}
          toolbar={
            <ResourceToolbar
              searchValue={query}
              searchPlaceholder="Search automations"
              onSearchChange={setQuery}
              controls={
                <>
                  <ResourceFilterMenu
                    compact
                    groups={[
                      {
                        id: "projects",
                        label: "Projects",
                        options: projectOptions,
                        selectedValues: projectFilters,
                        onChange: (values) =>
                          setProjectFilters(
                            values.filter(isAutomationProjectFilter),
                          ),
                      },
                      {
                        id: "status",
                        label: "Status",
                        options: AUTOMATION_STATUS_FILTER_OPTIONS,
                        selectedValues: statusFilters,
                        onChange: (values) =>
                          setStatusFilters(
                            values.filter(isAutomationStatusFilter),
                          ),
                      },
                    ]}
                  />
                  <ResourceSortMenu
                    value={sortMode}
                    direction={sortDirection}
                    compact
                    options={[
                      {
                        id: "project",
                        label: "Project",
                        disabled: projectBucketCount <= 1,
                      },
                      { id: "alpha", label: "Automation name" },
                    ]}
                    onChange={handleSortChange}
                  />
                </>
              }
            />
          }
          footer={
            hasInstalledPagination ? (
              <ResourcePagination
                page={installedPagination.page}
                pageSize={installedPagination.pageSize}
                total={installedPagination.total}
                visibleCount={installedPagination.visibleCount}
                onPageChange={installedPagination.setPage}
                scrollTargetId="automations-installed-results"
              />
            ) : undefined
          }
        >
          {body}
        </ResourceCollectionViewport>
      )}
    </ResourceCollectionPage>
  );
}
