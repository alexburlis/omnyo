import type { PluginComposerScope } from "@omnyo/plugin-sdk";
import { createContext, useContext, type ReactNode } from "react";

export interface ComposerThreadDetails {
  content: ReactNode;
  machineId: string | null;
}

export const ComposerThreadDetailsContext =
  createContext<ComposerThreadDetails | null>(null);

export function useComposerThreadDetails(
  scopeKind: PluginComposerScope["kind"] | undefined,
  suppressed = false,
) {
  const details = useContext(ComposerThreadDetailsContext);

  return scopeKind === "thread" && !suppressed ? details : null;
}
