import { createContext, type ReactNode } from "react";

type ConversationSpace = "agents" | "inbox" | "bots";

export interface SidebarOverrides {
  space: ConversationSpace;
  openSpace: (space: ConversationSpace) => void;
  onScopeChange: () => void;
  newChat: () => void;
  search: () => void;
  list: ReactNode;
}

export const SidebarOverridesContext = createContext<SidebarOverrides | null>(
  null,
);
