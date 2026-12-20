import { paneContentForPathname, type PaneContent } from "@/lib/split-layout";
import type { SidebarSpace } from "./sidebarScope";

export function railSpacePaneContent(
  space: SidebarSpace,
  rememberedRoute: string,
): PaneContent {
  if (space === "agents") return { kind: "new-thread" };
  const content = paneContentForPathname(rememberedRoute);

  if (content?.kind !== "plugin-panel") {
    throw new Error(`Expected a plugin panel for ${space}`);
  }

  return content;
}
