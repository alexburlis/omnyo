import type { PluginApi } from "@omnyo/plugin-sdk";

export type TasksChannel =
  | "tasks:changed"
  | "projects:changed"
  | "comments:changed"
  | "threads:changed"
  | "work:changed";

export function tasksAudience(_api: PluginApi): string[] {
  return ["local-owner"];
}

export function publishTasksSignal(
  api: PluginApi,
  channel: TasksChannel,
  payload: unknown,
): void {
  api.realtime.publish(channel, payload, { userIds: tasksAudience(api) });
}
