// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import type { SplitDragConfig } from "@/lib/split-drag/splitDragSession";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  createPaneNode,
  getActiveContent,
  listPanes,
  paneContentRoute,
  type PaneNode,
} from "@/lib/split-layout";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { renderWithProviders } from "@/test/renderWithProviders";
import { usePluginPaneContentDrag } from "./usePluginPaneContentDrag";

const begin = vi.hoisted(() => vi.fn<(config: SplitDragConfig) => void>());

vi.mock("@/lib/split-drag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/split-drag")>()),
  beginSplitDrag: begin,
}));

const options = {
  panelPath: "chat",
  subPath: "channel/ch_1",
  title: "Engineering",
};

const target = {
  kind: "plugin-panel",
  pluginId: "team-chat",
  panelPath: "chat",
  subPath: "channel/ch_1",
} as const;

function makePane(index: number): PaneNode {
  return createPaneNode(`pane-${index}`, {
    kind: "thread",
    projectId: "proj_1",
    threadId: `thr_${index}`,
  });
}

function setup({
  count = 1,
  compact = false,
  registered = true,
  includeWork = false,
  workSubPath = "board",
} = {}) {
  const store = createStore();

  const panes = Array.from({ length: count }, (_, index) =>
    makePane(index + 1),
  );

  const first = panes[0];

  if (first === undefined) throw new Error("At least one pane is required");

  store.set(splitLayoutAtom, {
    version: 3,
    root:
      panes.length === 1
        ? first
        : {
            type: "split",
            dir: "row",
            sizes: panes.map(() => 1 / panes.length),
            children: panes,
          },
    focusedPaneId: first.paneId,
  });

  if (registered) {
    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "chat",
            title: "Team",
            icon: "MessageSquare",
            path: "chat",
            component: () => null,
          },
        ],
      }),
    );
  }

  const work = {
    title: "Work board",
    panelPath: "tasks",
    subPath: workSubPath,
  };

  if (includeWork) {
    setPluginSlotRegistrations(
      "tasks",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "tasks",
            title: "Work",
            icon: "ListTodo",
            path: "tasks",
            component: () => null,
          },
        ],
      }),
    );
  }

  function Row({ destination }: { destination: typeof options }) {
    const drag = usePluginPaneContentDrag(destination);

    return createElement(
      "button",
      {
        onPointerDown: drag.onPointerDown,
        onClick: drag.openBeside,
        disabled: !drag.canOpenBeside,
        "data-open-beside-label": drag.openBesideLabel,
      },
      `Open ${destination.title} beside`,
    );
  }

  const rows = [
    createElement(
      PluginContext.Provider,
      { value: "team-chat" },
      createElement(Row, { destination: options }),
    ),
    ...(includeWork
      ? [
          createElement(
            PluginContext.Provider,
            { value: "tasks" },
            createElement(Row, { destination: work }),
          ),
        ]
      : []),
  ];

  renderWithProviders(createElement("div", null, ...rows), {
    router: true,
    store,
    compactViewport: compact,
  });

  return {
    button: screen.getByRole("button", { name: "Open Engineering beside" }),
    read: () => {
      const layout = store.get(splitLayoutAtom);

      if (layout === null) throw new Error("Missing split layout");

      return { layout, panes: listPanes(layout.root) };
    },
  };
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  begin.mockClear();
});

it("opens a plugin row's exact subpath beside the focused chat", () => {
  const { button, read } = setup();
  fireEvent.click(button);
  const { layout, panes } = read();
  expect(panes.map(getActiveContent)).toEqual([
    getActiveContent(makePane(1)),
    target,
  ]);

  const focusedPane = panes.find(
    (pane) => pane.paneId === layout.focusedPaneId,
  );

  expect(focusedPane ? getActiveContent(focusedPane) : undefined).toEqual(
    target,
  );
});

it("encodes programmatic Work filters exactly once for a plugin drag", () => {
  const { read } = setup({
    includeWork: true,
    workSubPath: "work/all?layout=list&who=me&item=OMN-1",
  });

  const button = screen.getByRole("button", { name: "Open Work board beside" });
  fireEvent(
    button,
    new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  const config = begin.mock.lastCall?.[0];

  if (!config) throw new Error("Expected split drag setup");
  act(() => config.onDrop({ paneId: "pane-1", zone: "right" }));
  const content = getActiveContent(read().panes[1]!);
  expect(paneContentRoute(content)).toBe(
    "/plugins/tasks/tasks/work/all%3Flayout%3Dlist%26who%3Dme%26item%3DOMN-1",
  );
});

it("uses the focused pane at the limit and keeps the pane count", () => {
  const { button, read } = setup({ count: 8 });
  expect(button.getAttribute("data-open-beside-label")).toBe(
    "Replace this chat",
  );
  fireEvent.click(button);
  expect(read().panes).toHaveLength(8);
  expect(getActiveContent(read().panes[0]!)).toEqual(target);
  expect(read().layout.focusedPaneId).toBe("pane-1");
});

it("drops the same plugin subpath into an existing split zone", () => {
  const { button, read } = setup();
  fireEvent(
    button,
    new MouseEvent("pointerdown", {
      bubbles: true,
      button: 0,
      clientX: 70,
      clientY: 70,
    }),
  );

  const config = begin.mock.calls[0]?.[0];

  if (config === undefined) throw new Error("Expected split drag setup");
  expect(config.shouldEngage(68, 70)).toBe(false);
  expect(config.shouldEngage(50, 70)).toBe(true);
  expect(config.decide("pane-1", "left")?.label).toBe("Split left");
  act(() => config.onDrop({ paneId: "pane-1", zone: "left" }));
  expect(getActiveContent(read().panes[0]!)).toEqual(target);
});

it("replaces the focused pane on a plugin drop at the limit", () => {
  const { button, read } = setup({ count: 8 });
  fireEvent(
    button,
    new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );

  const config = begin.mock.calls[0]?.[0];

  if (config === undefined) throw new Error("Expected split drag setup");
  expect(config.decide("pane-8", "left")?.label).toBe("Replace this chat");
  act(() => config.onDrop({ paneId: "pane-8", zone: "center" }));
  expect(read().panes).toHaveLength(8);
  expect(getActiveContent(read().panes[0]!)).toEqual(target);
  expect(getActiveContent(read().panes[7]!)).toEqual(
    getActiveContent(makePane(8)),
  );
});

it.each([{ compact: true }, { registered: false }])(
  "hides open-beside for an unavailable destination (%o)",
  (scenario) => {
    const { button, read } = setup(scenario);
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(read().panes).toHaveLength(1);
    expect(begin).not.toHaveBeenCalled();
  },
);

it("adds Team and Work beside the first chat with successive edge drops", () => {
  const { button, read } = setup({ includeWork: true });

  const workBoard = screen.getByRole("button", {
    name: "Open Work board beside",
  });

  for (const row of [button, workBoard]) {
    fireEvent(row, new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    const config = begin.mock.lastCall?.[0];

    if (config === undefined) throw new Error("Expected split drag setup");
    const paneId = read().layout.focusedPaneId;
    expect(config.decide(paneId, "right")?.label).toBe("Split right");
    act(() => config.onDrop({ paneId, zone: "right" }));
  }

  expect(read().panes.map(getActiveContent)).toEqual([
    getActiveContent(makePane(1)),
    target,
    {
      kind: "plugin-panel",
      pluginId: "tasks",
      panelPath: "tasks",
      subPath: "board",
    },
  ]);
});
