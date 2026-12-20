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
