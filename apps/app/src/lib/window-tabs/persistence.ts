import { z } from "zod";
import { MAX_WINDOW_TABS } from "./ops";
import type { WindowTabsState } from "./types";

export const WINDOW_TABS_SCHEMA_VERSION = 1;

export const WINDOW_TABS_STORAGE_KEY = "omnyo.windowTabs";

const windowTabSchema = z
  .object({
    id: z.string().min(1),
    url: z.string().startsWith("/"),
    title: z.string(),
  })
  .strict();

const windowTabsStateSchema: z.ZodType<WindowTabsState> = z
  .object({
    tabs: z.array(windowTabSchema).min(1).max(MAX_WINDOW_TABS),
    activeTabId: z.string().min(1),
  })
  .strict()
  .superRefine((state, context) => {
    const ids = state.tabs.map((tab) => tab.id);

    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        message: "Window tab IDs must be unique",
        path: ["tabs"],
      });
    }

    if (!ids.includes(state.activeTabId)) {
      context.addIssue({
        code: "custom",
        message: "The active window tab must exist",
        path: ["activeTabId"],
      });
    }
  });

const storedWindowTabsSchema = z
  .object({
    version: z.literal(WINDOW_TABS_SCHEMA_VERSION),
    state: windowTabsStateSchema,
  })
  .strict();

export function serializeWindowTabs(state: WindowTabsState): string {
  return JSON.stringify({ version: WINDOW_TABS_SCHEMA_VERSION, state });
}

export function deserializeWindowTabs(
  storedValue: string | null,
): WindowTabsState | null {
  if (storedValue === null || storedValue.length === 0) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(storedValue);
    const result = storedWindowTabsSchema.safeParse(parsed);

    return result.success ? result.data.state : null;
  } catch {
    return null;
  }
}
