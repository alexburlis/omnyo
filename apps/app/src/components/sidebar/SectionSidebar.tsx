import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { copyRouteLinkToClipboard } from "@/lib/clipboard";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  SidebarContent,
  useIsSidebarCompactViewport,
  useOptionalSidebarActions,
} from "@/components/ui/sidebar.js";
import { useSidebarHeaderActions } from "./SidebarHeaderActions";
import { SidebarListHeader } from "./SidebarListHeader";
import { attachListMemoryScroll } from "./listMemory";
import type { SidebarSpace } from "./sidebarScope";
import {
  SidebarResizeHandle,
  SidebarTopReserveRow,
} from "@/components/sidebar/SidebarChrome";
import {
  PROJECT_LIST_ACTION_BUTTON_CLASS,
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
} from "@omnyo/shared-ui/sidebar-row-classes";
import { CHROME_SECTION_LABEL_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";

const SECTION_NAV_ROW_CLASS = cn(
  PROJECT_LIST_ACTION_BUTTON_CLASS,
  "hover:bg-state-hover hover:text-sidebar-foreground aria-[current=page]:bg-state-active",
);

export function SectionSidebarIcon({ name }: { name: IconName }) {
  return <Icon name={name} className={COARSE_POINTER_ICON_SIZE_CLASS} />;
}

function SectionSidebarOpenItem({ to }: { to: string }) {
  const navigate = useNavigate();
  const closeOnMobile = useOptionalSidebarActions()?.closeMobileSidebar;

  return (
    <ContextMenuItem
      onSelect={() => {
        void navigate(to);
        closeOnMobile?.();
      }}
    >
      <Icon name="ArrowUpRight" aria-hidden="true" />
      Open
    </ContextMenuItem>
  );
}

export function SectionSidebarRow({
  active,
  children,
  label,
  intent,
  to,
}: {
  active: boolean;
  children?: ReactNode;
  label: string;
  intent?: Pick<
    ComponentProps<typeof Link>,
    "onPointerEnter" | "onFocus" | "onPointerDown"
  >;
  to: string;
}) {
  const closeOnMobile = useOptionalSidebarActions()?.closeMobileSidebar;
  const inRouter = useInRouterContext();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          asChild
          size="sm"
          variant="ghost"
          data-section-nav=""
          className={SECTION_NAV_ROW_CLASS}
        >
          <Link
            to={to}
            {...intent}
            onClick={() => closeOnMobile?.()}
            aria-current={active ? "page" : undefined}
          >
            {children}
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          </Link>
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${label} options`)}
      >
        {inRouter ? <SectionSidebarOpenItem to={to} /> : null}
        <ContextMenuItem onSelect={() => copyRouteLinkToClipboard(to)}>
          <Icon name="Link" aria-hidden="true" />
          Copy link
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SectionSidebarActionRow({
  children,
  label,
  onClick,
  testId,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  const closeOnMobile = useOptionalSidebarActions()?.closeMobileSidebar;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          data-testid={testId}
          data-section-nav=""
          className={SECTION_NAV_ROW_CLASS}
          onClick={() => {
            closeOnMobile?.();
            onClick();
          }}
        >
          {children}
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${label} options`)}
      >
        <ContextMenuItem
          onSelect={() => {
            closeOnMobile?.();
            onClick();
          }}
        >
          <Icon name="ArrowUpRight" aria-hidden="true" />
          Open
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SectionSidebarLabel({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        CHROME_SECTION_LABEL_CLASS,
        SIDEBAR_STANDARD_ROW_PADDING_CLASS,
      )}
    >
      {children}
    </div>
  );
}

const PLUGIN_SIDEBAR_APPS: Readonly<Record<string, SidebarSpace>> = {
  "plugin-chat-topics": "inbox",
  "plugin-automations": "bots",
  "plugin-team-chat": "team",
  "plugin-tasks": "work",
  "plugin-canvas": "canvas",
};

export function SectionSidebar({
  children,
  isResizing,
  onResizeMouseDown,
  onResetSidebarWidth,
  scrollMemoryKey,
  testIdPrefix,
  title,
}: {
  children: ReactNode;
  isResizing: boolean;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  scrollMemoryKey?: string;
  testIdPrefix: string;
  /** Heads the phone drawer; app lists show the project instead. */
  title?: string;
}) {
  const isCompactViewport = useIsSidebarCompactViewport();
  const headerActions = useSidebarHeaderActions();
  const isPluginSidebar = testIdPrefix.startsWith("plugin-");
  const pluginApp = PLUGIN_SIDEBAR_APPS[testIdPrefix] ?? "plugins";
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (scrollMemoryKey === undefined) return;

    return attachListMemoryScroll(scrollRef.current, scrollMemoryKey);
  }, [scrollMemoryKey]);

  return (
    <div
      data-testid={`${testIdPrefix}-sidebar-body`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {isPluginSidebar ? (
        <SidebarListHeader
          app={pluginApp}
          testId={`${testIdPrefix}-sidebar-top-reserve-row`}
        />
      ) : isCompactViewport ? (
        <div
          data-testid={`${testIdPrefix}-sidebar-top-reserve-row`}
          className="flex h-[52px] shrink-0 items-center gap-0.5 pr-2 pl-4"
        >
          <h2 className="mr-auto min-w-0 truncate text-[21px] font-[650] tracking-[-0.015em]">
            {title}
          </h2>
          {headerActions}
        </div>
      ) : (
        <SidebarTopReserveRow
          testId={`${testIdPrefix}-sidebar-top-reserve-row`}
        />
      )}
      <SidebarContent ref={scrollRef}>
        <div className="min-w-0 px-2">{children}</div>
      </SidebarContent>
      <SidebarResizeHandle
        testId={`${testIdPrefix}-sidebar-resize-handle`}
        isResizing={isResizing}
        onMouseDown={onResizeMouseDown}
        onResetWidth={onResetSidebarWidth}
      />
    </div>
  );
}
