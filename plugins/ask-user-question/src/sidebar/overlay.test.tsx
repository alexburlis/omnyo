// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("../../app.js"));

let frames = 0;

const settle = (ms: number) =>
  new Promise((resolve) => window.setTimeout(resolve, ms));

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
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames += 1;

    return window.setTimeout(() => callback(performance.now()), 0);
  });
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

type ChainFixture = {
  root: HTMLElement;
  anchors: Record<string, HTMLAnchorElement>;
  setHit(element: Element | null): void;
  restore(): void;
};

const CHAIN_IDS = ["waiting", "target", "other", "other-target", "unlinked"];

function chainSidebar(
  tops: Partial<Record<string, number>> = {},
): ChainFixture {
  const root = document.createElement("aside");
  root.dataset.sidebar = "content";
  root.innerHTML = CHAIN_IDS.map(
    (id) =>
      `<div class="omnyo-sidebar-hover-actions-row"><a href="#${id}" data-sidebar-thread-id="${id}">${id}</a></div>`,
  ).join("");
  document.body.append(root);
  const anchors: Record<string, HTMLAnchorElement> = {};

  for (const anchor of root.querySelectorAll("a")) {
    const id = anchor.dataset.sidebarThreadId ?? "";
    anchors[id] = anchor;
    const row = anchor.parentElement;

    if (row === null) throw new Error("Incomplete callback sidebar fixture");
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(6, tops[id] ?? CHAIN_IDS.indexOf(id) * 40, 194, 40),
    );
  }

  Object.defineProperty(root, "clientHeight", { value: 300 });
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

  return {
    root,
    anchors,
    setHit(element) {
      hit = element;
    },
    restore() {
      if (originalHitTest)
        Object.defineProperty(document, "elementFromPoint", originalHitTest);
      else Reflect.deleteProperty(document, "elementFromPoint");
      root.remove();
    },
  };
}

function renderChain(threadId: string | null) {
  const overlay = app.appOverlays[0];

  if (!overlay) throw new Error("Missing sidebar overlay");

  const snapshot = vi.fn(async () => ({
    questions: [],
    callbacks: [
      { id: "first", threadId: "waiting", sourceThreadId: "target" },
      { id: "second", threadId: "other", sourceThreadId: "other-target" },
    ].map((wait) => ({
      ...wait,
      sourceTitle: wait.sourceThreadId,
      reason: `Resume ${wait.threadId} after this chat`,
      matchText: "Done",
      sourceState: "working" as const,
      createdAt: 1,
      afterSeq: 0,
    })),
  }));

  return renderSlot(
    overlay,
    {
      pluginId: "ask-user-question",
      generation: 1,
      signal: new AbortController().signal,
    },
    {
      settings: { callbacks: true },
      visibleContext: {
        view: threadId === null ? "compose" : "thread",
        projectId: null,
        threadId,
        panel: null,
      },
      sidebarThreads: {
        threads: [
          { ...thread("waiting", "callback-waiting"), isUnread: false },
          { ...thread("target", "runtime"), isUnread: false },
          { ...thread("other", "callback-waiting"), isUnread: false },
          { ...thread("other-target", "runtime"), isUnread: false },
          { ...thread("unlinked", "open"), isUnread: false },
        ],
      },
      sdk: {
        experimental_attention: { snapshot },
        subscribe: () => () => {},
      },
    },
  );
}

const beadIds = () =>
  [...document.querySelectorAll(".needs-you-links-layer .nyl-bead")].map(
    (bead) => bead.getAttribute("data-thread-id"),
  );

const related = (root: Element) =>
  Object.fromEntries(
    [...root.querySelectorAll("[data-needs-you-link-related]")].map(
      (anchor) => [
        anchor.getAttribute("data-sidebar-thread-id"),
        anchor.getAttribute("data-needs-you-link-related"),
      ],
    ),
  );

it("shows the callback chain while hovering a linked row and nothing for an unlinked open chat", async () => {
  const fixture = chainSidebar();
  const { target, waiting, unlinked } = fixture.anchors;
  const slot = renderChain("unlinked");

  try {
    if (!target || !waiting || !unlinked) throw new Error("Missing rows");
    await waitFor(() =>
      expect(waiting.getAttribute("data-needs-you")).toBe("callback"),
    );
    target.focus();
    expect(document.querySelector(".needs-you-links-layer")).toBeNull();
    expect(
      fixture.root.querySelector("[data-needs-you-link-related]"),
    ).toBeNull();

    fixture.setHit(target);
    fireEvent.pointerOver(target, { pointerType: "mouse" });
    await waitFor(() =>
      expect(
        document.querySelector(".needs-you-links-layer .nyl-spine"),
      ).not.toBeNull(),
    );
    expect(
      document.querySelector(".needs-you-links-layer .nyl-pulse:not(.settle)"),
    ).not.toBeNull();
    expect(beadIds().sort()).toEqual(["target", "waiting"]);
    expect(
      document.documentElement.getAttribute("data-needs-you-link-focus"),
    ).toBe("hover");
    expect(related(fixture.root)).toEqual({
      waiting: "downstream",
      target: "self",
    });

    const card = document.querySelector(".needs-you-link-card");
    expect(card?.textContent).toContain("reports back to");
    expect(card?.textContent).toContain("Working");
    expect(card?.textContent).toContain("Resume waiting after this chat");
    expect(
      [...(card?.querySelectorAll(".nyl-node") ?? [])].map(
        (node) => (node as HTMLElement).dataset.threadId,
      ),
    ).toEqual(["target", "waiting"]);
    expect(
      card?.querySelector(".nyl-node.subject .nyl-title")?.textContent,
    ).toBe("target");
    expect(document.querySelector(".needs-you-link-edge")).toBeNull();

    fixture.setHit(unlinked);
    fireEvent.pointerOut(target, {
      relatedTarget: unlinked,
      pointerType: "mouse",
    });
    await waitFor(() =>
      expect(document.querySelector(".needs-you-links-layer")).toBeNull(),
    );
    expect(document.querySelector(".needs-you-link-card")).toBeNull();
    expect(
      fixture.root.querySelector("[data-needs-you-link-related]"),
    ).toBeNull();
    expect(
      document.documentElement.hasAttribute("data-needs-you-link-focus"),
    ).toBe(false);
    expect(waiting.getAttribute("data-needs-you")).toBe("callback");
  } finally {
    slot.unmount();
    fixture.restore();
  }
});

it("keeps the open chat's chain on screen without a card, and hover takes over", async () => {
  const fixture = chainSidebar();
  const { other, unlinked } = fixture.anchors;
  const slot = renderChain("waiting");

  try {
    if (!other || !unlinked) throw new Error("Missing rows");
    await waitFor(() =>
      expect(
        document.querySelector(".needs-you-links-layer .nyl-spine"),
      ).not.toBeNull(),
    );
    expect(beadIds().sort()).toEqual(["target", "waiting"]);
    expect(
      document.documentElement.getAttribute("data-needs-you-link-focus"),
    ).toBe("active");
    expect(
      document.querySelector(".needs-you-links-layer .nyl-pulse.settle"),
    ).not.toBeNull();
    expect(document.querySelector(".needs-you-link-card")).toBeNull();
    expect(related(fixture.root)).toEqual({
      waiting: "self",
      target: "upstream",
    });

    fixture.setHit(other);
    fireEvent.pointerOver(other, { pointerType: "mouse" });
    await waitFor(() =>
      expect(
        document.documentElement.getAttribute("data-needs-you-link-focus"),
      ).toBe("hover"),
    );
    expect(beadIds().sort()).toEqual(["other", "other-target"]);
    expect(
      document.querySelector(
        ".needs-you-link-card .nyl-node.subject .nyl-title",
      )?.textContent,
    ).toBe("other");

    fixture.setHit(unlinked);
    fireEvent.pointerOut(other, {
      relatedTarget: unlinked,
      pointerType: "mouse",
    });
    await waitFor(() =>
      expect(
        document.documentElement.getAttribute("data-needs-you-link-focus"),
      ).toBe("active"),
    );
    expect(beadIds().sort()).toEqual(["target", "waiting"]);
    expect(document.querySelector(".needs-you-link-card")).toBeNull();
  } finally {
    slot.unmount();
    fixture.restore();
  }

  expect(document.querySelector(".needs-you-links-layer")).toBeNull();
});

it("offers a chip that opens a linked chat scrolled out of the list", async () => {
  const fixture = chainSidebar({ target: -120 });
  const sidebar = document.createElement("div");
  sidebar.dataset.sidebar = "panel";
  fixture.root.before(sidebar);
  sidebar.append(fixture.root);
  const slot = renderChain("waiting");

  try {
    await waitFor(() =>
      expect(
        document.querySelector('.needs-you-link-edge[data-edge="above"]'),
      ).not.toBeNull(),
    );

    const chip = document.querySelector<HTMLButtonElement>(
      '.needs-you-link-edge[data-edge="above"]',
    );

    expect(sidebar.contains(chip)).toBe(true);
    expect(chip?.textContent).toContain("target");
    expect(chip?.getAttribute("aria-label")).toBe(
      "Open target, linked by a callback",
    );
    expect(beadIds().sort()).toEqual(["target", "waiting"]);
    expect(
      document
        .querySelector(".needs-you-links-layer .nyl-spine")
        ?.getAttribute("d"),
    ).toBe("M 8.5 -100 L 8.5 20");

    chip?.click();
    expect(slot.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "target",
      options: { experimental_userInitiated: true },
    });
    sidebar.setAttribute("inert", "");
    await waitFor(() =>
      expect(sidebar.querySelector(".needs-you-link-edge")).toBeNull(),
    );
  } finally {
    slot.unmount();
    fixture.restore();
    sidebar.remove();
  }

  expect(document.querySelector(".needs-you-link-edge")).toBeNull();
});

it("draws the connector inside the scrolled list and leaves it alone on scroll", async () => {
  const fixture = chainSidebar();
  const slot = renderChain("waiting");

  try {
    await waitFor(() =>
      expect(
        document.querySelector(".needs-you-links-layer .nyl-spine"),
      ).not.toBeNull(),
    );
    const host = fixture.root.firstElementChild;
    expect(host?.classList.contains("needs-you-links-host")).toBe(true);
    expect(host?.querySelector(".needs-you-links-layer")).not.toBeNull();
    expect(
      document.body.querySelector(":scope > .needs-you-links-layer"),
    ).toBeNull();
    const spine = document.querySelector(".needs-you-links-layer .nyl-spine");

    await settle(30);
    const idle = frames;
    await settle(60);
    expect(frames).toBe(idle);

    fireEvent.scroll(fixture.root);
    await settle(30);
    expect(document.querySelector(".needs-you-links-layer .nyl-spine")).toBe(
      spine,
    );
    expect(spine?.isConnected).toBe(true);
  } finally {
    slot.unmount();
    fixture.restore();
  }

  expect(fixture.root.querySelector(".needs-you-links-host")).toBeNull();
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
