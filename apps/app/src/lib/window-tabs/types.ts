export interface WindowTab {
  id: string;
  url: string;
  title: string;
}

export interface WindowTabsState {
  tabs: WindowTab[];
  activeTabId: string;
}

export type WindowTabDirection = "previous" | "next";
