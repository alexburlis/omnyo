import type { ThreadEventType } from "@omnyo/domain";

export const THREAD_TIMELINE_EXCLUDED_EVENT_TYPES = [
  "thread/started",
  "thread/identity",
  "thread/contextWindowUsage/updated",
  "thread/tokenUsage/updated",
  "provider/rateLimits/updated",
  "turn/diff/updated",
  "turn/mainRun/updated",
] as const satisfies readonly ThreadEventType[];
