import type { ReactNode } from "react";
import { FooterStatusLine } from "@/components/plugin/FooterStatusLine";
import {
  PluginFooterSidebarCards,
  PluginSidebarFooterCards,
} from "@/components/plugin/PluginSidebarFooterCards";

export function MobileBottomRail({
  settings,
  children,
}: {
  settings: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="sidebar-bottom-rail"
      className="@container/app-footer -mb-[var(--omnyo-effective-safe-bottom,env(safe-area-inset-bottom))] flex flex-col border-t border-(--material-drawer-border,var(--border-seam)) bg-surface-recessed pb-[var(--omnyo-effective-safe-bottom,env(safe-area-inset-bottom))] text-xs text-muted-foreground select-none"
    >
      <div className="flex items-stretch">
        <div className="flex h-11 shrink-0 items-center px-1">
          <PluginSidebarFooterCards placement="feedback" />
          {settings}
        </div>
        <div className="flex h-11 min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-1 [scrollbar-width:none]">
          <FooterStatusLine fadePx={12}>
            <div className="flex h-full items-center gap-1.5 pl-0.5 empty:hidden">
              <PluginSidebarFooterCards placement="status" />
            </div>
          </FooterStatusLine>
          <div
            data-mobile-rail-actions=""
            className="flex shrink-0 items-center"
          >
            <div data-footer-region="sidebar" className="contents">
              <PluginFooterSidebarCards />
            </div>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
