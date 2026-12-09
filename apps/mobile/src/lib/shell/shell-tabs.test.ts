import { describe, expect, it } from "vitest";
import {
  buildNativeTabBarScript,
  joinInjectedScripts,
  SHELL_TABS,
  shellTab,
  usesNativeShellTabs,
} from "./shell-tabs";

describe("shell tabs", () => {
  it("lists Chats, Inbox, Team and Apps, then the separate Search tab", () => {
    expect(
      SHELL_TABS.map((tab) => [tab.title, tab.sfSymbol, tab.role]),
    ).toEqual([
      ["Chats", "bubble.left", null],
      ["Inbox", "tray", null],
      ["Team", "bubble.left.and.bubble.right", null],
      ["Apps", "square.grid.2x2", null],
      ["Search", "magnifyingglass", "search"],
    ]);
  });

  it("keeps Chats on the index route so /webview links land there", () => {
    expect(shellTab("chats").routeName).toBe("index");
  });

  it("roots each tab at an app-relative web path", () => {
    expect(SHELL_TABS.map((tab) => tab.rootPath)).toEqual([
      "/native/chats",
      "/native/inbox",
      "/plugins/team-chat/chat",
      "/native/apps",
      "/native/search",
    ]);
  });

  it.each([
    [{ os: "ios", isPad: false }, false],
    [{ os: "ios", isPad: true }, false],
    [{ os: "android", isPad: false }, false],
  ])("uses the single-WebView sidebar shell for %o (native tabs %s)", (device, expected) => {
    expect(usesNativeShellTabs(device)).toBe(expected);
  });

  it("flags the page with the tab it is hosted in", () => {
    const dataset: Record<string, string> = {};

    new Function("document", buildNativeTabBarScript("inbox"))({
      documentElement: { dataset },
    });

    expect(dataset).toEqual({ nativeTabBar: "inbox" });
  });

  it("joins injected scripts and skips missing ones", () => {
    expect(joinInjectedScripts(["a;", null, "b;"])).toBe("a;\nb;");
  });
});
