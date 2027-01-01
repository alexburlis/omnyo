import { createContext, type ReactNode } from "react";

export type ConversationSpace = "agents" | "inbox" | "bots";

export interface ConversationNavigation {
  space: ConversationSpace;
  openSpace: (space: ConversationSpace) => void;
  onScopeChange: () => void;
  search: () => void;
  manage?: () => void;
}

export interface SidebarOverrides extends ConversationNavigation {
  newChat: () => void;
  list: ReactNode;
}

export const ConversationNavigationContext =
  createContext<ConversationNavigation | null>(null);

export const SidebarOverridesContext = createContext<SidebarOverrides | null>(
  null,
);
