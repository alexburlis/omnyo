import { useEffect, useRef } from "react";
import { FooterItemControls } from "@/components/settings/SidebarFooterSettings";
import { SidebarFooterCustomizeHeader } from "./SidebarFooterCustomizeHeader";

export interface SidebarFooterCustomizeProps {
  onDone: () => void;
}

export function SidebarFooterCustomize({
  onDone,
}: SidebarFooterCustomizeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    containerRef.current
      ?.querySelector<HTMLButtonElement>('[role="switch"]')
      ?.focus();
  }, []);

  return (
    <div
      ref={containerRef}
      className="space-y-2 py-1"
      data-testid="sidebar-footer-customize-inline"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onDone();
      }}
    >
      <SidebarFooterCustomizeHeader onDone={onDone} />
      <FooterItemControls placement="sidebar" />
    </div>
  );
}
