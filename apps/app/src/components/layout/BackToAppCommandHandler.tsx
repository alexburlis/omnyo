import { useSettingsNavigate } from "@/hooks/useAppSettingsRouteMemory";
import {
  useIsMobileSidebarOpen,
  useCloseMobileSidebar,
} from "@/components/ui/sidebar";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";

export function BackToAppCommandHandler({ routePath }: { routePath: string }) {
  const navigate = useSettingsNavigate();
  const drawerOpen = useIsMobileSidebarOpen();
  const closeDrawer = useCloseMobileSidebar();

  useAppCommandHandler("app.back", () => {
    if (drawerOpen) closeDrawer();
    else navigate(routePath);

    return true;
  });

  return null;
}
