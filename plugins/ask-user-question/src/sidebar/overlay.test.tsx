// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("../../app.js"));

const emptyCallbackSdk = {
  experimental_attention: {
    snapshot: async () => ({ questions: [], callbacks: [] }),
  },
  subscribe: () => () => {},
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) =>
    window.clearTimeout(id),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function thread(
  id: string,
  indicator: PluginSidebarThread["indicator"],
): PluginSidebarThread {
  return {
    ...makeThreadResponse({ id }),
    displayTitle: id,
    experimental_subtitle: null,
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator,
    indicatorLabel: null,
    isUnread: true,
    isPinned: false,
    pinSortKey: null,
    isArchived: false,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    href: `/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
  };
}

it("keeps the legacy question renderer and one native sidebar overlay", () => {
  expect(app.pendingInteractions.map(({ id }) => id)).toEqual([
    "ask-user-question",
  ]);
  expect(app.appOverlays.map(({ id }) => id)).toEqual(["sidebar-highlight"]);
});

it("decorates native attention, respects settings, remounts with the sidebar and cleans up", async () => {
  const root = document.createElement("aside");
  root.dataset.sidebar = "content";
  root.innerHTML =
    '<a data-sidebar-thread-id="input"></a><a data-sidebar-thread-id="done"></a><a data-sidebar-thread-id="queued"></a>';
  document.body.append(root);
  const overlay = app.appOverlays[0];

  if (overlay === undefined) throw new Error("Missing sidebar overlay");

  const slot = renderSlot(
    overlay,
    {
      pluginId: "ask-user-question",
      generation: 1,
      signal: new AbortController().signal,
    },
    {
      settings: { unreadSuccess: false, intensity: "bold" },
      sdk: emptyCallbackSdk,
      sidebarThreads: {
        threads: [
          thread("input", "waiting-for-input"),
          { ...thread("done", "open"), isUnread: true },
          {
            ...thread("queued", "open"),
            queuedWork: "waiting",
            isUnread: false,
          },
        ],
      },
    },
  );

  try {
    await waitFor(() =>
      expect(
        root
          .querySelector('[data-sidebar-thread-id="input"]')
          ?.getAttribute("data-needs-you"),
      ).toBe("needs-input"),
    );
    expect(
      root
        .querySelector('[data-sidebar-thread-id="done"]')
        ?.hasAttribute("data-needs-you"),
    ).toBe(false);
    expect(
      root
        .querySelector('[data-sidebar-thread-id="queued"]')
        ?.getAttribute("data-needs-you-queued"),
    ).toBe("waiting");
    expect(
      document.documentElement.getAttribute("data-needs-you-intensity"),
    ).toBe("bold");

    const rebuilt = root.cloneNode(true);

    if (!(rebuilt instanceof HTMLElement))
      throw new Error("Invalid sidebar fixture");
    rebuilt.querySelectorAll("a").forEach((anchor) => {
      anchor.removeAttribute("data-needs-you");
      anchor.removeAttribute("data-needs-you-queued");
    });
    root.replaceWith(rebuilt);
    await waitFor(() =>
      expect(
        rebuilt
          .querySelector('[data-sidebar-thread-id="input"]')
          ?.getAttribute("data-needs-you"),
      ).toBe("needs-input"),
    );
    slot.unmount();
    expect(
      rebuilt.querySelector("[data-needs-you], [data-needs-you-queued]"),
    ).toBeNull();
    expect(document.getElementById("needs-you-sidebar-highlight")).toBeNull();
    expect(
      document.documentElement.hasAttribute("data-needs-you-intensity"),
    ).toBe(false);
    rebuilt.remove();
  } finally {
    slot.unmount();
    root.remove();
  }
});

it("highlights live unread finished threads and live queued work when settings are enabled", async () => {
  const root = document.createElement("aside");
  root.dataset.sidebar = "content";
  root.innerHTML =
    '<a data-sidebar-thread-id="unread-done"></a><a data-sidebar-thread-id="queued-live"></a><a data-sidebar-thread-id="queued-err"></a>';
  document.body.append(root);
  const overlay = app.appOverlays[0];

  if (overlay === undefined) throw new Error("Missing sidebar overlay");

  const slot = renderSlot(
    overlay,
    {
      pluginId: "ask-user-question",
      generation: 1,
      signal: new AbortController().signal,
    },
    {
      settings: { unreadSuccess: true, queued: true, working: true },
      sdk: emptyCallbackSdk,
      sidebarThreads: {
        threads: [
          { ...thread("unread-done", "ready-to-archive"), isUnread: true },
          {
            ...thread("queued-live", "runtime"),
            queuedWork: "waiting",
            isUnread: false,
          },
          {
            ...thread("queued-err", "open"),
            queuedWork: "failed",
            isUnread: false,
          },
        ],
      },
    },
  );

  try {
    await waitFor(() =>
      expect(
        root
          .querySelector('[data-sidebar-thread-id="unread-done"]')
          ?.getAttribute("data-needs-you"),
      ).toBe("unread-success"),
    );
    expect(
      root
        .querySelector('[data-sidebar-thread-id="queued-live"]')
        ?.getAttribute("data-needs-you-queued"),
    ).toBe("waiting");
    expect(
      root
        .querySelector('[data-sidebar-thread-id="queued-err"]')
        ?.getAttribute("data-needs-you-queued"),
    ).toBe("failed");
    expect(
      JSON.parse(
        document.documentElement.getAttribute(
          "data-omnyo-sidebar-unread-targets",
        ) ?? "[]",
      ),
    ).toEqual(["unread-done"]);
  } finally {
    slot.unmount();
    root.remove();
  }
});

it("shows the animated callback chain only while hovering a linked sidebar row", async () => {
  const root = document.createElement("aside");
  root.dataset.sidebar = "content";
  root.innerHTML = ["waiting", "target", "other", "other-target", "unlinked"]
    .map(
      (id) =>
        `<div class="omnyo-sidebar-hover-actions-row"><a href="#${id}" data-sidebar-thread-id="${id}">${id}</a></div>`,
    )
    .join("");
  document.body.append(root);
  const overlay = app.appOverlays[0];
  const [waiting, target, , , unlinked] = root.querySelectorAll("a");

  if (!overlay || !waiting || !target || !unlinked)
    throw new Error("Incomplete callback sidebar fixture");

  Object.defineProperty(root, "clientHeight", { value: 300 });

  for (const [index, row] of [...root.children].entries()) {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, index * 40, 200, 40),
    );
  }

  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 200, 300),
  );
  let hit: Element | null = null;

  const originalHitTest = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );

  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => hit,
  });

  const snapshot = vi.fn(async () => ({
    questions: [],
    callbacks: [
      { id: "first", threadId: "waiting", sourceThreadId: "target" },
      { id: "second", threadId: "other", sourceThreadId: "other-target" },
    ].map((wait) => ({
      ...wait,
      sourceTitle: wait.sourceThreadId,
      reason: "Resume after this chat",
      matchText: "Done",
      sourceState: "working" as const,
      createdAt: 1,
      afterSeq: 0,
    })),
  }));

  const slot = renderSlot(
    overlay,
    {
      pluginId: "ask-user-question",
      generation: 1,
      signal: new AbortController().signal,
    },
    {
      settings: { callbacks: true },
      sidebarThreads: {
        threads: [
          { ...thread("waiting", "callback-waiting"), isUnread: false },
          { ...thread("target", "runtime"), isUnread: false },
          { ...thread("other", "callback-waiting"), isUnread: false },
          { ...thread("other-target", "runtime"), isUnread: false },
        ],
      },
      sdk: {
        experimental_attention: { snapshot },
        subscribe: () => () => {},
      },
    },
  );

  try {
    await waitFor(() =>
      expect(waiting.getAttribute("data-needs-you")).toBe("callback"),
    );
    target.focus();
    expect(document.querySelector(".needs-you-links-layer")).toBeNull();
    expect(root.querySelector("[data-needs-you-link]")).toBeNull();

    hit = target;
    fireEvent.pointerOver(target, { pointerType: "mouse" });
    await waitFor(() =>
      expect(
        document.querySelector(".needs-you-links-layer .arc.live"),
      ).not.toBeNull(),
    );
    expect(
      document.querySelectorAll(".needs-you-links-layer .dot"),
    ).toHaveLength(2);
    expect(
      document.querySelector(".needs-you-link-card")?.textContent,
    ).toContain("Calls back to");
    expect(
      document.querySelector(".needs-you-link-card")?.textContent,
    ).toContain("waiting");

    hit = unlinked;
    fireEvent.pointerOut(target, {
      relatedTarget: unlinked,
      pointerType: "mouse",
    });
    await waitFor(() =>
      expect(document.querySelector(".needs-you-links-layer")).toBeNull(),
    );
    expect(document.querySelector(".needs-you-link-card")).toBeNull();
    expect(root.querySelector("[data-needs-you-link]")).toBeNull();
    expect(waiting.getAttribute("data-needs-you")).toBe("callback");
  } finally {
    if (originalHitTest)
      Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
    slot.unmount();
    root.remove();
  }
});

it.each([false, true])(
  "ignores a retired working setting (%s) without marking running rows",
  async (working) => {
    const root = document.createElement("aside");
    root.dataset.sidebar = "content";
    root.innerHTML =
      '<a data-sidebar-thread-id="marker"></a><a data-sidebar-thread-id="working"></a><a data-sidebar-thread-id="draft"></a>';
    document.body.append(root);
    const overlay = app.appOverlays[0];

    if (!overlay) throw new Error("missing sidebar overlay");

    const slot = renderSlot(
      overlay,
      {
        pluginId: "ask-user-question",
        generation: 1,
        signal: new AbortController().signal,
      },
      {
        settings: { working },
        sidebarThreads: {
          threads: [
            thread("marker", "waiting-for-input"),
            thread("working", "runtime"),
            thread("draft", "working-draft"),
          ],
        },
        sdk: {
          experimental_attention: {
            snapshot: async () => ({ questions: [], callbacks: [] }),
          },
          subscribe: () => () => {},
        },
      },
    );

    try {
      await waitFor(() =>
        expect(
          root
            .querySelector('[data-sidebar-thread-id="marker"]')
            ?.getAttribute("data-needs-you"),
        ).toBe("needs-input"),
      );
      expect(
        root
          .querySelector('[data-sidebar-thread-id="working"]')
          ?.hasAttribute("data-needs-you"),
      ).toBe(false);
      expect(
        root
          .querySelector('[data-sidebar-thread-id="draft"]')
          ?.hasAttribute("data-needs-you"),
      ).toBe(false);
    } finally {
      slot.unmount();
      root.remove();
    }
  },
);
