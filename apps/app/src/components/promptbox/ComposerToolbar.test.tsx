// @vitest-environment jsdom
import { useRef } from "react";
import { Provider } from "jotai";
import {
  arrangement,
  place,
  placements,
  selectOverflowedTools,
} from "./composer-layout";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ComposerToolbar,
  ComposerControl,
  ComposerLane,
} from "./ComposerToolbar";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { ThreadContextWindowIndicator } from "../thread/timeline/ThreadContextWindowIndicator";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem("omnyo.composer.unpinned");
  localStorage.removeItem("omnyo.contextPercentage");
  localStorage.removeItem("omnyo.composer.layout");
});

it("defaults secondary controls to More without changing a saved toolbar", () => {
  const tools = [
    "Terminal",
    "Fast mode",
    "Compaction",
    "Dev servers",
    "Model",
    "Permissions",
  ].map((name) => ({ name, id: name, fold: true, overflow: false }));

  const detailed = arrangement(tools, null, []);
  const compact = arrangement(tools, null, [], true);
  expect(compact.more.sort()).toEqual([
    "Compaction",
    "Dev servers",
    "Fast mode",
    "Terminal",
  ]);
  expect(compact.left).toEqual(["Model"]);
  expect(compact.right).toEqual(["Permissions"]);
  expect(arrangement(tools, detailed, [], true)).toEqual(detailed);
});

function renderToolbar(narrow = false) {
  const onClick = vi.fn();
  render(
    <Provider>
      <ComposerToolbar enabled narrow={narrow}>
        <ComposerControl name="Model">
          <button onClick={onClick} type="button">
            GPT
          </button>
        </ComposerControl>
        <ComposerControl name="Machine" fold>
          <button type="button">Computer</button>
        </ComposerControl>
        <ComposerControl name="Context" fold>
          <ThreadContextWindowIndicator
            usage={{
              usedTokens: 3200,
              modelContextWindow: 10000,
              estimated: false,
            }}
          />
        </ComposerControl>
        <ComposerRailExtras>{null}</ComposerRailExtras>
      </ComposerToolbar>
    </Provider>,
  );

  return onClick;
}

const button = (name: string) => screen.getByRole("button", { name });

it("keeps the model visible and moves machine and context into More", () => {
  renderToolbar(true);
  expect(button("GPT")).toBeTruthy();
  expect(screen.queryByText("Computer")).toBeNull();
  fireEvent.click(button("More composer controls"));
  expect(button("Computer")).toBeTruthy();
  expect(button("Context window 32% used")).toBeTruthy();
});

it("keeps a folded control mounted while its context menu is in use", () => {
  renderToolbar(true);
  fireEvent.click(button("More composer controls"));
  fireEvent.contextMenu(button("Computer"));
  const item = screen.getByRole("menuitem", { name: "Unpin Machine" });
  fireEvent.pointerDown(item, { button: 0 });
  act(() => item.focus());
  expect(button("Computer")).toBeTruthy();
  fireEvent.click(item);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(button("Pin Machine")).toBeTruthy();
});

it("runs the normal action on click and only customizes on context menu", () => {
  const click = renderToolbar();
  fireEvent.click(button("GPT"));
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByText("Unpin Model")).toBeNull();
  fireEvent.contextMenu(button("GPT"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin Model" }));
  expect(screen.queryByText("GPT")).toBeNull();
  fireEvent.click(button("More composer controls"));
  expect(button("GPT")).toBeTruthy();
  fireEvent.click(button("Pin Model"));
  expect(button("GPT")).toBeTruthy();
});

it("changes the context ring into the percentage without opening usage", () => {
  renderToolbar();
  fireEvent.contextMenu(button("Context window 32% used"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show percentage" }));
  expect(button("Context window 32% used").textContent).toBe("32%");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("distinguishes a long touch from a tap", () => {
  vi.useFakeTimers();
  const click = renderToolbar();
  const model = button("GPT");
  const touch = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
  Object.defineProperty(touch, "pointerType", { value: "touch" });
  fireEvent(model, touch);
  act(() => vi.advanceTimersByTime(550));
  expect(fireEvent.contextMenu(model)).toBe(false);
  fireEvent.pointerUp(model, { pointerType: "touch", button: 0 });
  fireEvent.click(model);
  expect(screen.getByRole("menuitem", { name: "Unpin Model" })).toBeTruthy();
  expect(click).not.toHaveBeenCalled();
});

function arranged() {
  return render(
    <Provider>
      <ComposerToolbar enabled arranged narrow={false}>
        <div data-promptbox-action-row="">
          <div data-composer-side="left">
            <ComposerLane side="left" />
          </div>
          <div data-composer-side="right">
            <ComposerLane side="right" />
          </div>
          <ComposerControl name="Add">
            <button type="button">Attach</button>
          </ComposerControl>
          <ComposerControl name="Model">
            <button type="button">Choose model</button>
          </ComposerControl>
          <ComposerControl name="Machine">
            <button type="button">Computer</button>
          </ComposerControl>
          <ComposerRailExtras>{null}</ComposerRailExtras>
          <ComposerControl name="Send">
            <button type="button">Send</button>
          </ComposerControl>
        </div>
      </ComposerToolbar>
    </Provider>,
  );
}

it("moves controls between sides, hides them from More and restores them", () => {
  const view = arranged();
  fireEvent.contextMenu(button("Computer"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move left" }));
  expect(
    button("Computer").closest('[data-composer-side="left"]'),
  ).toBeTruthy();
  fireEvent.contextMenu(button("Choose model"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Hide Model" }));
  expect(screen.queryByText("Choose model")).toBeNull();
  view.unmount();
  arranged();
  expect(
    button("Computer").closest('[data-composer-side="left"]'),
  ).toBeTruthy();
  fireEvent.click(button("More composer controls"));
  expect(screen.queryByText("Choose model")).toBeNull();
  fireEvent.click(button("Customize toolbar…"));
  fireEvent.change(screen.getByLabelText("Placement for Model"), {
    target: { value: "more" },
  });
  fireEvent.click(button("Done"));
  fireEvent.click(button("More composer controls"));
  expect(button("Choose model").closest('[role="dialog"]')).toBeTruthy();
});

it("restores fixed edges from old layouts and clamps other controls between them", () => {
  const saved = {
    left: ["Model"],
    right: ["More"],
    more: ["Send", "Machine"],
    hidden: ["Add", "Voice"],
  };

  const expected = {
    left: ["Add", "Model"],
    right: ["More", "Send"],
    more: ["Machine"],
    hidden: ["Voice"],
  };

  const layout = arrangement([], saved, []);
  expect(layout).toEqual(expected);
  expect(
    arrangement(
      [],
      {
        ...saved,
        left: ["Send", "Model"],
        right: ["More", "Add"],
        more: ["Machine"],
        hidden: ["Voice"],
      },
      [],
    ),
  ).toEqual(expected);
  expect(
    arrangement(
      ["Add", "Send"].map((id) => ({
        id,
        name: id,
        fold: false,
        overflow: false,
      })),
      null,
      ["Add", "Send"],
    ),
  ).toEqual({ left: ["Add"], right: ["Send"], more: [], hidden: [] });

  for (const id of ["Add", "Send"]) {
    for (const dest of placements) expect(place(layout, id, dest)).toBe(layout);
  }

  expect(place(layout, "Machine", "left", "Add").left).toEqual([
    "Add",
    "Machine",
    "Model",
  ]);
  expect(place(layout, "Machine", "right").right).toEqual([
    "More",
    "Machine",
    "Send",
  ]);
});

it.each(["Attach", "Send"])(
  "keeps %s out of placement menus and ignores drag and keyboard moves",
  (name) => {
    arranged();
    const control = button(name);
    const wrapper = control.closest("[data-tool-id]")!;
    fireEvent.pointerDown(control, { button: 0, clientX: 5 });
    fireEvent.pointerMove(document, { clientX: 100 });
    expect(wrapper.hasAttribute("data-dragging")).toBe(false);
    fireEvent.pointerUp(document);
    fireEvent.keyDown(control, {
      key: name === "Attach" ? "ArrowRight" : "ArrowLeft",
      altKey: true,
      shiftKey: true,
    });
    expect(document.querySelector('[data-composer-side="left"] button')).toBe(
      button("Attach"),
    );
    expect(
      Array.from(
        document.querySelectorAll('[data-composer-side="right"] button'),
      ).at(-1),
    ).toBe(button("Send"));
    fireEvent.contextMenu(control);
    expect(
      screen.queryByRole("menuitem", { name: /^(Move|Hide|Unpin)/ }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Customize toolbar…" }),
    );
    expect(screen.queryByLabelText("Placement for Add")).toBeNull();
    expect(screen.queryByLabelText("Placement for Send")).toBeNull();
    expect(screen.getByLabelText("Placement for Machine")).toBeTruthy();
  },
);

it("drags before the target in DOM order and cancels on Escape", () => {
  arranged();
  const row = button("Attach").closest("[data-promptbox-action-row]")!;
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 500, 40),
  );

  for (const [name, x] of [
    ["Attach", 0],
    ["Choose model", 50],
    ["Computer", 350],
  ] as const) {
    const node = button(name).closest<HTMLElement>("[data-tool-id]")!;
    vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
      new DOMRect(x, 0, 40, 40),
    );
    Object.defineProperty(node, "offsetWidth", { value: 40 });
  }

  const control = button("Computer");
  const source = control.closest<HTMLElement>("[data-tool-id]")!;
  const target = button("Choose model").closest<HTMLElement>("[data-tool-id]")!;

  // INVARIANT: Synthetic events do not register an active hardware pointer in jsdom.
  source.setPointerCapture = vi.fn();
  const mouse = { pointerId: 7, pointerType: "mouse", clientY: 20 };

  const drag = () => {
    fireEvent.pointerDown(control, {
      ...mouse,
      button: 0,
      buttons: 1,
      clientX: 360,
    });
    fireEvent.pointerMove(control, { ...mouse, buttons: 1, clientX: 55 });
  };

  drag();
  expect(source.setPointerCapture).toHaveBeenCalledExactlyOnceWith(
    mouse.pointerId,
  );
  expect(target.dataset.drop).toBe("left");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(target.dataset.drop).toBeUndefined();
  expect(source.dataset.dragging).toBeUndefined();
  fireEvent.pointerUp(control, { ...mouse, clientX: 55 });
  expect(
    button("Computer").closest('[data-composer-side="right"]'),
  ).toBeTruthy();
  drag();
  fireEvent.pointerUp(control, { ...mouse, clientX: 55 });
  expect(row.querySelector('[data-composer-side="left"]')?.textContent).toBe(
    "AttachComputerChoose model",
  );
});

it("opens the sidebar customization panel from a control and recovers after reset", () => {
  arranged();
  fireEvent.contextMenu(button("Computer"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Customize toolbar…" }));
  const select = screen.getByLabelText("Placement for Machine");
  fireEvent.change(select, { target: { value: "hidden" } });
  expect(screen.queryByText("Computer")).toBeNull();
  fireEvent.click(button("Reset toolbar"));
  fireEvent.click(button("Done"));
  expect(
    button("Computer").closest('[data-composer-side="right"]'),
  ).toBeTruthy();
});

it("reorders in the same lane from the keyboard without losing focus", () => {
  arranged();
  fireEvent.contextMenu(button("Computer"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Move left" }));
  const model = button("Choose model");
  model.focus();
  fireEvent.keyDown(model, {
    key: "ArrowRight",
    altKey: true,
    shiftKey: true,
  });
  expect(model.closest('[data-composer-side="left"]')?.textContent).toBe(
    "AttachComputerChoose model",
  );
  expect(document.activeElement).toBe(model);
});

describe("selectOverflowedTools", () => {
  const makeTool = (
    id: string,
    width: number,
    options: {
      fold?: boolean;
      required?: boolean;
      side?: "left" | "right";
    } = {},
  ) => ({
    id,
    width,
    fold: options.fold ?? false,
    required: options.required,
    side: options.side ?? "right",
  });

  it("keeps all tools inline when everything fits and folds in priority order as width shrinks", () => {
    const tools = [
      makeTool("Add", 28, { side: "left" }),
      makeTool("Model", 80, { side: "left" }),
      makeTool("Chat details", 40, { fold: true }),
      makeTool("Session options", 40, { fold: true }),
      makeTool("Compaction", 40, { fold: true }),
      makeTool("Context", 40, { fold: true }),
      makeTool("Machine", 40, { fold: true }),
      makeTool("Plugin status", 40, { fold: true }),
      makeTool("Dev servers", 40),
      makeTool("Plugin inline", 40),
      makeTool("Terminal", 40),
      makeTool("Fast mode", 28, { side: "left" }),
      makeTool("Permissions", 28),
      makeTool("Voice", 28),
      makeTool("More", 28),
      makeTool("Send", 32),
    ];

    expect(
      selectOverflowedTools({
        availableWidth: 1000,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(),
      }).size,
    ).toBe(0);

    const expectedFoldOrder = [
      "Chat details",
      "Session options",
      "Compaction",
      "Context",
      "Machine",
      "Plugin status",
      "Dev servers",
      "Plugin inline",
      "Terminal",
      "Fast mode",
      "Permissions",
      "Voice",
    ];

    const total = (kept: typeof tools) => {
      const left = kept.filter((t) => t.side === "left" && t.width > 0).length;

      const right = kept.filter(
        (t) => t.side === "right" && t.width > 0,
      ).length;

      return (
        kept.reduce((sum, t) => sum + t.width, 0) +
        Math.max(0, left - 1) * 4 +
        Math.max(0, right - 1) * 4 +
        (left > 0 && right > 0 ? 4 : 0)
      );
    };

    for (
      let foldCount = 1;
      foldCount <= expectedFoldOrder.length;
      foldCount++
    ) {
      const shouldFold = new Set(expectedFoldOrder.slice(0, foldCount));
      const keptTools = tools.filter((t) => !shouldFold.has(t.id));
      const budget = total(keptTools);

      const overflowed = selectOverflowedTools({
        availableWidth: budget,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(),
      });

      expect([...overflowed].sort()).toEqual([...shouldFold].sort());
    }
  });

  it("never auto-folds the four essential controls or required controls", () => {
    const tools = [
      makeTool("Add", 28, { side: "left" }),
      makeTool("Model", 80, { side: "left" }),
      makeTool("Custom required", 60, { required: true }),
      makeTool("Voice", 28),
      makeTool("More", 28),
      makeTool("Send", 32),
    ];

    expect([
      ...selectOverflowedTools({
        availableWidth: 10,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(),
      }),
    ]).toEqual(["Voice"]);

    expect([
      ...selectOverflowedTools({
        availableWidth: 500,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(),
        forceFoldAll: true,
      }),
    ]).toEqual(["Voice"]);
  });

  it("enforces strict monotonicity when a wide higher-priority control overflows", () => {
    const tools = [
      makeTool("Add", 28, { side: "left" }),
      makeTool("Model", 80, { side: "left" }),
      makeTool("Machine", 100, { fold: true }),
      makeTool("Context", 20, { fold: true }),
      makeTool("More", 28),
      makeTool("Send", 32),
    ];

    const overflowed = selectOverflowedTools({
      availableWidth: 220,
      fixedExtraWidth: 0,
      gap: 4,
      tools,
      previousOverflowed: new Set(),
    });

    expect([...overflowed].sort()).toEqual(["Context", "Machine"]);
  });

  it("applies hysteresis before unfolding previously folded controls", () => {
    const tools = [
      makeTool("Add", 28, { side: "left" }),
      makeTool("Model", 80, { side: "left" }),
      makeTool("Voice", 28),
      makeTool("More", 28),
      makeTool("Send", 32),
    ];

    expect([
      ...selectOverflowedTools({
        availableWidth: 215,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(["Voice"]),
        unfoldHysteresisPx: 8,
      }),
    ]).toEqual(["Voice"]);

    expect(
      selectOverflowedTools({
        availableWidth: 220,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(["Voice"]),
        unfoldHysteresisPx: 8,
      }).size,
    ).toBe(0);
  });

  it("keeps zero-width inline controls from blocking the prefix", () => {
    const tools = [
      makeTool("Add", 28, { side: "left" }),
      makeTool("Model", 80, { side: "left" }),
      makeTool("Dev servers", 0),
      makeTool("Machine", 40, { fold: true }),
      makeTool("More", 28),
      makeTool("Send", 32),
    ];

    expect(
      selectOverflowedTools({
        availableWidth: 230,
        fixedExtraWidth: 0,
        gap: 4,
        tools,
        previousOverflowed: new Set(),
      }).size,
    ).toBe(0);
  });
});

function installMockResizeObserver() {
  const callbacks = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(readonly callback: ResizeObserverCallback) {}
      readonly trigger = () => this.callback([], this);
      observe() {
        callbacks.add(this.trigger);
      }
      unobserve() {}
      disconnect() {
        callbacks.delete(this.trigger);
      }
    },
  );

  return {
    trigger() {
      act(() => {
        for (const callback of [...callbacks]) callback();
      });
    },
    restore() {
      vi.unstubAllGlobals();
    },
  };
}

function OverflowToolbarHarness({ required = false }: { required?: boolean }) {
  const rowRef = useRef<HTMLDivElement>(null);

  return (
    <Provider>
      <ComposerToolbar enabled arranged narrow={false} rowRef={rowRef}>
        <div ref={rowRef} data-promptbox-action-row="">
          <div data-composer-side="left">
            <ComposerLane side="left" />
          </div>
          <div data-composer-side="right">
            <ComposerLane side="right" />
          </div>
          <ComposerControl name="Add">
            <button type="button">Add</button>
          </ComposerControl>
          <ComposerControl name="Model" shrinkable>
            <button type="button">Model</button>
          </ComposerControl>
          <ComposerControl name="Machine" fold>
            <button type="button">Machine</button>
          </ComposerControl>
          <ComposerControl name="Dev servers">
            <button type="button">Dev servers</button>
          </ComposerControl>
          <ComposerControl name="Voice">
            <button type="button">Voice</button>
          </ComposerControl>
          <ComposerRailExtras>{null}</ComposerRailExtras>
          <ComposerControl name="Send" required={required}>
            <button type="button">{required ? "Stop" : "Send"}</button>
          </ComposerControl>
        </div>
      </ComposerToolbar>
    </Provider>
  );
}

it("reserves inline width for Send and Stop even when Send was hidden", () => {
  localStorage.setItem(
    "omnyo.composer.layout",
    JSON.stringify({
      left: ["Add", "Model"],
      right: ["Voice", "More"],
      hidden: ["Send"],
      more: ["Dev servers", "Machine"],
    }),
  );
  const resize = installMockResizeObserver();

  const widths: Record<string, number> = {
    Add: 28,
    Model: 80,
    Voice: 28,
    More: 28,
    Send: 32,
  };

  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-promptbox-action-row")
        ? 190
        : (widths[this.dataset.toolId ?? ""] ?? 0);
    });

  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, this.clientWidth, 28);
    });

  try {
    const view = render(<OverflowToolbarHarness />);
    resize.trigger();
    expect(button("Send")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Voice" })).toBeNull();
    view.rerender(<OverflowToolbarHarness required />);
    resize.trigger();
    expect(button("Stop")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Voice" })).toBeNull();
    fireEvent.click(button("More composer controls"));
    expect(button("Voice").closest('[role="dialog"]')).toBeTruthy();
  } finally {
    resize.restore();
    width.mockRestore();
    rect.mockRestore();
  }
});

it("folds tools progressively into More, skips overflowed items on keyboard reorder, keeps More open for portaled overlays, and restores with hysteresis", () => {
  let rowWidth = 400;

  const widths: Record<string, number> = {
    Add: 28,
    Model: 80,
    Machine: 60,
    "Dev servers": 60,
    Voice: 28,
    More: 28,
    Send: 32,
  };

  const widthOf = (el: Element): number => {
    if (el.hasAttribute("data-promptbox-action-row")) return rowWidth;

    const id = el.getAttribute("data-tool-id");

    return id ? (widths[id] ?? 0) : 0;
  };

  const clientWidth = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return widthOf(this);
    });

  const offsetWidth = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return widthOf(this);
    });

  const scrollWidth = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return widthOf(this);
    });

  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, widthOf(this), 28);
    });

  const resize = installMockResizeObserver();

  try {
    render(<OverflowToolbarHarness />);

    const modelWrapper = button("Model").closest<HTMLElement>(
      "[data-composer-shrinkable]",
    );

    expect(modelWrapper).toBeTruthy();
    expect(modelWrapper?.classList.contains("shrink")).toBe(true);
    expect(modelWrapper?.classList.contains("max-w-full")).toBe(true);

    expect(button("Machine")).toBeTruthy();
    expect(button("Dev servers")).toBeTruthy();
    expect(button("Voice")).toBeTruthy();

    button("Machine").focus();
    rowWidth = 230;
    resize.trigger();
    expect(document.activeElement).toBe(button("More composer controls"));
    expect(screen.queryByRole("button", { name: "Machine" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dev servers" })).toBeNull();
    expect(button("Add")).toBeTruthy();
    expect(button("Model")).toBeTruthy();
    expect(button("Voice")).toBeTruthy();
    expect(button("More composer controls")).toBeTruthy();
    expect(button("Send")).toBeTruthy();

    const voice = button("Voice");
    voice.focus();
    fireEvent.keyDown(voice, {
      key: "ArrowLeft",
      altKey: true,
      shiftKey: true,
    });
    expect(voice.closest('[data-composer-side="right"]')).toBeTruthy();

    fireEvent.click(button("More composer controls"));
    expect(button("Machine").closest('[role="dialog"]')).toBeTruthy();
    expect(button("Dev servers").closest('[role="dialog"]')).toBeTruthy();

    const portalOverlay = document.createElement("div");
    portalOverlay.setAttribute("data-omnyo-portaled-overlay", "");
    const option = document.createElement("button");
    option.textContent = "Nested choice";
    portalOverlay.appendChild(option);
    document.body.appendChild(portalOverlay);

    try {
      fireEvent.pointerDown(option, { button: 0 });
      fireEvent.click(option);
      expect(screen.getByRole("dialog")).toBeTruthy();
    } finally {
      portalOverlay.remove();
    }

    fireEvent.keyDown(document, { key: "Escape" });

    rowWidth = 280;
    resize.trigger();
    expect(screen.queryByRole("button", { name: "Dev servers" })).toBeNull();

    rowWidth = 290;
    resize.trigger();
    expect(button("Dev servers")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Machine" })).toBeNull();
  } finally {
    resize.restore();
    clientWidth.mockRestore();
    offsetWidth.mockRestore();
    scrollWidth.mockRestore();
    rect.mockRestore();
  }
});
