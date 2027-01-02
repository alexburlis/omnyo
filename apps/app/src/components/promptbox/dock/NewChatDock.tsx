import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import {
  Command,
  CommandInput,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandEmpty,
} from "@omnyo/shared-ui/command";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getSettingsProjectRoutePath } from "@/lib/route-paths";
import {
  GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
  PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
  PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
} from "@omnyo/client-core";
import {
  findLocalPathProjectSourceForHost,
  PERSONAL_PROJECT_ID,
  type Host,
} from "@omnyo/domain";
import type {
  MachineChoice as MachineRoutingChoice,
  SystemEnvironmentProvider,
} from "@omnyo/server-contract";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { FIELD_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon, type BuiltinIconName } from "@omnyo/shared-ui/icon";
import {
  MachinePlatformIcon,
  PLATFORM_LABELS,
} from "@omnyo/shared-ui/machine-platform-icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { providerDisabledReason } from "@/components/pickers/environment-provider-scope";
import { MachineRoutingControl } from "@/components/pickers/MachineRoutingControl";
import type { ReuseThreadOption } from "@/components/pickers/ReuseEnvironmentPicker";
import { ProjectSelector } from "@/components/pickers/ProjectSelector";
import { ProjectIcon } from "@/components/sidebar/ProjectFace";
import { appToast } from "@/components/ui/app-toast";
import { useProjectSourceBranches } from "@/hooks/queries/project-queries";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { useComposerShortcutCapture } from "@/components/commands/composer-shortcut-capture";
import type {
  NewThreadEnvironmentConfig,
  NewThreadProjectConfig,
  NewThreadWorktreeConfig,
} from "@/components/promptbox/NewThreadPromptBox";
import {
  buildNewChatHostlessProviders,
  buildNewChatMachines,
  type NewChatHostlessProvider,
  type NewChatMachineOption,
} from "./new-chat-machines";
import {
  describeCheckoutBranch,
  describeMachineSwitch,
  wherePickSelection,
  type NewChatDockConfig,
  type NewChatWhere,
  type NewChatWorkspace,
  type WherePick,
} from "./new-chat-where";
import { adjacentProject, LAUNCHER_PROJECT_CELLS } from "./project-ranking";
import { useWorktreeList, type WorktreeRow } from "./useWorktreeList";

const CORE_WORKSPACE_PROVIDER_IDS: ReadonlySet<string> = new Set([
  PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
  GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
  PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
]);

const NO_INPUTS_CONTROL_PROVIDER_IDS: ReadonlySet<string> = new Set();

const WORKTREE_SEARCH_MIN_ROWS = 6;

const SELECTION_FAILED_MESSAGE = "Couldn't change where this chat runs.";

const CHIP_CLASS_NAME = cn(
  "inline-flex h-7.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs text-muted-foreground outline-none",
  "hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
  "aria-pressed:bg-state-active aria-pressed:font-medium aria-pressed:text-foreground",
  "aria-expanded:bg-state-active aria-expanded:text-foreground",
  "disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent",
  CONTROL_HOVER_TRANSITION,
);

const COMPACT_CHIP_CLASS_NAME = cn(CHIP_CLASS_NAME, "h-8.5 rounded-xl px-3");

const PROJECT_COMMANDS = [
  "newChat.previousProject",
  "newChat.nextProject",
] as const;

const CELL_CLASS_NAME = cn(
  "new-chat-choice flex min-w-0 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground outline-none",
  "hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  "aria-pressed:bg-state-active aria-pressed:font-medium aria-expanded:bg-state-active disabled:cursor-default disabled:opacity-60",
  CONTROL_HOVER_TRANSITION,
);

const MENU_ROW_CLASS_NAME = cn(
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none max-md:gap-2.5 max-md:rounded-xl max-md:px-3 max-md:py-2.5 max-md:text-sm",
  "hover:bg-state-hover focus-visible:bg-state-hover disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent",
);

export type NewChatDockVariant = "default" | "compact-above";

export type NewChatDockPlacement = "below" | "above" | "external";

export interface NewChatDockPanelProps {
  dock: NewChatDockConfig;
  project: NewThreadProjectConfig;
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  environmentProviderInputsSlot: ReactNode;
  machineProviderInputsSlot: ReactNode;
  variant?: NewChatDockVariant;
}

export interface NewChatDockProps {
  dock?: NewChatDockConfig;
  project: NewThreadProjectConfig;
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  children: ReactNode;
  environmentProviderInputsSlot: ReactNode;
  machineProviderInputsSlot: ReactNode;
  placement?: NewChatDockPlacement;
  variant?: NewChatDockVariant;
}

type KeepEditorFocus = ((event: MouseEvent) => void) | undefined;

function preventEditorBlur(event: MouseEvent) {
  event.preventDefault();
}

function useHostScopedPicks() {
  const pending = useRef(0);

  return (action: () => unknown) => {
    if (pending.current > 0) return;
    pending.current += 1;

    void (async () => {
      try {
        await action();
      } catch {
        appToast.error(SELECTION_FAILED_MESSAGE);
      } finally {
        pending.current -= 1;
      }
    })();
  };
}

export const NewChatDockPanel = memo(function NewChatDockPanel({
  dock,
  project,
  environment,
  worktree,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
  variant = "default",
}: NewChatDockPanelProps) {
  const isPointerCoarse = usePointerCoarse();
  const keepEditorFocus = isPointerCoarse ? undefined : preventEditorBlur;
  const runHostScoped = useHostScopedPicks();
  const projectless = project.value === null;
  const isCompactAbove = variant === "compact-above";

  const pickProject = (projectId: string | null) => {
    if (projectId !== project.value) shellHaptic("selection");
    runHostScoped(() => project.onChange(projectId));
  };

  const names = useMemo(
    () => new Map(project.projects.map((entry) => [entry.id, entry.name])),
    [project.projects],
  );

  const ranked = useMemo(
    () => orderedProjectIds(dock.rankedProjectIds, names),
    [dock.rankedProjectIds, names],
  );

  const machineRouting = environment.machineRouting;

  const pickRouting = (choice: MachineRoutingChoice) => {
    if (!machineRouting || choice === machineRouting.choice) return;
    shellHaptic("selection");
    runHostScoped(() => machineRouting.onChange(choice));
  };

  const pickWhere = (pick: WherePick) => {
    if (
      pick.kind === "host" &&
      dock.where.machine.kind === "host" &&
      dock.where.machine.hostId === pick.hostId
    ) {
      pickRouting("explicit");

      return;
    }

    const selection = wherePickSelection(
      dock.where,
      pick,
      dock.defaultThreadMachineId,
      machineRouting?.choice,
    );

    if (selection === null) return;
    shellHaptic("selection");
    runHostScoped(() => dock.select(selection));
  };

  const [lane, setLane] = useState<"project" | "machine">("project");
  const [searching, setSearching] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const targets = whereOptions(dock.where, projectless, environment);
  const localHostId = environment.machines?.localDaemonHostId ?? null;

  const choices = machineChoices({
    where: dock.where,
    automatic: machineRouting?.choice === "default",
    rows: targets.rows ?? [],
    hostless: targets.hostless,
    onPickHost: (hostId) => pickWhere({ kind: "host", hostId }),
    onPickHostless: (providerId) => pickWhere({ kind: "hostless", providerId }),
    onSetup: (host) => environment.onRequestMachineSetup?.(host),
  });

  const selectedMachine = choices.find((choice) => choice.selected);

  const selectedProject =
    project.value === null
      ? "No project"
      : (names.get(project.value) ?? "Projects");

  const machineLabel = selectedMachine?.name ?? targets.host?.name ?? "Machine";

  const closeSearch = () => {
    setSearching(false);

    const editor = dockRef.current?.parentElement?.querySelector<HTMLElement>(
      '[contenteditable="true"],textarea',
    );

    if (editor) editor.focus({ preventScroll: true });
    else
      requestAnimationFrame(() =>
        dockRef.current
          ?.querySelector<HTMLElement>("[data-find-destinations]")
          ?.focus({ preventScroll: true }),
      );
  };

  return (
    <div
      ref={dockRef}
      data-new-chat-dock=""
      data-new-chat-dock-variant={isCompactAbove ? "compact-above" : undefined}
      className={cn(
        "@container/dock min-w-0 select-none",
        isCompactAbove
          ? "new-chat-glass omnyo-compact-new-chat-dock rounded-[20px] bg-(--material-raised) p-2.5 shadow-(--material-shadow-raised)"
          : "pt-2",
      )}
    >
      {searching ? (
        <DestinationSearch
          project={project}
          choices={choices}
          localHostId={localHostId}
          disabled={targets.disabled}
          close={closeSearch}
          pickProject={(id) => {
            pickProject(id);
            setLane("project");
          }}
          pickMachine={(choice) => {
            choice.pick();
            setLane("machine");
          }}
        />
      ) : (
        <>
          <div className="new-chat-switch">
            <button
              type="button"
              aria-pressed={lane === "project"}
              aria-label={`Choose project: ${selectedProject}`}
              className={CELL_CLASS_NAME}
              onMouseDown={keepEditorFocus}
              onClick={() => setLane("project")}
            >
              {project.value ? (
                <ProjectIcon
                  projectId={project.value}
                  className="size-4 shrink-0 rounded"
                />
              ) : (
                <Icon name="Folder" className="size-4" aria-hidden />
              )}
              <span className="truncate">{selectedProject}</span>
            </button>
            <button
              type="button"
              aria-pressed={lane === "machine"}
              aria-label={`Choose machine: ${machineLabel}`}
              className={CELL_CLASS_NAME}
              onMouseDown={keepEditorFocus}
              onClick={() => setLane("machine")}
            >
              <MachineChoiceIcon
                choice={
                  selectedMachine ??
                  choices.find(
                    (choice) => choice.row?.host.id === targets.host?.id,
                  )
                }
                localHostId={localHostId}
                className="size-4"
              />
              <span className="truncate">{machineLabel}</span>
            </button>
            <button
              type="button"
              data-find-destinations=""
              aria-label="Search destinations"
              className={CHIP_CLASS_NAME}
              onClick={() => setSearching(true)}
            >
              <Icon name="Search" className="size-4" aria-hidden />
            </button>
          </div>
          <div className="new-chat-columns" data-lane={lane}>
            <ProjectDock
              rankedProjectIds={ranked}
              names={names}
              project={project}
              keepEditorFocus={keepEditorFocus}
              onPick={pickProject}
            />
            <div className="new-chat-lane">
              <div className="new-chat-heading">
                <span>Machine</span>
                <button
                  type="button"
                  className={CHIP_CLASS_NAME}
                  aria-label="Find machine or project"
                  onClick={() => setSearching(true)}
                >
                  <Icon name="Search" className="size-3.5" aria-hidden />
                </button>
              </div>
              <MachineMenu
                choices={choices}
                localHostId={localHostId}
                loading={targets.rows === null}
                disabled={targets.disabled}
                keepEditorFocus={keepEditorFocus}
              />
              <WhereLine
                targets={targets}
                where={dock.where}
                projectId={project.value}
                worktreeOptions={worktree.options}
                keepEditorFocus={keepEditorFocus}
                onPick={pickWhere}
                environmentProviderInputsSlot={environmentProviderInputsSlot}
                machineProviderInputsSlot={machineProviderInputsSlot}
                variant={variant}
              />
              {machineRouting ? (
                <MachineRoutingControl
                  {...machineRouting}
                  onChange={pickRouting}
                />
              ) : null}
              <MachineSwitchNote
                where={dock.where}
                project={project}
                environment={environment}
                defaultThreadMachineId={dock.defaultThreadMachineId}
                variant={variant}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
});

function DestinationSearch({
  project,
  choices,
  localHostId,
  disabled,
  close,
  pickProject,
  pickMachine,
}: {
  project: NewThreadProjectConfig;
  choices: MachineChoice[];
  localHostId: string | null;
  disabled: boolean;
  close: () => void;
  pickProject: (id: string | null) => void;
  pickMachine: (choice: MachineChoice) => void;
}) {
  return (
    <Command className="h-auto bg-transparent" label="Search destinations" loop>
      <div className="flex items-center [&>div]:min-w-0 [&>div]:flex-1">
        <CommandInput
          autoFocus
          aria-label="Search projects or machines"
          placeholder="Search projects or machines…"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        />
        <button
          type="button"
          data-end-destination-search=""
          className={CHIP_CLASS_NAME}
          aria-label="Return to message"
          onClick={close}
        >
          <Icon name="X" aria-hidden className="size-4" />
        </button>
      </div>
      <CommandList className="new-chat-results">
        <CommandEmpty>No matching projects or machines.</CommandEmpty>
        <CommandGroup heading="Projects">
          {project.projects.map(({ id, name }) => (
            <CommandItem
              key={id}
              value={`project-${id}`}
              keywords={[name]}
              disabled={project.disabled}
              onSelect={() => {
                close();
                pickProject(id);
              }}
            >
              <ProjectIcon projectId={id} className="size-4 shrink-0 rounded" />
              <span className="truncate">{name}</span>
              {project.value === id && (
                <Icon aria-hidden name="Check" className="ml-auto" />
              )}
            </CommandItem>
          ))}
          {project.allowNoProject && (
            <CommandItem
              value="No project"
              disabled={project.disabled}
              onSelect={() => {
                close();
                pickProject(null);
              }}
            >
              <Icon name="Folder" aria-hidden />
              No project
            </CommandItem>
          )}
        </CommandGroup>
        <CommandGroup heading="Machines">
          {choices.map((choice) => (
            <CommandItem
              key={choice.key}
              value={choice.key}
              keywords={[choice.name, machineDescription(choice) ?? ""]}
              disabled={disabled || choice.disabled}
              onSelect={() => {
                close();
                pickMachine(choice);
              }}
            >
              <MachineChoiceIcon
                choice={choice}
                localHostId={localHostId}
                className="size-4"
              />
              <span className="truncate">{choice.name}</span>
              <MachineState choice={choice} />
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

function orderedProjectIds(
  ranked: readonly string[],
  names: ReadonlyMap<string, string>,
) {
  const ids = new Set(ranked.filter((id) => names.has(id)));

  for (const id of names.keys()) ids.add(id);

  return [...ids];
}

export const NewChatDock = memo(function NewChatDock({
  dock,
  project,
  environment,
  worktree,
  children,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
  placement = "below",
  variant = "default",
}: NewChatDockProps) {
  const runHostScoped = useHostScopedPicks();

  const pickProject = (projectId: string | null) =>
    runHostScoped(() => project.onChange(projectId));

  const names = useMemo(
    () => new Map(project.projects.map((entry) => [entry.id, entry.name])),
    [project.projects],
  );

  const ranked = useMemo(
    () => orderedProjectIds(dock?.rankedProjectIds ?? [], names),
    [dock?.rankedProjectIds, names],
  );

  const captureProject = useComposerShortcutCapture(
    PROJECT_COMMANDS,
    (command) => {
      if (project.disabled || project.isLoading) return false;

      const next = adjacentProject(
        ranked,
        project.value,
        command === "newChat.nextProject" ? 1 : -1,
      );

      if (next === undefined || next === project.value) return false;
      pickProject(next);

      return true;
    },
  );

  if (!dock || placement === "external") {
    return (
      <div onKeyDownCapture={captureProject} className="min-w-0">
        {children}
      </div>
    );
  }

  const panel = (
    <NewChatDockPanel
      dock={dock}
      project={project}
      environment={environment}
      worktree={worktree}
      environmentProviderInputsSlot={environmentProviderInputsSlot}
      machineProviderInputsSlot={machineProviderInputsSlot}
      variant={variant}
    />
  );

  return (
    <div onKeyDownCapture={captureProject} className="min-w-0">
      {placement === "above" ? panel : null}
      {children}
      {placement === "below" ? panel : null}
    </div>
  );
});

function DockProjectSettingsMenuItem({ projectId }: { projectId: string }) {
  const navigate = useNavigate();

  return (
    <ContextMenuItem
      onSelect={() => void navigate(getSettingsProjectRoutePath(projectId))}
    >
      <Icon name="Settings" aria-hidden="true" />
      Project settings
    </ContextMenuItem>
  );
}

function ProjectDock({
  rankedProjectIds,
  names,
  project,
  keepEditorFocus,
  onPick,
}: {
  rankedProjectIds: readonly string[];
  names: ReadonlyMap<string, string>;
  project: NewThreadProjectConfig;
  keepEditorFocus: KeepEditorFocus;
  onPick: (projectId: string | null) => void;
}) {
  const inRouter = useInRouterContext();

  const selectedRow = useRef<HTMLButtonElement>(null);
  const selectedIndex = rankedProjectIds.indexOf(project.value ?? "");

  useLayoutEffect(() => {
    const row = selectedRow.current;
    const list = row?.parentElement;

    if (!row || !list) return;

    // INVARIANT: Reveal keyboard picks without scrolling the surrounding prompt.
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;

    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [project.value, selectedIndex]);

  return (
    <div
      role="group"
      aria-label="Projects"
      className="new-chat-lane new-chat-projects"
    >
      <div className="new-chat-heading">
        <span>Projects</span>
        <ProjectSelector
          projects={project.projects}
          value={project.value}
          onChange={onPick}
          allowNoProject={project.allowNoProject ?? false}
          createProject={project.createProject}
          disabled={project.disabled}
          isLoading={project.isLoading}
          trigger={{
            kind: "custom",
            element: (
              <button
                type="button"
                aria-label="Browse all projects"
                disabled={project.disabled}
                className={CHIP_CLASS_NAME}
              >
                <Icon name="Search" className="size-3.5" aria-hidden />
                All {names.size}
              </button>
            ),
          }}
        />
      </div>
      <div className="new-chat-project-list">
        {project.value === null && project.allowNoProject && (
          <button
            type="button"
            className={CELL_CLASS_NAME}
            aria-pressed="true"
            disabled={project.disabled}
            onMouseDown={keepEditorFocus}
            onClick={() => onPick(null)}
          >
            <Icon name="Folder" className="size-4 shrink-0" aria-hidden /> No
            project <Icon name="Check" className="ml-auto size-4" aria-hidden />
          </button>
        )}
        {rankedProjectIds.length === 0 && (
          <span
            role="status"
            className="px-2.5 py-2 text-sm text-muted-foreground"
          >
            {project.isLoading ? "Loading projects…" : "No projects yet."}
          </span>
        )}
        {rankedProjectIds.map((projectId) => {
          const projectName = names.get(projectId) ?? "Project";

          return (
            <ContextMenu key={projectId}>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  ref={project.value === projectId ? selectedRow : undefined}
                  title={projectName}
                  aria-pressed={project.value === projectId}
                  disabled={project.disabled}
                  onMouseDown={keepEditorFocus}
                  onClick={() => onPick(projectId)}
                  className={CELL_CLASS_NAME}
                >
                  <ProjectIcon
                    projectId={projectId}
                    className="size-4.5 shrink-0 rounded-md"
                  />
                  <span className="min-w-0 truncate">{projectName}</span>
                  {project.value === projectId && (
                    <Icon
                      aria-hidden
                      name="Check"
                      className="ml-auto size-4 shrink-0"
                    />
                  )}
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent
                size="compact"
                aria-label={truncateMenuLabel(`${projectName} options`)}
              >
                <ContextMenuItem
                  disabled={project.disabled}
                  onSelect={() => onPick(projectId)}
                >
                  <Icon name="Check" aria-hidden="true" />
                  {truncateMenuLabel(`Select ${projectName}`)}
                </ContextMenuItem>
                <ContextMenuItem
                  onSelect={() => {
                    void copyToClipboardWithToast(projectName, {
                      successMessage: "Copied project name",
                    });
                  }}
                >
                  <Icon name="Copy" aria-hidden="true" />
                  Copy project name
                </ContextMenuItem>
                {inRouter && projectId !== PERSONAL_PROJECT_ID ? (
                  <>
                    <ContextMenuSeparator />
                    <DockProjectSettingsMenuItem projectId={projectId} />
                  </>
                ) : null}
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}

function selectedHost(where: NewChatWhere, hosts: readonly Host[]) {
  if (where.machine.kind !== "host") return null;

  const hostId = where.machine.hostId;

  return hosts.find((host) => host.id === hostId) ?? null;
}

function whereOptions(
  where: NewChatWhere,
  projectless: boolean,
  environment: NewThreadEnvironmentConfig,
) {
  const machines = environment.machines ?? null;
  const hosts = machines?.hosts ?? [];
  const host = selectedHost(where, hosts);

  const inputsControlProviderIds =
    environment.inputsControlProviderIds ?? NO_INPUTS_CONTROL_PROVIDER_IDS;

  const providers = (environment.providers ?? []).filter(
    (provider) => provider.requires.projectless === projectless,
  );

  const hostProviders =
    host === null
      ? []
      : (environment.providersByHostId?.get(host.id) ?? []).filter(
          (provider) =>
            provider.requires.projectless === projectless &&
            providerDisabledReason(provider, inputsControlProviderIds) === null,
        );

  const newWorktreeAvailable = hostProviders.some(
    (provider) => provider.id === GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
  );

  const otherProviders = hostProviders.filter(
    (provider) =>
      provider.machineProviderId === null &&
      !CORE_WORKSPACE_PROVIDER_IDS.has(provider.id),
  );

  const selectedProvider =
    where.workspace.kind === "provider"
      ? providers.find(
          (provider) =>
            where.workspace.kind === "provider" &&
            provider.id === where.workspace.providerId,
        )
      : undefined;

  const rows =
    machines === null
      ? null
      : buildNewChatMachines({
          hosts: machines.hosts,
          localDaemonHostId: machines.localDaemonHostId,
          sources: environment.sources,
          providersByHostId: environment.providersByHostId,
          inputsControlProviderIds,
          projectless,
          canRequestSetup:
            !projectless && environment.onRequestMachineSetup !== undefined,
          now: Date.now(),
        });

  const hostless = buildNewChatHostlessProviders({
    providers,
    projectless,
    inputsControlProviderIds,
  });

  const disabled = environment.disabled === true;

  return {
    host,
    newWorktreeAvailable,
    otherProviders,
    selectedProvider,
    rows,
    hostless,
    disabled,
  };
}

function WhereLine({
  where,
  projectId,
  targets,
  worktreeOptions,
  keepEditorFocus,
  onPick,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
  variant = "default",
}: {
  where: NewChatWhere;
  projectId: string | null;
  targets: ReturnType<typeof whereOptions>;
  worktreeOptions: readonly ReuseThreadOption[];
  keepEditorFocus: KeepEditorFocus;
  onPick: (pick: WherePick) => void;
  environmentProviderInputsSlot: ReactNode;
  machineProviderInputsSlot: ReactNode;
  variant?: NewChatDockVariant;
}) {
  const isCompactAbove = variant === "compact-above";

  const {
    host,
    newWorktreeAvailable,
    otherProviders,
    selectedProvider,
    disabled,
  } = targets;

  return (
    <div
      data-new-chat-where=""
      className={cn(
        "new-chat-workspace flex flex-wrap items-center empty:hidden",
        isCompactAbove ? "gap-1.5" : "gap-1",
      )}
    >
      {host !== null && projectId !== null ? (
        <>
          <span className="w-full px-2 text-xs text-muted-foreground">
            Workspace
          </span>
          <WorkspaceMenu
            projectId={projectId}
            host={host}
            workspace={where.workspace}
            worktreeOptions={worktreeOptions}
            newWorktreeAvailable={newWorktreeAvailable}
            otherProviders={otherProviders}
            disabled={disabled}
            onPick={(workspace) => onPick({ kind: "workspace", workspace })}
            variant={variant}
          />
          {newWorktreeAvailable ? (
            <button
              type="button"
              aria-pressed={where.workspace.kind === "new-worktree"}
              disabled={disabled}
              onMouseDown={keepEditorFocus}
              onClick={() =>
                onPick({
                  kind: "workspace",
                  workspace:
                    where.workspace.kind === "new-worktree"
                      ? { kind: "checkout" }
                      : { kind: "new-worktree" },
                })
              }
              className={
                isCompactAbove ? COMPACT_CHIP_CLASS_NAME : CHIP_CLASS_NAME
              }
            >
              <Icon name="GitBranch" className="size-3.5" aria-hidden />
              New worktree
            </button>
          ) : null}
        </>
      ) : null}
      {selectedProvider !== undefined && selectedProvider.inputs !== null
        ? environmentProviderInputsSlot
        : null}
      {selectedProvider?.machineInputs !== undefined &&
      selectedProvider.machineInputs !== null
        ? machineProviderInputsSlot
        : null}
    </div>
  );
}

interface MachineChoice {
  key: string;
  name: string;
  row?: NewChatMachineOption;
  selected: boolean;
  disabled: boolean;
  detail: string | null;
  pick: () => void;
}

function machineStatusIcon(
  state: NewChatMachineOption["state"],
): BuiltinIconName | null {
  switch (state) {
    case "offline":
      return "CloudOff";
    case "unavailable":
      return "Unavailable";
    case "setup":
      return "Plus";
    case "ready":
      return null;
  }
}

function MachineChoiceIcon({
  choice,
  localHostId,
  className,
}: {
  choice: MachineChoice | undefined;
  localHostId: string | null;
  className: string;
}) {
  if (!choice?.row) {
    return (
      <Icon
        name={choice ? "Cloud" : "ChevronDown"}
        className={className}
        aria-hidden
      />
    );
  }

  const { host, state } = choice.row;
  const status = machineStatusIcon(state);

  if (!host.platform || host.platform === "unknown") {
    const icon =
      status ?? (host.id === localHostId ? "Laptop" : "ComputerCloud");

    return <Icon name={icon} className={className} aria-hidden />;
  }

  return (
    <span
      className={cn("relative inline-flex shrink-0", className)}
      aria-hidden
    >
      <MachinePlatformIcon platform={host.platform} className="size-full" />
      {status ? (
        <Icon
          name={status}
          className="absolute -bottom-1 -right-1 size-3 rounded-full bg-background"
        />
      ) : null}
    </span>
  );
}

function machineDescription(choice: MachineChoice) {
  const platform = choice.row?.host.platform;
  const label = platform && PLATFORM_LABELS[platform];

  return label && choice.detail
    ? `${label} · ${choice.detail}`
    : (label ?? choice.detail ?? undefined);
}

function machineChoices({
  where,
  automatic,
  rows,
  hostless,
  onPickHost,
  onPickHostless,
  onSetup,
}: {
  where: NewChatWhere;
  automatic: boolean;
  rows: readonly NewChatMachineOption[];
  hostless: readonly NewChatHostlessProvider[];
  onPickHost: (hostId: string) => void;
  onPickHostless: (providerId: string) => void;
  onSetup: (host: Host) => void;
}): MachineChoice[] {
  return [
    ...rows.map((row): MachineChoice => {
      const selected =
        !automatic &&
        where.machine.kind === "host" &&
        where.machine.hostId === row.host.id;

      return {
        key: `host:${row.host.id}`,
        name: row.host.name,
        row,
        selected,
        disabled: row.state === "offline" || row.state === "unavailable",
        detail: row.title,
        pick: () => {
          if (row.state === "setup") onSetup(row.host);
          else if (!selected) onPickHost(row.host.id);
        },
      };
    }),
    ...hostless.map(({ provider, disabledReason }): MachineChoice => {
      const selected =
        where.machine.kind === "hostless" &&
        where.machine.providerId === provider.id;

      return {
        key: `provider:${provider.id}`,
        name: provider.displayName,
        selected,
        disabled: disabledReason !== null,
        detail: disabledReason,
        pick: () => {
          if (!selected) onPickHostless(provider.id);
        },
      };
    }),
  ];
}

function MachineState({ choice }: { choice: MachineChoice }) {
  if (choice.selected)
    return (
      <Icon name="Check" aria-hidden className="ml-auto size-4 shrink-0" />
    );

  if (!choice.detail) return null;

  const label =
    choice.row?.state === "setup"
      ? "Set up"
      : choice.row?.state === "offline"
        ? "Offline"
        : "Unavailable";

  return (
    <span
      aria-hidden
      className="ml-auto shrink-0 text-xs text-muted-foreground"
    >
      {label}
    </span>
  );
}

function MachineMenu({
  choices,
  localHostId,
  loading,
  disabled,
  keepEditorFocus,
}: {
  choices: MachineChoice[];
  localHostId: string | null;
  loading: boolean;
  disabled: boolean;
  keepEditorFocus: KeepEditorFocus;
}) {
  if (loading) {
    return (
      <span role="status" className="self-center text-xs text-muted-foreground">
        Loading machines…
      </span>
    );
  }

  if (!choices.length) {
    return (
      <span role="status" className="self-center text-xs text-muted-foreground">
        No machines available
      </span>
    );
  }

  const visible =
    choices.length > LAUNCHER_PROJECT_CELLS + 1
      ? choices.slice(0, LAUNCHER_PROJECT_CELLS)
      : choices;

  const overflow = choices.slice(visible.length);
  const hiddenSelection = overflow.find((choice) => choice.selected);

  return (
    <div role="group" aria-label="Machines">
      {visible.map((choice) => (
        <button
          key={choice.key}
          type="button"
          className={CELL_CLASS_NAME}
          aria-label={`Machine: ${choice.name}`}
          aria-description={machineDescription(choice)}
          aria-pressed={choice.selected}
          disabled={disabled || choice.disabled}
          onMouseDown={keepEditorFocus}
          onClick={choice.pick}
        >
          <MachineChoiceIcon
            localHostId={localHostId}
            choice={choice}
            className="size-4 shrink-0"
          />
          <span
            className="min-w-0 truncate"
            title={[choice.name, machineDescription(choice)]
              .filter(Boolean)
              .join(" · ")}
          >
            {choice.name}
          </span>
          <MachineState choice={choice} />
        </button>
      ))}
      {overflow.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <button
              type="button"
              className={CELL_CLASS_NAME}
              aria-label={
                hiddenSelection
                  ? `More machines: ${hiddenSelection.name}`
                  : "More machines"
              }
              aria-description={
                hiddenSelection && machineDescription(hiddenSelection)
              }
              aria-pressed={hiddenSelection !== undefined}
              onMouseDown={keepEditorFocus}
            >
              <MachineChoiceIcon
                localHostId={localHostId}
                choice={hiddenSelection}
                className="size-4 shrink-0"
              />
              <span className="min-w-0 truncate">
                {hiddenSelection?.name ?? "More"}
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="center"
            mobileTitle="Machine"
            className="max-w-[min(90vw,28rem)] min-w-60"
          >
            {overflow.map((choice) => (
              <DropdownMenuItem
                key={choice.key}
                disabled={disabled || choice.disabled}
                aria-description={machineDescription(choice)}
                onSelect={choice.pick}
              >
                <MachineChoiceIcon
                  localHostId={localHostId}
                  choice={choice}
                  className="size-4 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">{choice.name}</span>
                {choice.detail ? (
                  <span className="max-w-40 truncate text-xs text-subtle-foreground">
                    {choice.detail}
                  </span>
                ) : null}
                {choice.selected ? (
                  <Icon
                    name="Check"
                    className="size-3.5 shrink-0"
                    aria-hidden
                  />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function pathName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path;
}

function rowLabel(row: WorktreeRow): string {
  return row.kind === "environment"
    ? row.label
    : (row.branch ?? pathName(row.path));
}

function rowMatches(row: WorktreeRow, query: string): boolean {
  const needle = query.trim().toLowerCase();

  if (needle === "") return true;

  return [rowLabel(row), row.branch ?? "", row.path ?? ""].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

function environmentLabel(
  worktreeOptions: readonly ReuseThreadOption[],
  environmentId: string,
): string {
  const option = worktreeOptions.find(
    (candidate) => candidate.environmentId === environmentId,
  );

  return option?.name ?? option?.branchName ?? "Environment";
}

function workspaceLabel({
  workspace,
  checkoutLabel,
  baseBranch,
  worktreeOptions,
  providers,
}: {
  workspace: NewChatWorkspace;
  checkoutLabel: string;
  baseBranch: string;
  worktreeOptions: readonly ReuseThreadOption[];
  providers: readonly SystemEnvironmentProvider[];
}): string {
  switch (workspace.kind) {
    case "checkout":
      return checkoutLabel;
    case "new-worktree":
      return baseBranch;
    case "local-worktree":
      return pathName(workspace.path);
    case "environment":
      return environmentLabel(worktreeOptions, workspace.environmentId);
    case "provider":
      return (
        providers.find((provider) => provider.id === workspace.providerId)
          ?.displayName ?? "Environment"
      );
    case "personal":
      return "Personal workspace";
  }
}

function WorkspaceMenu({
  projectId,
  host,
  workspace,
  worktreeOptions,
  newWorktreeAvailable,
  otherProviders,
  disabled,
  onPick,
  variant = "default",
}: {
  projectId: string;
  host: Host;
  workspace: NewChatWorkspace;
  worktreeOptions: readonly ReuseThreadOption[];
  newWorktreeAvailable: boolean;
  otherProviders: readonly SystemEnvironmentProvider[];
  disabled: boolean;
  onPick: (workspace: Exclude<NewChatWorkspace, { kind: "personal" }>) => void;
  variant?: NewChatDockVariant;
}) {
  const isCompactAbove = variant === "compact-above";
  const [open, setOpen] = useState(false);
  const [prefetched, setPrefetched] = useState(false);
  const [branchesDeferredReady, setBranchesDeferredReady] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open || branchesDeferredReady) return;

    if (
      typeof window !== "undefined" &&
      typeof window.requestIdleCallback === "function"
    ) {
      const id = window.requestIdleCallback(
        () => setBranchesDeferredReady(true),
        { timeout: 1500 },
      );

      return () => window.cancelIdleCallback(id);
    }

    const timer = window.setTimeout(() => setBranchesDeferredReady(true), 250);

    return () => window.clearTimeout(timer);
  }, [branchesDeferredReady, open]);

  const branches = useProjectSourceBranches(projectId, host.id, {
    limit: 1,
    enabled: open || branchesDeferredReady || prefetched,
  });

  const list = useWorktreeList({
    projectId,
    hostId: host.id,
    hostName: host.name,
    environments: worktreeOptions,
    enabled: open || prefetched,
  });

  const checkout = branches.data?.checkout;

  const checkoutBranch =
    checkout === undefined ? null : describeCheckoutBranch(checkout);

  const checkoutLabel = checkoutBranch?.label ?? "Checkout";

  const baseBranch =
    branches.data?.defaultWorktreeBaseBranch ??
    branches.data?.defaultBranch ??
    checkoutLabel;

  const label = workspaceLabel({
    workspace,
    checkoutLabel,
    baseBranch,
    worktreeOptions,
    providers: otherProviders,
  });

  const visibleRows = list.rows.filter((row) => rowMatches(row, query));

  const choose = (next: Exclude<NewChatWorkspace, { kind: "personal" }>) => {
    setOpen(false);
    setQuery("");
    onPick(next);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);

    if (!nextOpen) setQuery("");
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={`Start in: ${label}`}
          onPointerEnter={() => setPrefetched(true)}
          onFocus={() => setPrefetched(true)}
          className={isCompactAbove ? COMPACT_CHIP_CLASS_NAME : CHIP_CLASS_NAME}
        >
          <Icon
            name={
              workspace.kind === "local-worktree" ||
              workspace.kind === "environment"
                ? "FolderGit"
                : "GitBranch"
            }
            className="size-3.5"
            aria-hidden
          />
          <span
            className="max-w-40 truncate"
            title={checkoutBranch?.title ?? undefined}
          >
            {label}
          </span>
          <Icon
            name="ChevronDown"
            className="size-3 text-subtle-foreground"
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        aria-label="Start in"
        mobileTitle="Start in"
        mobileClassName="omnyo-glass-sheet rounded-t-[24px] border-x-0 border-b-0 border-t border-(--material-line) shadow-(--material-shadow-float)"
        className="w-72 p-1.5 max-md:w-full max-md:px-2 max-md:pt-1 max-md:pb-3"
      >
        <MenuHeading>Start in</MenuHeading>
        <MenuRow
          icon="GitBranch"
          label={checkoutLabel}
          detail="Checkout"
          selected={workspace.kind === "checkout"}
          onSelect={() => choose({ kind: "checkout" })}
        />
        {newWorktreeAvailable ? (
          <MenuRow
            icon="GitBranch"
            label={`New worktree from ${baseBranch}`}
            detail={null}
            selected={workspace.kind === "new-worktree"}
            onSelect={() => choose({ kind: "new-worktree" })}
          />
        ) : null}
        <MenuHeading>Worktrees</MenuHeading>
        {list.rows.length > WORKTREE_SEARCH_MIN_ROWS ? (
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search worktrees"
            aria-label="Search worktrees"
            className={cn(
              "mb-1 h-7 w-full rounded-md border border-input bg-surface-recessed px-2 text-xs text-foreground placeholder:text-subtle-foreground max-md:h-10 max-md:rounded-xl max-md:px-3 max-md:text-sm",
              FIELD_FOCUS_RING_CLASS,
            )}
          />
        ) : null}
        <div className="max-h-56 overflow-y-auto">
          {visibleRows.map((row) => (
            <MenuRow
              key={row.kind === "environment" ? row.environmentId : row.path}
              icon="FolderGit"
              label={rowLabel(row)}
              detail={row.kind === "environment" ? row.branch : null}
              selected={
                row.kind === "environment"
                  ? workspace.kind === "environment" &&
                    workspace.environmentId === row.environmentId
                  : workspace.kind === "local-worktree" &&
                    workspace.path === row.path
              }
              disabled={row.kind === "local" && row.prunable}
              onSelect={() =>
                choose(
                  row.kind === "environment"
                    ? { kind: "environment", environmentId: row.environmentId }
                    : { kind: "local-worktree", path: row.path },
                )
              }
            />
          ))}
          {list.status === "loading" ? (
            <MenuNote>Loading worktrees…</MenuNote>
          ) : null}
          {list.status === "failed" ? (
            <MenuNote>{list.message}</MenuNote>
          ) : null}
          {list.status === "ready" && list.rows.length === 0 ? (
            <MenuNote>No other worktrees on the {host.name}.</MenuNote>
          ) : null}
        </div>
        {otherProviders.length === 0 ? null : (
          <>
            <MenuHeading>Other</MenuHeading>
            {otherProviders.map((provider) => (
              <MenuRow
                key={provider.id}
                icon="Folder"
                label={provider.displayName}
                detail={null}
                selected={
                  workspace.kind === "provider" &&
                  workspace.providerId === provider.id
                }
                onSelect={() =>
                  choose({ kind: "provider", providerId: provider.id })
                }
              />
            ))}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function MenuHeading({ children }: { children: string }) {
  return (
    <div className="px-2 pb-1 pt-2 text-2xs font-medium text-subtle-foreground first:pt-1 max-md:px-3 max-md:text-xs">
      {children}
    </div>
  );
}

function MenuNote({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 py-1.5 text-xs text-subtle-foreground">{children}</div>
  );
}

function MenuRow({
  icon,
  label,
  detail,
  selected,
  disabled = false,
  onSelect,
}: {
  icon: string;
  label: string;
  detail: string | null;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={detail === null ? undefined : `${label}, ${detail}`}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={MENU_ROW_CLASS_NAME}
    >
      <Icon
        name={icon}
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail === null ? null : (
        <span className="max-w-28 shrink-0 truncate text-subtle-foreground">
          {detail}
        </span>
      )}
      {selected ? (
        <Icon name="Check" className="size-3.5 shrink-0" aria-hidden />
      ) : null}
    </button>
  );
}

function MachineSwitchNote({
  where,
  project,
  environment,
  defaultThreadMachineId,
  variant = "default",
}: {
  where: NewChatWhere;
  project: NewThreadProjectConfig;
  environment: NewThreadEnvironmentConfig;
  defaultThreadMachineId: string | null;
  variant?: NewChatDockVariant;
}) {
  const hosts = environment.machines?.hosts ?? [];

  const projectName =
    project.value === null
      ? null
      : (project.projects.find((entry) => entry.id === project.value)?.name ??
        null);

  const note =
    projectName === null
      ? null
      : describeMachineSwitch({
          projectName,
          defaultHost:
            hosts.find((host) => host.id === defaultThreadMachineId) ?? null,
          resolvedHostId:
            where.machine.kind === "host" ? where.machine.hostId : null,
          automatic: environment.machineRouting?.choice === "default",
          hostsWithProject: hosts.filter(
            (host) =>
              findLocalPathProjectSourceForHost(
                environment.sources,
                host.id,
              ) !== undefined,
          ),
          now: Date.now(),
        });

  if (note === null) return null;

  return (
    <p
      className={cn(
        "flex justify-center gap-1.5 text-center text-xs text-muted-foreground",
        variant === "compact-above" ? "px-2 pb-0.5 pt-0.5" : "px-4.5 pb-3",
      )}
    >
      <Icon name="Info" className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{note}</span>
    </p>
  );
}
