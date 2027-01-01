import { describe, expect, it } from "vitest";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import {
  closeNewChatLauncher,
  openNewChatLauncher,
  resolveNewChatEntry,
  type NewChatEntry,
  type NewChatLauncherState,
} from "./new-chat-launcher";

const CLOSED: NewChatLauncherState = { open: false, focusRequest: 3 };

const THREAD_PATH = "/projects/proj_omnyo/threads/thr_abc";

describe("resolveNewChatEntry", () => {
  it.each<{
    name: string;
    launcher: NewChatLauncherState;
    otherModalOpen: boolean;
    compact: boolean;
    pathname: string;
    entry: NewChatEntry["kind"];
  }>([
    {
      name: "focuses an open launcher",
      launcher: { open: true, focusRequest: 3 },
      otherModalOpen: true,
      compact: false,
      pathname: THREAD_PATH,
      entry: "focus-launcher",
    },
    {
      name: "leaves another dialog alone",
      launcher: CLOSED,
      otherModalOpen: true,
      compact: false,
      pathname: THREAD_PATH,
      entry: "ignore",
    },
    {
      name: "opens the launcher in a compact window",
      launcher: CLOSED,
      otherModalOpen: false,
      compact: true,
      pathname: THREAD_PATH,
      entry: "open-launcher",
    },
    {
      name: "opens the launcher in a compact window while the sidebar drawer closes",
      launcher: CLOSED,
      otherModalOpen: true,
      compact: true,
      pathname: THREAD_PATH,
      entry: "open-launcher",
    },
    {
      name: "refocuses the launcher when resized to a compact window",
      launcher: { open: true, focusRequest: 3 },
      otherModalOpen: false,
      compact: true,
      pathname: THREAD_PATH,
      entry: "focus-launcher",
    },
    {
      name: "shows the page when New chat is already on screen",
      launcher: CLOSED,
      otherModalOpen: false,
      compact: false,
      pathname: getRootComposeRoutePath(),
      entry: "show-page",
    },
    {
      name: "opens the launcher in a picker tab",
      launcher: CLOSED,
      otherModalOpen: false,
      compact: false,
      pathname: "/new-tab/first",
      entry: "open-launcher",
    },
    {
      name: "opens the launcher outside the workspace",
      launcher: CLOSED,
      otherModalOpen: false,
      compact: false,
      pathname: "/settings",
      entry: "open-launcher",
    },
    {
      name: "opens the launcher over a chat",
      launcher: CLOSED,
      otherModalOpen: false,
      compact: false,
      pathname: THREAD_PATH,
      entry: "open-launcher",
    },
  ])("$name", ({ launcher, otherModalOpen, compact, pathname, entry }) => {
    expect(
      resolveNewChatEntry({
        launcher,
        otherModalOpen,
        compact,
        pathname,
      }).kind,
    ).toBe(entry);
  });
});

describe("launcher state", () => {
  it("bumps the focus request on every open so a repeat ⌘N refocuses", () => {
    const opened = openNewChatLauncher(CLOSED);

    expect(opened).toEqual({ open: true, focusRequest: 4 });
    expect(openNewChatLauncher(opened)).toEqual({
      open: true,
      focusRequest: 5,
    });
    expect(closeNewChatLauncher(opened)).toEqual({
      open: false,
      focusRequest: 4,
    });
  });
});
