import type { ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { appCommandTarget } from "@/lib/app-command-targets";
import { useCloseMobileSidebar } from "@/components/ui/sidebar.js";

/** The foot of the phone drawer: what to do next, then where to go. */
export function SidebarBottomBar({
  actions,
  children,
}: {
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="sidebar-bottom-rail"
      className="-mb-[var(--omnyo-effective-safe-bottom,env(safe-area-inset-bottom))] flex flex-col border-t border-(--material-drawer-border,var(--border-seam)) bg-surface-recessed pb-[var(--omnyo-effective-safe-bottom,env(safe-area-inset-bottom))] select-none"
    >
      {actions}
      {children}
    </div>
  );
}

export function SidebarBottomActions({
  onNewChat,
  onSearch,
}: {
  onSearch?: () => void;
  /** Absent where a chat cannot start, which gives Search the whole row. */
  onNewChat?: () => void;
}) {
  const commandRunner = useAppCommandRunner();
  const closeOnMobile = useCloseMobileSidebar();

  const handleSearch = () => {
    if (onSearch) return onSearch();
    closeOnMobile();
    commandRunner.dispatch("thread.search", null);
  };

  return (
    <div className="flex gap-2 px-3 pt-2 pb-1.5">
      <Button
        type="button"
        variant="ghost"
        aria-label={onNewChat === undefined ? undefined : "Search"}
        {...appCommandTarget("thread.search")}
        className={
          onNewChat === undefined
            ? "h-11 flex-1 gap-2 rounded-[14px] bg-(--rail-track) text-[15.5px] pointer-coarse:h-11 [&_[data-icon-root]]:size-[18px] pointer-coarse:[&_[data-icon-root]]:size-[18px]"
            : "size-11 shrink-0 rounded-[14px] bg-(--rail-track) p-0 pointer-coarse:size-11 [&_[data-icon-root]]:size-[18px] pointer-coarse:[&_[data-icon-root]]:size-[18px]"
        }
        onClick={handleSearch}
      >
        <Icon name="Search" aria-hidden="true" />
        {onNewChat === undefined ? "Search" : null}
      </Button>
      {onNewChat === undefined ? null : (
        <Button
          type="button"
          {...appCommandTarget("thread.new")}
          className="h-11 flex-1 gap-2 rounded-[14px] text-[15.5px] font-[650] pointer-coarse:h-11 [&_[data-icon-root]]:size-[18px] pointer-coarse:[&_[data-icon-root]]:size-[18px]"
          onClick={onNewChat}
        >
          <Icon name="MessageSquarePlus" aria-hidden="true" />
          New chat
        </Button>
      )}
    </div>
  );
}
