import { MobileNeedsYouHeaderButton } from "@/components/thread/mobile-needs-you";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useThread } from "@/hooks/queries/thread-queries";
import {
  Fragment,
  useCallback,
  useContext,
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
import { useAtomValue } from "jotai";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  AppPageHeader,
  HEADER_ICON_BUTTON_CLASS,
  HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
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
import { PaneHeaderMenuItems } from "./PaneHeaderContextMenu";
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
import { SecondaryPanelHostLayoutContext } from "@/components/secondary-panel/SecondaryPanelHostLayoutContext";
import { SharePopover } from "@/components/sharing/SharePopover";
import { useTeamMe } from "@/lib/team";
import { WindowRightPanelToggle } from "@/components/layout/WindowRightPanelToggle";
import { ThreadCompanionToolbarSlot } from "@/components/thread-companion/ThreadCompanions";
import { ProjectIcon } from "@/components/sidebar/ProjectFace";

import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { dimInactiveSplitsAtom } from "@/lib/split-layout/atoms";
import {
  CONTEXT_INACTIVE_TEXT_CLASS,
  CONTEXT_SELECTION_SURFACE_CLASS,
} from "@omnyo/shared-ui/context-selection";
import { usePaneContext } from "./PaneContext";
import { PaneMaximizeButton } from "./PaneMaximizeButton";

const NARROW_SPLIT_HEADER_MAX_WIDTH = 560;

export interface ThreadDetailHeaderActionsMenuArgs {
  includeResponsiveActions: boolean;
  isCompactViewport: boolean;
  requestRename: (threadId: string) => void;
  requestShare?: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

interface ThreadDetailHeaderProps {
  actionsMenu: ((args: ThreadDetailHeaderActionsMenuArgs) => ReactNode) | null;
  checkout?: WorkspaceCheckoutDisplay;
  environmentLabel?: string;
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
  checkout,
  environmentLabel,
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
  const [compactShareOpen, setCompactShareOpen] = useState(false);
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
  const dimsInactiveSplits = useAtomValue(dimInactiveSplitsAtom);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const headerRef = useRef<HTMLElement>(null!);

  const {
    beginPaneDrag,
    isFocused,
    isSplitPane,
    isTopRow,
    ownsWindowTopLeft,
    reservesWindowPanelToggle,
    secondaryPanelHost,
  } = usePaneContext();

  useAppCommandHandler("thread.rename", () => {
    if (!isFocused) return false;
    requestRename(threadId);

    return true;
  });

  const isWindowPanelOpen =
    useContext(SecondaryPanelHostLayoutContext)?.isOpen === true;

  const isSplitPaneHeader = beginPaneDrag !== undefined;
  const [measuredPaneWidth, setMeasuredPaneWidth] = useState(0);

  const usesResponsiveActionOverflow =
    isCompactViewport ||
    (isSplitPaneHeader &&
      measuredPaneWidth > 0 &&
      measuredPaneWidth < NARROW_SPLIT_HEADER_MAX_WIDTH);

  useLayoutEffect(() => {
    if (!isSplitPaneHeader || isCompactViewport) {
      return;
    }

    const header = headerRef.current;
    const pane = header.closest<HTMLElement>("[data-split-pane-id]");
    const measuredElement = pane ?? header;

    const measure = () => {
      const width = measuredElement.getBoundingClientRect().width;

      if (width > 0) {
        setMeasuredPaneWidth(width);
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(measuredElement);

    return () => {
      observer.disconnect();
    };
  }, [isCompactViewport, isSplitPaneHeader]);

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

  const showRightPanelToggle = secondaryPanelHost === null;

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
          requestRename: requestRenameFromMenu,
          requestShare:
            isCompactViewport && hasTeam
              ? () => setCompactShareOpen(true)
              : undefined,
          onCloseAutoFocus: handleActionsMenuCloseAutoFocus,
        })}
      </span>
    );

  const showsClosePane = onClosePane !== undefined && isSplitPane;

  const workflowActions = isCompactViewport ? null : (
    <div
      className={cn(
        "flex items-center gap-1.5",
        "-mx-1 min-w-0 shrink overflow-x-clip px-1",
      )}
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
              !isCompactViewport &&
              !isEditing &&
              "flex flex-1 items-baseline gap-2.5",
            isSplitPaneHeader &&
              "-my-1 -ml-2 rounded-md px-2 py-1 transition-colors",
            isSplitPaneHeader && isFocused && CONTEXT_SELECTION_SURFACE_CLASS,
          )}
        >
          <p
            data-testid="thread-header-title"
            className={cn(
              "relative min-w-0 transition-colors",
              isCompactViewport
                ? "text-sm font-normal"
                : "text-[13.5px] font-semibold",
              !isEditing &&
                !isSplitPaneHeader &&
                !isCompactViewport &&
                "shrink truncate",
              isEditing && "overflow-visible",
              isSplitPaneHeader &&
                !isFocused &&
                dimsInactiveSplits &&
                CONTEXT_INACTIVE_TEXT_CLASS,
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
              beginPaneDrag && !isEditing && "touch-none select-none",
            )}
            onDoubleClick={handleTitleDoubleClick}
            onPointerDown={beginPaneDrag ? handleTitlePointerDown : undefined}
          >
            {isEditing ? editor : <ThreadTitle title={threadTitle} />}
          </p>
          {isSplitPaneHeader || isCompactViewport ? null : (
            <ThreadHeaderMeta
              checkout={checkout}
              environmentLabel={environmentLabel}
              inline={!isEditing}
              threadId={threadId}
              usesDesktopChrome={usesDesktopChrome}
            />
          )}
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
        <PaneHeaderMenuItems surface="context" separatorBefore />
      </ContextMenuContent>
    </ContextMenu>
  );

  const center = (
    <>
      {isCompactViewport ? null : <ThreadProjectGlyph threadId={threadId} />}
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
        threadTitle={threadTitle}
        compact={isCompactViewport}
        open={isCompactViewport ? compactShareOpen : undefined}
        onOpenChange={isCompactViewport ? setCompactShareOpen : undefined}
        hideTrigger={isCompactViewport}
      />
      {isCompactViewport ? null : menu}
      <div
        className="ml-1 flex shrink-0 items-center gap-0.5"
        data-thread-header-pane-actions=""
      >
        <PaneMaximizeButton />
        {showsClosePane ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            )}
            aria-label="Close pane"
            onClick={onClosePane}
          >
            <Icon name="CloseThreadPane" />
          </Button>
        ) : null}
        <ThreadArchiveHeaderButton
          threadId={threadId}
          compact={isCompactViewport}
        />
        {showRightPanelToggle ? (
          <WindowRightPanelToggle
            isOpen={isSecondaryPanelOpen}
            onToggle={onToggleSecondaryPanel}
          />
        ) : null}
        {reservesWindowPanelToggle &&
        !isWindowPanelOpen &&
        !showRightPanelToggle ? (
          <span aria-hidden className={HEADER_ICON_BUTTON_CLASS} />
        ) : null}
      </div>
    </>
  );

  return (
    <AppPageHeader
      headerRef={headerRef}
      center={center}
      actions={actions}
      isWindowDragRegion={isTopRow}
      ownsWindowTopLeft={ownsWindowTopLeft}
      className={beginPaneDrag ? "z-[21]" : undefined}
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
        <span className="inline-flex">{glyph}</span>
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
      className="shrink-0 text-2xs font-normal text-muted-foreground"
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

interface ThreadHeaderMetaProps {
  checkout: WorkspaceCheckoutDisplay | undefined;
  environmentLabel: string | undefined;
  inline?: boolean;
  threadId: string;
  usesDesktopChrome: boolean;
}

function ThreadHeaderMeta({
  checkout,
  environmentLabel,
  inline = false,
  threadId,
  usesDesktopChrome,
}: ThreadHeaderMetaProps) {
  const { data: thread } = useThread(threadId);
  const { data: environment } = useEnvironment(thread?.environmentId);
  const { data: hosts } = useHosts();
  const { data: providers } = useSystemProviders();

  if (!thread) return null;

  const providerName = providers?.find(
    (provider) => provider.id === thread.providerId,
  )?.displayName;

  const hostName = environment
    ? hosts?.find((host) => host.id === environment.hostId)?.name
    : undefined;

  const segments = [
    {
      key: "checkout",
      content: checkout ? (
        <ThreadHeaderCheckout
          checkout={checkout}
          usesDesktopChrome={usesDesktopChrome}
        />
      ) : null,
    },
    { key: "provider", content: providerName },
    { key: "environment", content: environmentLabel ?? hostName },
    {
      key: "created",
      content: `Created ${formatThreadCreatedAt(thread.createdAt, Date.now())}`,
    },
  ].filter((segment) => Boolean(segment.content));

  return (
    <p
      data-testid="thread-header-meta"
      className={cn(
        inline ? "min-w-0 flex-1" : "mt-0.5",
        "truncate text-caption text-subtle-foreground",
      )}
    >
      {segments.map((segment, index) => (
        <Fragment key={segment.key}>
          {index === 0 ? null : " · "}
          {segment.content}
        </Fragment>
      ))}
    </p>
  );
}

const THREAD_HEADER_CHECKOUT_CLASS =
  "inline-flex h-[1lh] max-w-full items-center gap-1 align-top";

function ThreadHeaderCheckout({
  checkout,
  usesDesktopChrome,
}: {
  checkout: WorkspaceCheckoutDisplay;
  usesDesktopChrome: boolean;
}) {
  const content = (
    <>
      <Icon name="GitBranch" className="size-[1.1em] shrink-0" aria-hidden />
      <span className="truncate">{checkout.label}</span>
    </>
  );

  const copyValue = checkout.copyValue;

  if (copyValue === null) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span className={THREAD_HEADER_CHECKOUT_CLASS} title={checkout.title}>
            {content}
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent size="compact" aria-label="Checkout options">
          <ContextMenuItem
            onSelect={() => {
              void copyToClipboardWithToast(checkout.label, {
                successMessage: "Copied checkout",
              });
            }}
          >
            <Icon name="Copy" aria-hidden="true" />
            {`Copy ${checkout.rowLabel.toLowerCase()}`}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  THREAD_HEADER_CHECKOUT_CLASS,
                  "cursor-pointer rounded-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
                )}
                onClick={() => {
                  void copyToClipboardWithToast(copyValue, {
                    successMessage:
                      checkout.copySuccessMessage ?? "Value copied",
                    errorMessage:
                      checkout.copyErrorMessage ?? "Failed to copy value",
                  });
                }}
              >
                {content}
              </button>
            </TooltipTrigger>
            <TooltipContent>{checkout.title}</TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Checkout options">
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(copyValue, {
              successMessage: checkout.copySuccessMessage ?? "Value copied",
              errorMessage: checkout.copyErrorMessage ?? "Failed to copy value",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          {`Copy ${checkout.rowLabel.toLowerCase()}`}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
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
      <Icon
        name={isArchived ? "ArchiveRestore" : "Archive"}
        className={COARSE_POINTER_ICON_SIZE_CLASS}
        aria-hidden="true"
      />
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
