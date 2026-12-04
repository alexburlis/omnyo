// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import {
  FRAME_MOUNT_MARGIN,
  flushFrameHeights,
  rememberFrameHeight,
} from "./frame-runtime";

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];

  readonly targets = new Set<Element>();

  constructor(
    readonly callback: IntersectionObserverCallback,
    readonly options: IntersectionObserverInit = {},
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }

  disconnect() {
    this.targets.clear();
  }

  takeRecords() {
    return [];
  }
}

function setNearViewport(elements: Element[], near: boolean) {
  for (const observer of FakeIntersectionObserver.instances) {
    const entries = elements
      .filter((element) => observer.targets.has(element))
      .map(
        (target) =>
          ({ target, isIntersecting: near }) as IntersectionObserverEntry,
      );

    if (entries.length > 0) {
      act(() => {
        observer.callback(entries, observer as unknown as IntersectionObserver);
      });
    }
  }
}

let app: Awaited<ReturnType<typeof loadPluginApp>>;

beforeEach(async () => {
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  app = await loadPluginApp(() => import("./app"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const Original = () => <pre>fence source</pre>;

function renderFence(messageId: string) {
  return renderSlot(app.codeFenceRenderers[0]!, {
    code: `<p>${messageId}</p>`,
    language: "inline-vis",
    status: "closed",
    index: 0,
    message: {
      id: messageId,
      threadId: "thr_runtime",
      turnId: null,
      projectId: null,
    },
    Original,
  });
}

function box(container: HTMLElement): HTMLElement {
  const element = container.querySelector("[data-inline-vis-frame]");

  if (!(element instanceof HTMLElement)) throw new Error("no frame box");

  return element;
}

function reportHeight(container: HTMLElement, height: number) {
  const frame = container.querySelector("iframe");

  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame?.contentWindow ?? null,
        data: {
          jsonrpc: "2.0",
          method: "ui/notifications/size-changed",
          params: { height },
        },
      }),
    );
  });
}

it("mounts a frame only when it comes within a screen of the viewport", () => {
  const slot = renderFence("msg_lazy");
  const element = box(slot.container);

  expect(slot.container.querySelector("iframe")).toBeNull();
  expect(slot.queryByRole("status")).toBeNull();
  expect(element.style.height).toBe("224px");
  expect(FakeIntersectionObserver.instances[0]?.options.rootMargin).toBe(
    FRAME_MOUNT_MARGIN,
  );

  setNearViewport([element], false);
  expect(slot.container.querySelector("iframe")).toBeNull();

  setNearViewport([element], true);
  expect(slot.container.querySelector("iframe")).not.toBeNull();
});

it("unloads the frames seen least recently beyond the idle budget and keeps their height", () => {
  const slots = Array.from({ length: 8 }, (_, index) =>
    renderFence(`msg_budget_${index}`),
  );

  const boxes = slots.map((slot) => box(slot.container));
  setNearViewport(boxes, true);

  slots.forEach((slot, index) => reportHeight(slot.container, 200 + index));
  expect(document.querySelectorAll("iframe")).toHaveLength(8);

  for (const element of boxes) setNearViewport([element], false);

  expect(document.querySelectorAll("iframe")).toHaveLength(6);
  expect(slots[0]!.container.querySelector("iframe")).toBeNull();
  expect(slots[1]!.container.querySelector("iframe")).toBeNull();
  expect(slots[2]!.container.querySelector("iframe")).not.toBeNull();
  expect(boxes[0]!.style.height).toBe("200px");
  expect(boxes[0]!.dataset.inlineVisState).toBe("shown");

  setNearViewport([boxes[0]!], true);
  expect(slots[0]!.container.querySelector("iframe")).not.toBeNull();
  expect(boxes[0]!.style.height).toBe("200px");
  expect(document.querySelectorAll("iframe")).toHaveLength(7);

  setNearViewport([boxes[0]!], false);
  expect(document.querySelectorAll("iframe")).toHaveLength(6);
  expect(slots[2]!.container.querySelector("iframe")).toBeNull();
  expect(slots[0]!.container.querySelector("iframe")).not.toBeNull();
});

it("routes every frame's messages through one window listener", () => {
  const added = vi.spyOn(window, "addEventListener");
  const slots = ["msg_route_a", "msg_route_b", "msg_route_c"].map(renderFence);
  setNearViewport(
    slots.map((slot) => box(slot.container)),
    true,
  );

  expect(added.mock.calls.filter(([type]) => type === "message")).toHaveLength(
    1,
  );

  reportHeight(slots[1]!.container, 321);
  expect(box(slots[1]!.container).style.height).toBe("321px");
  expect(box(slots[0]!.container).style.height).toBe("224px");
});

it("keeps heights another window saved when it saves its own", () => {
  rememberFrameHeight("fence:msg_window_a:0", 300);
  flushFrameHeights();

  const key = "omnyo.inline-vis.frame-heights.v1";

  const stored = JSON.parse(window.localStorage.getItem(key) ?? "[]") as [
    string,
    number,
  ][];

  window.localStorage.setItem(
    key,
    JSON.stringify([...stored, ["fence:msg_window_b:0", 410]]),
  );

  rememberFrameHeight("fence:msg_window_a:1", 520);
  flushFrameHeights();

  const merged = new Map(
    JSON.parse(window.localStorage.getItem(key) ?? "[]") as [string, number][],
  );

  expect(merged.get("fence:msg_window_a:0")).toBe(300);
  expect(merged.get("fence:msg_window_b:0")).toBe(410);
  expect(merged.get("fence:msg_window_a:1")).toBe(520);
});
