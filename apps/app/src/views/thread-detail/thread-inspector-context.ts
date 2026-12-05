import { createContext, useContext } from "react";
import type { ExperimentalThreadInspectorState } from "@omnyo/plugin-sdk";

const ThreadInspectorContext = createContext<ExperimentalThreadInspectorState>({
  open: false,
  activeTab: null,
});

export const ThreadInspectorProvider = ThreadInspectorContext.Provider;

export function useThreadInspector(): ExperimentalThreadInspectorState {
  return useContext(ThreadInspectorContext);
}
