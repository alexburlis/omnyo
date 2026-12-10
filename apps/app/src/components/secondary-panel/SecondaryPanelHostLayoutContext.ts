import { createContext } from "react";

export interface SecondaryPanelHostLayout {
  isOpen: boolean;
  isSuppressed: boolean;
  pinsCornerToggle: boolean;
  onToggle?: () => void;
}

export const SecondaryPanelHostLayoutContext =
  createContext<SecondaryPanelHostLayout | null>(null);
