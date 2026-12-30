// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  arriveFromHomeSend,
  homeSendTransitionName,
  runHomeSendTransition,
} from "./home-send-transition";

interface FakeTransition {
  update: () => Promise<void>;
  finish: () => void;
}

let transitions: FakeTransition[] = [];

let reducedMotion = false;

function element(): HTMLElement {
  const node = document.createElement("div");
  document.body.append(node);

  return node;
}

beforeEach(() => {
  transitions = [];
  reducedMotion = false;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: reducedMotion })),
  );
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (update: () => Promise<void>) => {
      let finish = () => {};

      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });

      transitions.push({ update, finish });

      return { finished };
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "startViewTransition");
  delete document.documentElement.dataset.homeSend;
  document.body.replaceChildren();
});

describe("runHomeSendTransition", () => {
  it("navigates immediately without starting a blocking view transition", () => {
    const source = element();
    const target = element();
    const navigate = vi.fn();
    const name = homeSendTransitionName("pane:left");

    runHomeSendTransition({
      paneId: "pane:left",
      source,
      threadId: "pending_1",
      navigate,
    });

    expect(name).toBe("omnyo-home-send-pane-left");
    expect(navigate).toHaveBeenCalledOnce();
    expect(transitions).toHaveLength(0);
    expect(source.style.viewTransitionName).toBe("");
    expect(document.documentElement.dataset.homeSend).toBeUndefined();

    arriveFromHomeSend("pending_1", target);
    expect(target.style.viewTransitionName).toBe("");
  });

  it("navigates immediately regardless of reduced motion or view transition support", () => {
    reducedMotion = true;
    const navigate = vi.fn();

    runHomeSendTransition({
      paneId: "pane",
      source: null,
      threadId: "pending_4",
      navigate,
    });

    expect(navigate).toHaveBeenCalledOnce();

    Reflect.deleteProperty(document, "startViewTransition");

    runHomeSendTransition({
      paneId: "pane",
      source: element(),
      threadId: "pending_5",
      navigate,
    });

    expect(navigate).toHaveBeenCalledTimes(2);
  });
});
