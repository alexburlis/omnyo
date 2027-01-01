import { createContext, type ReactNode } from "react";
import type { ThreadActionsContextValue } from "./thread-actions-context";

export const ThreadSurfaceOverridesContext = createContext<{
  actions: Partial<ThreadActionsContextValue>;
  footer: (threadId: string) => ReactNode;
  archiveIcon?: ReactNode;
  menuAction?: (threadId: string, key: string) => (() => void) | undefined;
} | null>(null);
