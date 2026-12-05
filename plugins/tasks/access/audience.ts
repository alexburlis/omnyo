import type { PluginApi } from "@omnyo/plugin-sdk";

export type TasksChannel =
  | "tasks:changed"
  | "projects:changed"
  | "comments:changed"
  | "threads:changed"
  | "work:changed";

export function tasksAudience(api: PluginApi): string[] {
  const roster = api.experimental_team?.listMembers() ?? [];

  return [
    ...new Set(["local-owner", ...roster.map((member) => member.userId)]),
  ];
}

export function publishTasksSignal(
  api: PluginApi,
  channel: TasksChannel,
  payload: unknown,
): void {
  api.realtime.publish(channel, payload, { userIds: tasksAudience(api) });
}
