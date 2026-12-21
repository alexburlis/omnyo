export type PaneContent =
  | {
      kind: "thread";
      projectId: string;
      threadId: string;
      routeSuffix?: string;
    }
  | {
      kind: "new-thread";
    }
  | {
      kind: "plugin-panel";
      pluginId: string;
      panelPath: string;
      /** Encoded path segments delivered to the plugin, without search or hash. */
      subPath: string;
      routeSuffix?: string;
    }
  | {
      kind: "plugin-detail";
      pluginId: string;
    };

export interface PaneNode {
  type: "pane";
  paneId: string;
  content: PaneContent;
}

export interface SplitNode {
  type: "split";
  dir: "row" | "col";
  sizes: number[];
  children: LayoutNode[];
}

export type LayoutNode = PaneNode | SplitNode;

export interface SplitLayout {
  version: 3;
  root: LayoutNode;
  focusedPaneId: string;
}

export type SplitSide = "left" | "right" | "top" | "bottom";

export type SplitPath = readonly number[];
