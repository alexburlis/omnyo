import type { PaneContent } from "@/lib/split-layout";
import type { SidebarSpace } from "./sidebarScope";

const PANELS = {
  inbox: { pluginId: "chat-topics", panelPath: "inbox" },
  bots: { pluginId: "automations", panelPath: "automations" },
  team: { pluginId: "team-chat", panelPath: "chat" },
  work: { pluginId: "tasks", panelPath: "tasks" },
  canvas: { pluginId: "canvas", panelPath: "p" },
} as const;

export function railSpacePaneContent(
  space: SidebarSpace,
  rememberedRoute: string,
): PaneContent {
  if (space === "agents") return { kind: "new-thread" };
  const panel = PANELS[space];
  const base = `/plugins/${panel.pluginId}/${panel.panelPath}`;
  const suffix = rememberedRoute.slice(base.length).replace(/^\//u, "");

  return {
    kind: "plugin-panel",
    ...panel,
    subPath: suffix
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/"),
  };
}
