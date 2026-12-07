export type ShellTabId = "chats" | "inbox" | "team" | "apps" | "search";

export interface ShellTab {
  id: ShellTabId;
  routeName: string;
  title: string;
  sfSymbol:
    | "bubble.left"
    | "tray"
    | "bubble.left.and.bubble.right"
    | "square.grid.2x2"
    | "magnifyingglass";
  rootPath: string;
  role: "search" | null;
}

export const SHELL_TABS: readonly ShellTab[] = [
  {
    id: "chats",
    routeName: "index",
    title: "Chats",
    sfSymbol: "bubble.left",
    rootPath: "/native/chats",
    role: null,
  },
  {
    id: "inbox",
    routeName: "inbox",
    title: "Inbox",
    sfSymbol: "tray",
    rootPath: "/native/inbox",
    role: null,
  },
  {
    id: "team",
    routeName: "team",
    title: "Team",
    sfSymbol: "bubble.left.and.bubble.right",
    rootPath: "/plugins/team-chat/chat",
    role: null,
  },
  {
    id: "apps",
    routeName: "apps",
    title: "Apps",
    sfSymbol: "square.grid.2x2",
    rootPath: "/native/apps",
    role: null,
  },
  {
    id: "search",
    routeName: "search",
    title: "Search",
    sfSymbol: "magnifyingglass",
    rootPath: "/native/search",
    role: "search",
  },
];

export function shellTab(id: ShellTabId): ShellTab {
  const tab = SHELL_TABS.find((candidate) => candidate.id === id);

  if (tab === undefined) throw new Error(`Unknown shell tab: ${id}`);

  return tab;
}

export function usesNativeShellTabs(device: {
  os: string;
  isPad: boolean;
}): boolean {
  return device.os === "ios" && !device.isPad;
}

export function buildNativeTabBarScript(tabId: ShellTabId): string {
  return `
document.documentElement.dataset.nativeTabBar = ${JSON.stringify(tabId)};
true;
`;
}

export function joinInjectedScripts(
  scripts: readonly (string | null)[],
): string {
  return scripts.filter((script) => script !== null).join("\n");
}
