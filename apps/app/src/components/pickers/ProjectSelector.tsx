import { shellHaptic } from "@/lib/native-shell/native-shell";
import { PickerEmptyState, pickerNoMatchMessage } from "./PickerEmptyState";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { Button } from "@omnyo/shared-ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@omnyo/shared-ui/command";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@omnyo/shared-ui/option-display";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  monogramStyle,
  ProjectFace,
  useConnectedHostIds,
} from "@/components/sidebar/ProjectFace";
import { projectMonogram } from "@/components/sidebar/useProjectIcon";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useScrollOverflowState } from "../thread/timeline/useScrollOverflowState";
import { searchPickerOptions } from "./picker-search";
import { useResetPickerScroll } from "./useResetPickerScroll";
import { usePickerModal } from "./use-picker-modal";

const PROJECT_SEARCH_MIN_OPTIONS = 5;

const NO_HIGHLIGHT_VALUE = "__project-picker-idle__";

const PROJECT_PICKER_ITEM_CLASS_NAME =
  "py-1.25 text-xs aria-[current=true]:bg-state-active aria-[current=true]:font-medium max-md:gap-3 max-md:rounded-xl max-md:px-3 max-md:py-2.5 max-md:text-sm max-md:data-[selected=true]:text-foreground";

const PROJECT_PICKER_ACTION_ICON_WRAP_CLASS =
  "inline-flex size-4.5 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground max-md:size-6 max-md:rounded-lg";

const PROJECT_PICKER_FACE_CLASS =
  "inline-block size-4.5 shrink-0 overflow-hidden rounded-[5px] shadow-[inset_0_0_0_1px_var(--material-line)] max-md:size-6 max-md:rounded-lg";

const PROJECT_PICKER_TRIGGER_FACE_CLASS =
  "inline-block size-4 shrink-0 overflow-hidden rounded-[4px] shadow-[inset_0_0_0_1px_var(--material-line)]";

function ProjectPickerMonogram({
  projectId,
  name,
  className,
}: {
  projectId: string;
  name: string;
  className?: string;
}) {
  const monogram = projectMonogram(name);

  return (
    <span
      aria-hidden="true"
      data-project-icon={projectId}
      className={cn(
        "inline-grid shrink-0 place-items-center overflow-hidden bg-[color-mix(in_oklab,oklch(0.62_0.12_var(--omnyo-project-hue))_45%,var(--canvas))] font-bold tracking-tight text-sidebar-foreground shadow-[inset_0_0_0_1px_var(--material-line)]",
        Array.from(monogram).length > 1
          ? "text-[9px] leading-none tracking-[-0.04em] max-md:text-[10px]"
          : "text-[10px] leading-none max-md:text-xs",
        className,
      )}
      style={monogramStyle(projectId)}
    >
      {monogram}
    </span>
  );
}

function ConnectedProjectPickerFace({
  projectId,
  name,
  className,
}: {
  projectId: string;
  name: string;
  className?: string;
}) {
  const { data } = useSidebarNavigation();
  const connectedHostIds = useConnectedHostIds();

  const project = useMemo(
    () =>
      data === undefined
        ? undefined
        : data.personalProject.id === projectId
          ? data.personalProject
          : data.projects.find((entry) => entry.id === projectId),
    [data, projectId],
  );

  if (project === undefined) {
    return (
      <ProjectPickerMonogram
        projectId={projectId}
        name={name}
        className={className}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      data-project-icon={projectId}
      className={cn("inline-block shrink-0 overflow-hidden", className)}
    >
      <ProjectFace
        project={project}
        connectedHostIds={connectedHostIds}
        variant="inline"
      />
    </span>
  );
}

function ProjectPickerFace({
  projectId,
  name,
  className = PROJECT_PICKER_FACE_CLASS,
}: {
  projectId: string;
  name: string;
  className?: string;
}) {
  const queryClient = useContext(QueryClientContext);

  if (queryClient === undefined) {
    return (
      <ProjectPickerMonogram
        projectId={projectId}
        name={name}
        className={className}
      />
    );
  }

  return (
    <ConnectedProjectPickerFace
      projectId={projectId}
      name={name}
      className={className}
    />
  );
}

export interface ProjectSelectorOption {
  id: string;
  name: string;
}

export interface ProjectSelectorCreateProjectConfig {
  onCreate: () => void;
  disabled?: boolean;
  isCreating?: boolean;
}

interface ProjectSelectorProps {
  projects: readonly ProjectSelectorOption[];
  value: string | null;
  onChange: (projectId: string | null) => void;
  allowNoProject?: boolean;
  allProjectsValue?: string;
  variant?: "ghost" | "outline";
  createProject?: ProjectSelectorCreateProjectConfig;
  disabled?: boolean;
  isLoading?: boolean;
  showChevronWhenDisabled?: boolean;
  className?: string;
  defaultOpen?: boolean;
  modal?: boolean;
  trigger?: "label" | "search" | { kind: "custom"; element: ReactElement };
}

export const PROJECT_SEARCH_TRIGGER_LABEL = "Search projects";

export function ProjectSelector({
  projects,
  value,
  onChange,
  allowNoProject = false,
  allProjectsValue,
  variant = "ghost",
  createProject,
  disabled: disabledProp = false,
  isLoading = false,
  showChevronWhenDisabled = false,
  className,
  defaultOpen,
  modal: modalProp,
  trigger = "label",
}: ProjectSelectorProps) {
  const { modal, modalHostRef } = usePickerModal(modalProp);
  const [open, setOpen] = useState(defaultOpen ?? false);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedValue, setHighlightedValue] = useState(NO_HIGHLIGHT_VALUE);
  const commandRef = useRef<HTMLDivElement>(null);
  const keyboardNavigationRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useResetPickerScroll<HTMLDivElement>(searchQuery);
  const [listElement, setListElement] = useState<HTMLDivElement | null>(null);

  const { scrollRef, aboveOverflow, belowOverflow } =
    useScrollOverflowState<HTMLDivElement>({
      enabled: listElement !== null,
      measureOverflow: true,
    });

  const listMaskClass =
    aboveOverflow && belowOverflow
      ? "[mask-image:linear-gradient(to_bottom,transparent,black_2rem,black_calc(100%_-_2rem),transparent)] md:[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem,black_calc(100%_-_1.5rem),transparent)]"
      : aboveOverflow
        ? "[mask-image:linear-gradient(to_bottom,transparent,black_2rem)] md:[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem)]"
        : belowOverflow
          ? "[mask-image:linear-gradient(to_bottom,black_calc(100%_-_2rem),transparent)] md:[mask-image:linear-gradient(to_bottom,black_calc(100%_-_1.5rem),transparent)]"
          : undefined;

  const composedListRef = useComposedRefs(listRef, scrollRef, setListElement);
  useLayoutEffect(() => {
    if (!keyboardNavigationRef.current) return;

    const items =
      commandRef.current?.querySelectorAll<HTMLElement>("[cmdk-item]");

    const highlightedItem = Array.from(items ?? []).find(
      (item) => item.dataset.value === highlightedValue,
    );

    highlightedItem?.scrollIntoView({ block: "nearest" });
  }, [highlightedValue]);
  const disabled = disabledProp || isLoading;
  const showSearch = projects.length > PROJECT_SEARCH_MIN_OPTIONS;

  const filteredProjects = useMemo(
    () =>
      showSearch
        ? searchPickerOptions({
            options: projects,
            query: searchQuery,
            getLabel: (project) => project.name,
          })
        : projects,
    [projects, searchQuery, showSearch],
  );

  const selected = value !== null ? projects.find((p) => p.id === value) : null;

  const allProjectsSelected =
    allProjectsValue !== undefined && value === allProjectsValue;

  const fallback =
    !allowNoProject && !allProjectsSelected && !selected ? projects[0] : null;

  const noProjectSelected = allowNoProject && value === null;

  const triggerLabel = isLoading
    ? "Loading projects…"
    : (selected?.name ??
      fallback?.name ??
      (allProjectsSelected ? "All projects" : undefined) ??
      (noProjectSelected ? "No project" : "Work in a project"));

  const compactTriggerLabel = isLoading
    ? "Loading…"
    : (selected?.name ??
      fallback?.name ??
      (allProjectsSelected ? "All projects" : "No project"));

  const activeProject = selected ?? fallback;

  const triggerIcon =
    isLoading || allProjectsSelected
      ? "Folder"
      : noProjectSelected
        ? "FolderMinus"
        : "FolderPlus";

  const createProjectAction = createProject;

  const createProjectLabel = createProjectAction?.isCreating
    ? "Creating…"
    : "New project";

  const showActionSeparator =
    projects.length > 0 &&
    (Boolean(createProjectAction) ||
      allowNoProject ||
      allProjectsValue !== undefined);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setHighlightedValue(NO_HIGHLIGHT_VALUE);

    if (!nextOpen) {
      setSearchQuery("");
    }
  };

  const selectProject = (projectId: string | null) => {
    if (projectId !== value) shellHaptic("selection");
    onChange(projectId);
    handleOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal={modal}>
      <PopoverTrigger ref={modalHostRef} asChild disabled={disabled}>
        {typeof trigger === "object" ? (
          trigger.element
        ) : trigger === "search" ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={PROJECT_SEARCH_TRIGGER_LABEL}
            aria-busy={isLoading || undefined}
            disabled={disabled}
            className={className}
          >
            <Icon name="Search" className="size-3.5 shrink-0" aria-hidden />
          </Button>
        ) : (
          <Button
            type="button"
            variant={variant}
            size="sm"
            aria-label={`Project: ${triggerLabel}`}
            aria-busy={isLoading || undefined}
            disabled={disabled}
            data-promptbox-project-control=""
            className={cn(
              OPTION_BASE_CLASS_NAME,
              variant === "ghost" && !disabled && OPTION_INTERACTIVE_CLASS_NAME,
              disabled && "cursor-default disabled:opacity-100",
              variant === "ghost" && OPTION_MUTED_CLASS_NAME,
              className,
            )}
          >
            <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME}>
              {!isLoading && activeProject ? (
                <ProjectPickerFace
                  projectId={activeProject.id}
                  name={activeProject.name}
                  className={PROJECT_PICKER_TRIGGER_FACE_CLASS}
                />
              ) : (
                <Icon
                  name={triggerIcon}
                  className="size-3.5 shrink-0"
                  aria-hidden
                />
              )}
              <span className="min-w-0 truncate" data-promptbox-full-label="">
                {triggerLabel}
              </span>
              <span
                className="min-w-0 truncate"
                data-promptbox-compact-label=""
              >
                {compactTriggerLabel}
              </span>
            </span>
            {disabled && !showChevronWhenDisabled ? null : (
              <Icon
                name="ChevronDown"
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            )}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Project"
        mobileTitle="Project"
        mobileClassName="omnyo-glass-sheet omnyo-project-picker-sheet rounded-t-[24px] border-x-0 border-b-0 border-t border-(--material-line) shadow-(--material-shadow-float)"
        onOpenAutoFocus={(event) => {
          event.preventDefault();

          if (showSearch) {
            searchInputRef.current?.focus();
          } else {
            commandRef.current?.focus();
          }
        }}
        className="flex max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))] w-56 flex-col overflow-hidden p-0 max-md:min-h-0 max-md:flex-1 max-md:px-0 max-md:pt-0 max-md:pb-2"
      >
        <Command
          ref={commandRef}
          label="Search projects"
          shouldFilter={false}
          value={highlightedValue}
          onValueChange={setHighlightedValue}
          onKeyDownCapture={() => {
            keyboardNavigationRef.current = true;
          }}
          onPointerMoveCapture={() => {
            keyboardNavigationRef.current = false;
          }}
          className="min-h-0 max-md:rounded-none max-md:bg-transparent max-md:[&_[cmdk-input-wrapper]]:mx-3 max-md:[&_[cmdk-input-wrapper]]:mt-1 max-md:[&_[cmdk-input-wrapper]]:mb-2 max-md:[&_[cmdk-input-wrapper]]:rounded-xl max-md:[&_[cmdk-input-wrapper]]:border-b-0 max-md:[&_[cmdk-input-wrapper]]:px-3"
        >
          {showSearch ? (
            <CommandInput
              ref={searchInputRef}
              aria-label="Search projects"
              placeholder="Search projects"
              value={searchQuery}
              onValueChange={setSearchQuery}
              className="h-8 text-xs max-md:h-10 max-md:text-sm"
            />
          ) : null}
          <CommandList className="flex min-h-0 flex-1 flex-col overflow-hidden [&>[cmdk-list-sizer]]:flex [&>[cmdk-list-sizer]]:min-h-0 [&>[cmdk-list-sizer]]:flex-col">
            {projects.length > 0 ? (
              <CommandGroup
                heading="Project"
                className="flex min-h-0 flex-col pb-0 max-md:px-2 [&>[cmdk-group-heading]]:shrink-0 max-md:[&>[cmdk-group-heading]]:px-3 max-md:[&>[cmdk-group-heading]]:pb-1.5 [&>[cmdk-group-items]]:flex [&>[cmdk-group-items]]:min-h-0 [&>[cmdk-group-items]]:flex-col"
              >
                <div
                  ref={composedListRef}
                  className={cn(
                    "min-h-0 max-h-[min(50dvh,20rem)] overflow-y-auto overscroll-contain text-xs max-md:space-y-0.5 max-md:text-sm md:max-h-[calc(7.5*1.625rem)]",
                    listMaskClass,
                  )}
                >
                  {filteredProjects.map((project) => (
                    <CommandItem
                      key={project.id}
                      value={project.id}
                      keywords={[project.name]}
                      aria-current={project.id === value ? "true" : undefined}
                      onSelect={() => selectProject(project.id)}
                      className={PROJECT_PICKER_ITEM_CLASS_NAME}
                    >
                      <ProjectPickerFace
                        projectId={project.id}
                        name={project.name}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {project.name}
                      </span>
                      <Icon
                        name="Check"
                        className={cn(
                          "ml-auto size-4",
                          project.id === value ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden
                      />
                    </CommandItem>
                  ))}
                  {showSearch && filteredProjects.length === 0 ? (
                    <PickerEmptyState
                      icon="Search"
                      message={pickerNoMatchMessage("projects", searchQuery)}
                      className="py-3"
                    />
                  ) : null}
                </div>
              </CommandGroup>
            ) : null}
            {createProjectAction ||
            allowNoProject ||
            allProjectsValue !== undefined ? (
              <div className="shrink-0">
                {showActionSeparator ? (
                  <CommandSeparator className="max-md:mx-3 max-md:my-1.5" />
                ) : null}
                <CommandGroup
                  heading={projects.length === 0 ? "Project" : undefined}
                  className="max-md:px-2 max-md:[&>[cmdk-group-heading]]:px-3 max-md:[&>[cmdk-group-heading]]:pb-1.5"
                >
                  {allProjectsValue !== undefined ? (
                    <CommandItem
                      value={allProjectsValue}
                      aria-current={allProjectsSelected ? "true" : undefined}
                      onSelect={() => selectProject(allProjectsValue)}
                      className={PROJECT_PICKER_ITEM_CLASS_NAME}
                    >
                      <span
                        data-project-picker-action-icon=""
                        className={PROJECT_PICKER_ACTION_ICON_WRAP_CLASS}
                      >
                        <Icon name="Folder" className="size-3.5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">All projects</span>
                      {allProjectsSelected ? (
                        <Icon name="Check" aria-hidden />
                      ) : null}
                    </CommandItem>
                  ) : null}
                  {createProjectAction ? (
                    <CommandItem
                      disabled={createProjectAction.disabled}
                      value="new-project"
                      onSelect={() => {
                        createProjectAction.onCreate();
                        handleOpenChange(false);
                      }}
                      className={PROJECT_PICKER_ITEM_CLASS_NAME}
                    >
                      <span
                        data-project-picker-action-icon=""
                        className={PROJECT_PICKER_ACTION_ICON_WRAP_CLASS}
                      >
                        <Icon
                          name="FolderPlus"
                          className="size-3.5"
                          aria-hidden
                        />
                      </span>
                      {createProjectLabel}
                    </CommandItem>
                  ) : null}
                  {allowNoProject ? (
                    <CommandItem
                      value="no-project"
                      aria-current={value === null ? "true" : undefined}
                      onSelect={() => selectProject(null)}
                      className={PROJECT_PICKER_ITEM_CLASS_NAME}
                    >
                      <span
                        data-project-picker-action-icon=""
                        className={PROJECT_PICKER_ACTION_ICON_WRAP_CLASS}
                      >
                        <Icon
                          name="FolderMinus"
                          className="size-3.5"
                          aria-hidden
                        />
                      </span>
                      Don&apos;t work in a project
                      <Icon
                        name="Check"
                        className={cn(
                          "ml-auto size-4",
                          value === null ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden
                      />
                    </CommandItem>
                  ) : null}
                </CommandGroup>
              </div>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
