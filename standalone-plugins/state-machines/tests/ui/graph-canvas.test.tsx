import { installTestPluginRuntime } from "@omnyo/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import type { InstanceView } from "../../src/ui/data/contract.js";
import type { CanvasProps, LiveOverlay } from "../../src/ui/graph/Canvas.js";
import { createGithubWatcherDraft, createSentryAutoSolveDraft } from "../../templates/index.js";

let Canvas: (props: CanvasProps) => React.ReactNode;

beforeAll(async () => {
  installTestPluginRuntime();
  ({ Canvas } = await import("../../src/ui/graph/Canvas.js"));
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const definition = createGithubWatcherDraft({ machineId: "mch_canvas" });

function mount(props: Partial<CanvasProps> = {}) {
  const all: CanvasProps = {
    definition,
    mode: "inspect",
    label: "Watcher graph",
    selection: null,
    onSelect: () => undefined,
    ...props,
  };

  const view = render(<Canvas {...all} />);

  return {
    ...view,
    rerender: (next: Partial<CanvasProps>) => view.rerender(<Canvas {...all} {...next} />),
  };
}

const exceptionEdges = (root: HTMLElement) => root.querySelectorAll(".stm-edge--secondary");

const node = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;

const labelsFor = (root: HTMLElement, ids: readonly string[]) =>
  [...root.querySelectorAll<HTMLElement>(".stm-edge-label")].filter((label) =>
    ids.includes(label.dataset.edgeId ?? ""),
  );

describe("canvas progressive disclosure", () => {
  test("error paths start hidden and the toolbar toggle reveals and remembers them", () => {
    const { container, unmount } = mount();

    expect(exceptionEdges(container)).toHaveLength(0);

    // One stable name with the count; aria-pressed alone says whether they show.
    const toggle = screen.getByRole("button", { name: /^Error paths \(\d+\)$/ });
    const name = toggle.getAttribute("aria-label")!;
    const total = Number(/\((\d+)\)/.exec(name)![1]);

    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-label")).toBe(name);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(exceptionEdges(container)).toHaveLength(total);
    expect(window.localStorage.getItem("stm.canvas.showAllPaths")).toBe("true");

    unmount();
    mount();

    expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
  });

  test("error-only states are quiet and states with hidden exits say so", () => {
    const { container } = mount();

    expect(node(container, "handle-error").classList).toContain("stm-node--off-path");
    expect(node(container, "needs-person").classList).toContain("stm-node--off-path");
    expect(node(container, "check-events").classList).not.toContain("stm-node--off-path");
    expect(
      node(container, "check-events").querySelector(".stm-node-exits")?.getAttribute("title"),
    ).toBe("2 error paths — hover to show");
  });

  test("a state's name counts its hidden error paths only while they are hidden", () => {
    const { container } = mount();
    const check = node(container, "check-events");

    expect(check.getAttribute("aria-label")).toMatch(
      / transitions out, 2 of them hidden error paths\.$/,
    );
    expect(node(container, "watch").getAttribute("aria-label")).toMatch(/ transitions? out\.$/);

    fireEvent.pointerEnter(check);

    expect(check.querySelector(".stm-node-exits")).toBeNull();
    expect(check.getAttribute("aria-label")).toMatch(/ transitions out\.$/);
  });

  test("a live run's current state shows its error exits without hovering, not paths into it", () => {
    const instance: Pick<
      InstanceView,
      | "stateId"
      | "entryId"
      | "lifecycle"
      | "phase"
      | "steps"
      | "lastTransition"
      | "unknownOutcomes"
      | "pendingResultCount"
    > = {
      stateId: "check-events",
      entryId: "entry_1",
      lifecycle: "running",
      phase: "waiting",
      steps: [],
      lastTransition: null,
      unknownOutcomes: [],
      pendingResultCount: 0,
    };

    // SAFETY: the canvas and its status helper read only the fields picked above.
    const live: LiveOverlay = { instance: instance as InstanceView, now: 0, frozen: true };

    const { container } = mount({ live });

    const shown = [...exceptionEdges(container)].map((edge) => edge.getAttribute("data-route-id"));

    expect(shown.sort()).toEqual(["tr_check_err", "tr_check_timeout"]);
    expect(labelsFor(container, ["tr_check_err", "tr_check_timeout"]).length).toBeGreaterThan(0);
    expect(node(container, "check-events").querySelector(".stm-node-exits")).toBeNull();
  });

  test("hovering a state reveals its own error paths, then hides them after a short grace", async () => {
    const { container } = mount();
    const check = node(container, "check-events");

    fireEvent.pointerEnter(check);

    const shown = [...exceptionEdges(container)].map((edge) => edge.getAttribute("data-route-id"));

    expect(shown.sort()).toEqual(["tr_check_err", "tr_check_timeout", "tr_person_retry_check"]);
    expect(node(container, "handle-error").classList).not.toContain("stm-node--off-path");

    fireEvent.pointerLeave(check);
    await waitFor(() => expect(exceptionEdges(container)).toHaveLength(0));
  });
});

describe("canvas label bundles", () => {
  const wake = ["tr_wake_timer", "tr_wake_manual"];

  test("a bundle shows one pill with a count until hovered", () => {
    const { container } = mount();
    const collapsed = labelsFor(container, wake);

    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.querySelector(".stm-edge-label-more")?.textContent).toBe("+1");
    expect(collapsed[0]!.getAttribute("aria-label")).toMatch(/1 more transition on this line\.$/);

    fireEvent.pointerEnter(collapsed[0]!);

    const expanded = labelsFor(container, wake);

    expect(expanded).toHaveLength(2);
    expect(expanded.map((label) => label.querySelector(".stm-edge-label-more"))).toEqual([
      null,
      null,
    ]);
  });

  test("an expanded bundle stays open while the pointer crosses the gaps between its pills", async () => {
    const { container } = mount();
    const [collapsed] = labelsFor(container, wake);

    fireEvent.pointerEnter(collapsed!);

    const backdrop = container.querySelector<HTMLElement>(".stm-bundle-hover");

    expect(backdrop).not.toBeNull();

    // The "+1" that was hovered is not on either expanded pill: the pointer leaves the
    // pill it opened and lands on the backdrop, which keeps the bundle open.
    fireEvent.pointerLeave(collapsed!);
    fireEvent.pointerEnter(backdrop!);
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(labelsFor(container, wake)).toHaveLength(2);

    fireEvent.pointerLeave(backdrop!);
    await waitFor(() => expect(labelsFor(container, wake)).toHaveLength(1));
    expect(container.querySelector(".stm-bundle-hover")).toBeNull();
  });

  test("selecting a bundled transition expands its bundle", () => {
    const { container, rerender } = mount();

    rerender({ selection: { kind: "transition", id: "tr_wake_manual" } });

    expect(labelsFor(container, wake)).toHaveLength(2);
  });

  test("labels for guarded transitions show an if marker instead of the guard text", () => {
    const sentry = createSentryAutoSolveDraft({ machineId: "mch_canvas" });
    const { container } = mount({ definition: sentry });
    const guarded = sentry.transitions.flatMap((edge) => (edge.guard === null ? [] : [edge.id]));
    const labels = labelsFor(container, guarded);

    expect(labels.length).toBeGreaterThan(0);

    for (const label of labels) {
      expect(label.querySelector(".stm-edge-label-if")?.textContent).toBe("if");
      expect(label.querySelector(".stm-edge-label-text")?.textContent).not.toContain(" · ");
    }
  });
});

describe("canvas toolbar", () => {
  test("the follow toggle appears only when the screen can change it", () => {
    mount();

    expect(screen.queryByRole("button", { name: "Keep current state in view" })).toBeNull();

    cleanup();

    const onFollowCurrentChange = vi.fn();

    mount({ followCurrent: true, onFollowCurrentChange });

    const follow = screen.getByRole("button", { name: "Keep current state in view" });

    expect(follow.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(follow);
    expect(onFollowCurrentChange).toHaveBeenCalledWith(false);
  });

  test("tools sit in the specified order", () => {
    mount({
      mode: "edit",
      edit: {
        onMove: vi.fn(),
        onConnect: vi.fn(),
        onDelete: vi.fn(),
        onAddState: vi.fn(),
        onDuplicate: vi.fn(),
        onRename: vi.fn(),
        onUndo: vi.fn(),
        onRedo: vi.fn(),
      },
      onFollowCurrentChange: vi.fn(),
    });

    const names = [
      ...screen.getByRole("toolbar", { name: "Canvas" }).querySelectorAll("button"),
    ].map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim());

    expect(names).toEqual([
      "Add state",
      "Undo",
      "Redo",
      "Fit graph",
      "Zoom out",
      "Zoom in",
      expect.stringMatching(/^Error paths \(\d+\)$/),
      "Keep current state in view",
      "Keyboard shortcuts",
    ]);
  });

  test("coalesces ResizeObserver updates via rAF and debounces size commits", () => {
    vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    let notifyResize: (() => void) | undefined;

    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = nextFrameId++;
      frames.set(id, callback);

      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          notifyResize = () => callback([], this);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 800, 480));

    try {
      const { container } = mount();
      const world = container.querySelector<HTMLElement>(".stm-canvas-world")!;
      const initialTransform = world.style.transform;

      const notifySize = (width: number, height: number) => {
        rectSpy.mockReturnValue(new DOMRect(0, 0, width, height));
        act(() => {
          notifyResize?.();
        });
      };

      notifySize(900, 480);
      notifySize(1000, 480);
      expect(frames.size).toBe(1);

      const pending = [...frames.values()];
      frames.clear();
      act(() => {
        for (const cb of pending) cb(0);
      });
      // Still debounced: viewport transform has not jumped yet.
      expect(world.style.transform).toBe(initialTransform);

      act(() => {
        vi.advanceTimersByTime(99);
      });
      expect(world.style.transform).toBe(initialTransform);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(world.style.transform).not.toBe(initialTransform);
    } finally {
      rectSpy.mockRestore();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
