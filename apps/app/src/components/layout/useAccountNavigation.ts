import { useSetAtom } from "jotai";
import { browserPlatform, presentAppShortcut } from "@/lib/app-keybindings";
import { shortcutGuideAtom, shortcutGuideBinding } from "@/lib/shortcut-guide";
import { useNavigate } from "react-router-dom";
import { useOptionalSidebarActions } from "@/components/ui/sidebar.js";

export function useAccountNavigation() {
  const navigate = useNavigate();
  const sidebar = useOptionalSidebarActions();

  return (path: string) => {
    sidebar?.closeMobileSidebar();
    void navigate(path);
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
