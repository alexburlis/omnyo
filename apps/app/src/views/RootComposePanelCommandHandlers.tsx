import { useEffect } from "react";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { useWindowRightPanel } from "@/components/layout/WindowRightPanelToggle";
import { onDesktopCloseWindowRequest } from "@/lib/desktop-close-window-request";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";

interface RootComposePanelCommandHandlersProps {
  isFocused: boolean;
  isOpen: boolean;
  onClose: () => boolean;
  onToggle: () => void;
}

export function RootComposePanelCommandHandlers({
  isFocused,
  isOpen,
  onClose,
  onToggle,
}: RootComposePanelCommandHandlersProps) {
  useAppCommandHandler("panel.toggle", () => {
    if (!isFocused) return false;
    onToggle();

    return true;
  });
  useWindowRightPanel({ isOpen, enabled: isFocused });
  const paneContext = useOptionalPaneContext();
  const reportSinglePaneRightPanel = paneContext?.reportSinglePaneRightPanel;
  useEffect(() => {
    if (!isFocused || reportSinglePaneRightPanel === undefined) return;
    reportSinglePaneRightPanel({ isOpen, onToggle });

    return () => reportSinglePaneRightPanel(null);
  }, [isFocused, isOpen, onToggle, reportSinglePaneRightPanel]);
  useAppCommandHandler("panel.close", () => {
    if (!isFocused) return false;

    return onClose();
  });
  useEffect(() => {
    if (!isFocused) return;

    return onDesktopCloseWindowRequest(onClose);
  }, [isFocused, onClose]);

  return null;
}
