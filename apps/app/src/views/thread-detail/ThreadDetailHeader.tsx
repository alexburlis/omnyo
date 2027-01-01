import { ThreadSurfaceOverridesContext } from "@/lib/thread-actions/thread-surface-overrides";
import { useContext } from "react";
import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import {
  useDefaultMachineId,
  MachineBadge,
  MachineDestinations,
} from "@/components/promptbox/ThreadExecutionMachine";
import { InterfaceOptions } from "@/components/settings/InterfaceOptions";
import { MobileNeedsYouHeaderButton } from "@/components/thread/mobile-needs-you";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import type { Host } from "@omnyo/domain";
import type { ComposerThreadDetails } from "@/components/promptbox/ComposerThreadDetailsContext";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useThread } from "@/hooks/queries/thread-queries";
import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  AppPageHeader,
  HEADER_ICON_BUTTON_CLASS,
} from "@/components/layout/AppPageHeader";
import {
  getOmnyoDesktopInfo,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  copyRouteLinkToClipboard,
  copyToClipboardWithToast,
} from "@/lib/clipboard";
import {
  CopyProjectNameMenuItem,
  ProjectActionsMenuItems,
} from "@/components/project/ProjectActionsMenu";
import { ThreadCompanionToolbarSlot } from "@/components/thread-companion/ThreadCompanions";
import { ProjectIcon } from "@/components/sidebar/ProjectFace";
import type { WorkspaceCheckoutDisplay } from "@/lib/workspace-checkout-display";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import { useSidebarRename } from "@/components/sidebar/SidebarInlineRename";
import { useThreadActions } from "@/lib/thread-actions/thread-actions-context";
import { ThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { useDefaultRequestRename } from "@/lib/thread-actions/thread-action-registry";
import { getThreadLifecycle } from "@/lib/thread-lifecycle";
import { SharePopover } from "@/components/sharing/SharePopover";
import { useTeamMe } from "@/lib/team";

import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { useInterfaceOption, useMinimalist } from "@/lib/interface-detail";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { CONTEXT_INACTIVE_TEXT_CLASS } from "@omnyo/shared-ui/context-selection";
import { usePaneContext } from "./PaneContext";
import {
  PaneHeaderControls,
  PaneHeaderMenuItems,
  usePaneMenuInlineItems,
} from "./PaneHeaderContextMenu";
import type { PluginThreadActionsInlineItem } from "@omnyo/plugin-sdk";
import { useSplitPaneIsNarrow } from "./useSplitPaneIsNarrow";

const NARROW_HEADER_MAX_WIDTH = 560;

export interface ThreadDetailHeaderActionsMenuArgs {
  includeResponsiveActions: boolean;
  isCompactViewport: boolean;
  /** The pane menu's rows, shown as the thread menu's last group. */
  paneItems: readonly PluginThreadActionsInlineItem[];
  requestRename: (threadId: string) => void;
  requestShare?: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

interface ThreadDetailHeaderProps {
  actionsMenu: ((args: ThreadDetailHeaderActionsMenuArgs) => ReactNode) | null;
  details?: ReactNode;
  hasComposer?: boolean;
  isSecondaryPanelOpen: boolean;
  onClosePane?: () => void;
  onToggleSecondaryPanel: () => void;
  pluginActions?: ReactNode;
  threadId: string;
  threadTitle: string;
  workspaceOpenButton?: ReactNode;
}

export function ThreadDetailHeader({
  actionsMenu,
  details,
  hasComposer = false,
  isSecondaryPanelOpen,
  onClosePane,
  onToggleSecondaryPanel,
  pluginActions,
  threadId,
  threadTitle,
  workspaceOpenButton,
}: ThreadDetailHeaderProps) {
  const isCompactViewport = useIsCompactViewport();
  const isPointerCoarse = usePointerCoarse();
  const hasTeam = Boolean(useTeamMe().data?.hasTeam);
  const [shareOpen, setShareOpen] = useState(false);
  const { renameThreadAsync } = useThreadActions();

  const handleRename = useCallback(
    (nextTitle: string) => renameThreadAsync(threadId, nextTitle),
    [renameThreadAsync, threadId],
  );

  const { editor, isEditing, startEditing } = useSidebarRename({
    kind: "thread",
    id: threadId,
    name: threadTitle,
    label: "Thread name",
    onSave: handleRename,
  });

  const requestRenameDialog = useDefaultRequestRename();
  const pendingMenuRename = useRef(false);

  const requestRename = (id: string) => {
    if (isCompactViewport || isPointerCoarse) requestRenameDialog(id);
    else startEditing();
  };

  const requestRenameFromMenu = (id: string) => {
    if (isCompactViewport || isPointerCoarse) requestRenameDialog(id);
    else pendingMenuRename.current = true;
  };

  const handleActionsMenuCloseAutoFocus = (event: Event) => {
    if (!pendingMenuRename.current) return;
    pendingMenuRename.current = false;
    event.preventDefault();
    startEditing();
  };

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const headerRef = useRef<HTMLElement | null>(null);
  const chromelessMarkerRef = useRef<HTMLSpanElement | null>(null);

  const isCompactChromelessChat =
    hasComposer && isCompactViewport && !usesDesktopChrome;

  useLayoutEffect(() => {
    if (!isCompactChromelessChat) return;

    const shell =
      chromelessMarkerRef.current?.closest("[data-app-content-shell]") ??
      document.querySelector("[data-app-content-shell]");

    if (!(shell instanceof HTMLElement)) return;
    shell.setAttribute("data-compact-chat-chromeless", "");

    return () => {
      shell.removeAttribute("data-compact-chat-chromeless");
    };
  }, [isCompactChromelessChat]);

  const { beginPaneDrag, isFocused, isSplitPane, isTopRow, ownsWindowTopLeft } =
    usePaneContext();

  const paneMenuItems = usePaneMenuInlineItems({ onRequestClose: onClosePane });
  const showsPaneMenu = actionsMenu === null;

  useAppCommandHandler("thread.rename", () => {
    if (!isFocused) return false;
    requestRename(threadId);

    return true;
  });

  const isSplitPaneHeader = beginPaneDrag !== undefined;

  const isNarrowHeader = useSplitPaneIsNarrow(
    headerRef,
    !isCompactViewport,
    NARROW_HEADER_MAX_WIDTH,
  );

  const collapseActions = !useInterfaceOption("header");
  const minimalist = useMinimalist();
  const [disclosedFor, disclose] = useState<string | null>(null);
  const showExtras = disclosedFor === threadId;

  const foldPlugins =
    minimalist &&
    collapseActions &&
    actionsMenu !== null &&
    !isCompactViewport &&
    !!pluginActions;

  const pluginToggle: PluginThreadActionsInlineItem = {
    key: "thread/plugin-actions",
    group: "settings",
    action: {
      label: showExtras ? "Hide plugin actions" : "Show plugin actions",
      icon: "Blocks",
      run: () => disclose(showExtras ? null : threadId),
    },
  };

  const usesResponsiveActionOverflow =
    isCompactViewport ||
    isNarrowHeader ||
    (collapseActions && actionsMenu !== null);

  const handleTitlePointerDown = (event: ReactPointerEvent) => {
    if (isEditing || !beginPaneDrag || event.button !== 0) {
      return;
    }

    beginPaneDrag(event, threadTitle);
  };

  const handleTitleDoubleClick = () => {
    if (isEditing) {
      return;
    }

    if (isPointerCoarse) requestRenameDialog(threadId);
    else startEditing();
  };

  const menu =
    actionsMenu == null ? null : (
      <span
        className={cn(
          "flex items-center",
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
      >
        {actionsMenu({
          includeResponsiveActions: usesResponsiveActionOverflow,
          isCompactViewport,
          paneItems: isCompactViewport
            ? []
            : foldPlugins
              ? [pluginToggle, ...paneMenuItems]
              : paneMenuItems,
          requestRename: requestRenameFromMenu,
          requestShare: hasTeam ? () => setShareOpen(true) : undefined,
          onCloseAutoFocus: handleActionsMenuCloseAutoFocus,
        })}
      </span>
    );

  const archiveFoldsIntoMenu =
    usesResponsiveActionOverflow && !isCompactViewport && menu !== null;

  // INVARIANT: below 26rem the title outranks companion and plugin chips.
  const workflowActions = isCompactViewport ? null : (
    <div
      className={cn(
        "flex items-center gap-1.5",
        "-mx-1 min-w-0 shrink px-1",
        foldPlugins && showExtras
          ? "max-w-[42cqw] overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
          : "overflow-x-clip @max-[26rem]/page-header:hidden",
      )}
      data-fold-plugins={foldPlugins && !showExtras ? "" : undefined}
      data-thread-header-workflow-actions=""
    >
      <ThreadCompanionToolbarSlot />
      {pluginActions}
      {!usesResponsiveActionOverflow && workspaceOpenButton ? (
        <span className="inline-flex" data-thread-header-responsive-action="">
          {workspaceOpenButton}
        </span>
      ) : null}
    </div>
  );

  const Heading = !isSplitPane || isFocused ? "h1" : "h2";

  const threadHeaderContextMenu = (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(
            event.target,
            'button, a, [role="button"], [role="link"], [data-pane-scope-chip]',
          )
        }
      >
        <div
          data-pane-header-focus-tab={
            isSplitPaneHeader && isFocused ? "" : undefined
          }
          className={cn(
            "relative min-w-0",
            !isSplitPaneHeader &&
              !isEditing &&
              "flex flex-1 items-center gap-1",
            isSplitPaneHeader &&
              "-my-1 -ml-2 flex items-center rounded-md px-2 py-1 transition-colors",
          )}
        >
          <Heading
            data-testid="thread-header-title"
            className={cn(
              "relative min-w-0 transition-colors",
              isCompactViewport
                ? "text-sm font-normal"
                : "text-[13.5px] font-semibold",
              !isEditing && "shrink truncate",
              isEditing && "overflow-visible",
              isSplitPane && !isFocused && CONTEXT_INACTIVE_TEXT_CLASS,
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
              beginPaneDrag && !isEditing && "touch-none select-none",
            )}
            onDoubleClick={handleTitleDoubleClick}
            onPointerDown={beginPaneDrag ? handleTitlePointerDown : undefined}
          >
            {isEditing ? editor : <ThreadTitle title={threadTitle} />}
          </Heading>
          {!isEditing && details}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${threadTitle} header options`)}
      >
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(threadTitle, {
              successMessage: "Copied title",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy title
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            copyRouteLinkToClipboard(
              typeof window !== "undefined"
                ? `${window.location.pathname}${window.location.search}${window.location.hash}`
                : `/t/${threadId}`,
            )
          }
        >
          <Icon name="Link" aria-hidden="true" />
          Copy thread link
        </ContextMenuItem>
        {!isEditing ? (
          <ContextMenuItem onSelect={startEditing}>
            <Icon name="Edit" aria-hidden="true" />
            Rename
          </ContextMenuItem>
        ) : null}
        <InterfaceOptions group="Workspace" surface="context" />
        <InterfaceOptions group="Timeline" surface="context" />
        <PaneHeaderMenuItems
          surface="context"
          onRequestClose={onClosePane}
          separatorBefore
        />
      </ContextMenuContent>
    </ContextMenu>
  );

  const center = (
    <>
      {isEditing ? null : (
        <span className="contents @max-[12rem]/page-header:hidden">
          <ThreadProjectGlyph threadId={threadId} />
        </span>
      )}
      {threadHeaderContextMenu}
      {isCompactViewport ? null : <ThreadShelvedBadge threadId={threadId} />}
    </>
  );

  const actions = (
    <>
      {workflowActions}
      {isCompactViewport ? (
        <MobileNeedsYouHeaderButton threadId={threadId} />
      ) : null}
      {isCompactViewport ? menu : null}
      <SharePopover
        threadId={threadId}
        open={shareOpen}
        onOpenChange={setShareOpen}
        trigger={isCompactViewport ? "hidden" : "when-shared"}
      />
      <div
        className={cn(
          "flex shrink-0 items-center gap-0.5",
          isCompactViewport && "ml-1",
        )}
        data-thread-header-pane-actions=""
      >
        {archiveFoldsIntoMenu ? null : (
          <ThreadArchiveHeaderButton
            threadId={threadId}
            compact={isCompactViewport}
          />
        )}
        {isCompactViewport ? null : menu}
        <PaneHeaderControls
          closeIconName="CloseThreadPane"
          isSecondaryPanelOpen={isSecondaryPanelOpen}
          onRequestClose={onClosePane}
          onToggleSecondaryPanel={onToggleSecondaryPanel}
          showPaneMenu={showsPaneMenu}
        />
      </div>
    </>
  );

  if (isCompactChromelessChat) {
    return (
      <>
        <span ref={chromelessMarkerRef} hidden aria-hidden="true" />
        <SharePopover
          threadId={threadId}
          open={shareOpen}
          onOpenChange={setShareOpen}
          trigger="hidden"
        />
      </>
    );
  }

  return (
    <AppPageHeader
      surface="chat"
      headerRef={headerRef}
      center={center}
      actions={actions}
      isWindowDragRegion={isTopRow}
      ownsWindowTopLeft={ownsWindowTopLeft}
      className={beginPaneDrag ? "z-[21]" : undefined}
      dense
    />
  );
}

function ThreadProjectGlyph({ threadId }: { threadId: string }) {
  const { data: thread } = useThread(threadId);
  const { data: navigation } = useSidebarNavigation();

  if (!thread) return null;

  const project =
    navigation?.personalProject.id === thread.projectId
      ? navigation.personalProject
      : navigation?.projects.find((project) => project.id === thread.projectId);

  const glyph = (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          className="inline-flex size-4 shrink-0"
          aria-label={project?.name}
        >
          <ProjectIcon projectId={thread.projectId} className="size-4" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{project?.name}</TooltipContent>
    </Tooltip>
  );

  if (!project) return glyph;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span
          className="inline-flex min-w-0 max-w-[36%] items-center gap-1.5 text-xs text-muted-foreground"
          title={project.name}
        >
          <span className="hidden shrink-0 @sm/page-header:inline-flex">
            {glyph}
          </span>
          <span className="truncate">{project.name}</span>
          <span aria-hidden="true" className="text-subtle-foreground">
            /
          </span>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${project.name} options`)}
      >
        <ProjectActionsMenuItems
          project={project}
          surface="context"
          showManagementActions={false}
          extraActions={(surface) => (
            <CopyProjectNameMenuItem project={project} surface={surface} />
          )}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ThreadShelvedBadge({ threadId }: { threadId: string }) {
  const { data: thread } = useThread(threadId);

  if (thread === undefined || getThreadLifecycle(thread) !== "shelved") {
    return null;
  }

  return (
    <Badge
      variant="outline"
      className="shrink-0 text-2xs text-muted-foreground"
    >
      Shelved
    </Badge>
  );
}

const CREATED_RECENT_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const CREATED_OLDER_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});

const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000;

export function formatThreadCreatedAt(createdAt: number, now: number): string {
  return now - createdAt < SIX_DAYS_MS
    ? CREATED_RECENT_FORMAT.format(createdAt)
    : CREATED_OLDER_FORMAT.format(createdAt);
}

interface ThreadComposerDetailsProps {
  checkout: WorkspaceCheckoutDisplay | undefined;
  environmentLabel: string | undefined;
  threadId: string;
}

export function createThreadComposerDetails({
  checkout,
  environmentLabel,
  threadId,
  host,
}: ThreadComposerDetailsProps & {
  host: Pick<Host, "id" | "name" | "status" | "platform"> | null;
}): ComposerThreadDetails {
  const environmentName = environmentLabel ?? host?.name;
  const machine = !checkout && host?.name === environmentName ? host : null;

  return {
    machineId: machine?.id ?? null,
    content: (
      <ThreadComposerDetails
        checkout={checkout}
        threadId={threadId}
        environmentLabel={environmentName}
        machine={machine}
      />
    ),
  };
}

function ThreadComposerDetails({
  checkout,
  environmentLabel: environmentName,
  threadId,
  machine,
}: ThreadComposerDetailsProps & {
  machine: Pick<Host, "id" | "name" | "status" | "platform"> | null;
}) {
  const defaultMachineId = useDefaultMachineId();
  const alwaysName = useInterfaceOption("machineName");
  const minimalist = useMinimalist();
  const machineStatus = machine?.status;

  const iconOnly =
    !alwaysName &&
    machineStatus === "connected" &&
    defaultMachineId === machine?.id;

  const { data: thread } = useThread(threadId);
  const { data: environment } = useEnvironment(thread?.environmentId);
  const { data: providers } = useSystemProviders();

  if (!thread) return null;

  const providerName = providers?.find(
    (provider) => provider.id === thread.providerId,
  )?.displayName;

  const created = formatThreadCreatedAt(thread.createdAt, Date.now());

  const summary = checkout
    ? ({ icon: "GitBranch", text: checkout.label } as const)
    : environmentName
      ? ({ icon: "Laptop", text: environmentName } as const)
      : ({ icon: "Clock", text: created } as const);

  const rows = [
    { key: "checkout", label: checkout?.rowLabel, value: checkout?.label },
    { key: "provider", label: "Agent", value: providerName },
    { key: "environment", label: "Environment", value: environmentName },
    {
      key: "connection",
      label: "Connection",
      value:
        machineStatus &&
        (machineStatus === "connected" ? "Connected" : "Disconnected"),
    },
    { key: "path", label: "Folder", value: environment?.path },
    { key: "created", label: "Created", value: created },
  ].filter((row) => Boolean(row.value));

  const copyValue = checkout?.copyValue ?? null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="thread-composer-context"
          aria-label={`${summary.text}, chat details`}
          className="inline-flex h-7 max-w-48 min-w-8 shrink cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-state-hover aria-expanded:text-foreground"
        >
          {machine ? (
            <MachineBadge
              host={machine}
              showName={
                alwaysName ||
                (!iconOnly &&
                  (minimalist ||
                    !machine.platform ||
                    machine.platform === "unknown"))
              }
            />
          ) : (
            <>
              <Icon
                name={summary.icon}
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              {!iconOnly && (
                <span title={summary.text} className="truncate">
                  {summary.text}
                </span>
              )}
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={FLOATING_PLACEMENT.gap.loose}
        mobileTitle="Chat details"
        className="max-h-[min(26rem,70dvh)] overflow-y-auto w-64 p-1.5 data-[state=closed]:animate-none!"
      >
        <dl
          data-testid="thread-composer-meta"
          className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 text-xs"
        >
          {rows.map((row) => (
            <Fragment key={row.key}>
              <dt className="px-1.5 py-1 text-muted-foreground">{row.label}</dt>
              <dd className="flex min-w-0 items-center justify-end gap-1 px-1.5 py-1 font-medium text-foreground">
                <span
                  className={
                    row.key === "path"
                      ? "break-all text-right font-mono"
                      : "truncate"
                  }
                >
                  {row.value}
                </span>
                {row.key === "checkout" && checkout && copyValue !== null ? (
                  <button
                    type="button"
                    aria-label={checkout.copyLabel ?? "Copy"}
                    className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      void copyToClipboardWithToast(copyValue, {
                        successMessage:
                          checkout.copySuccessMessage ?? "Value copied",
                        errorMessage:
                          checkout.copyErrorMessage ?? "Failed to copy value",
                      });
                    }}
                  >
                    <Icon name="Copy" className="size-3" aria-hidden="true" />
                  </button>
                ) : null}
              </dd>
            </Fragment>
          ))}
        </dl>
        {machine && (
          <MachineDestinations
            key={machine.id}
            threadId={threadId}
            hostId={machine.id}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function ThreadArchiveHeaderButton({
  threadId,
  compact,
}: {
  threadId: string;
  compact: boolean;
}) {
  const { data: thread } = useThread(threadId);
  const { requestArchive, unarchiveThread } = useThreadActions();
  const archiveIcon = useContext(ThreadSurfaceOverridesContext)?.archiveIcon;
  const shortcut = useAppCommandShortcut("thread.archive");

  if (!thread || thread.deletedAt != null) return null;

  const isArchived = getThreadLifecycle(thread) === "archived";
  const label = isArchived ? "Unarchive chat" : "Archive chat";

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-thread-archive-button=""
      className={cn(
        "rounded-md p-0",
        HEADER_ICON_BUTTON_CLASS,
        CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
        !compact && "@max-[17rem]/page-header:hidden",
      )}
      aria-label={label}
      aria-keyshortcuts={!isArchived ? shortcut?.ariaKeyshortcuts : undefined}
      onClick={(event) => {
        event.stopPropagation();

        if (isArchived) {
          unarchiveThread(thread);
        } else {
          requestArchive(thread);
        }
      }}
    >
      {!isArchived && archiveIcon ? (
        archiveIcon
      ) : (
        <Icon
          name={isArchived ? "ArchiveRestore" : "Archive"}
          className={COARSE_POINTER_ICON_SIZE_CLASS}
          aria-hidden="true"
        />
      )}
    </Button>
  );

  if (compact) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent className="flex items-center gap-1.5">
        <span>{label}</span>
        {!isArchived && shortcut ? (
          <AppCommandShortcutPill shortcut={shortcut} />
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
