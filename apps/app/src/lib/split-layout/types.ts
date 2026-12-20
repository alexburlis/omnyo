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
      kind: "chat-picker";
      pickerId: string;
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

export interface PaneTab {
  tabId: string;
  content: PaneContent;
}

export interface PaneNode {
  type: "pane";
  paneId: string;
  tabs: PaneTab[];
  activeTabId: string;
}

export interface SplitNode {
  type: "split";
  dir: "row" | "col";
  sizes: number[];
  children: LayoutNode[];
}

export type LayoutNode = PaneNode | SplitNode;

export interface SplitLayout {
  version: 2;
  root: LayoutNode;
  focusedPaneId: string;
}

export type ClosedPaneHistoryEntry =
  | {
      kind: "tab";
      paneId: string;
      leftNeighborPaneId: string | null;
      index: number;
      tab: PaneTab;
    }
  | {
      kind: "pane";
      pane: PaneNode;
      leftNeighborPaneId: string | null;
    };

export type SplitSide = "left" | "right" | "top" | "bottom";

export type SplitPath = readonly number[];
