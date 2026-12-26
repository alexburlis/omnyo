import { useSetAtom } from "jotai";
import { browserPlatform, presentAppShortcut } from "@/lib/app-keybindings";
import { shortcutGuideAtom, shortcutGuideBinding } from "@/lib/shortcut-guide";
import { useSettingsNavigate } from "@/hooks/useAppSettingsRouteMemory";
import { useOptionalSidebarActions } from "@/components/ui/sidebar.js";

export function useAccountNavigation() {
  const navigate = useSettingsNavigate();
  const sidebar = useOptionalSidebarActions();

  return (path: string) => {
    sidebar?.closeMobileSidebar();
    navigate(path);
  };
}

export function useAccountShortcutGuide() {
  const sidebar = useOptionalSidebarActions();
  const setGuide = useSetAtom(shortcutGuideAtom);

  return {
    shortcut: presentAppShortcut(shortcutGuideBinding, browserPlatform()),
    open: () => {
      sidebar?.closeMobileSidebar();
      setGuide("expanded");
    },
  };
}
