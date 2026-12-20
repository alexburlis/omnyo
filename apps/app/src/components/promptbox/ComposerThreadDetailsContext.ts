import type { PluginComposerScope } from "@omnyo/plugin-sdk";
import { useInterfaceOption } from "@/lib/interface-detail";
import { createContext, useContext, type ReactNode } from "react";

export interface ComposerThreadDetails {
  content: ReactNode;
  machineId: string | null;
}

export const ComposerThreadDetailsContext =
  createContext<ComposerThreadDetails | null>(null);

export function useComposerThreadDetails(
  scopeKind: PluginComposerScope["kind"] | undefined,
  quietDesktop: boolean,
  suppressed = false,
) {
  const details = useContext(ComposerThreadDetailsContext);

  const idleDetails = useInterfaceOption("idleDetails");

  return scopeKind === "thread" && (!quietDesktop || idleDetails) && !suppressed
    ? details
    : null;
}
