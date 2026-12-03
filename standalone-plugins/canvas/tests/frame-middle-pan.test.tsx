import type { JsonValue } from "@omnyo/plugin-sdk";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HtmlFrame } from "../components/html-frame";
import { frameDocument } from "../lib/frame-document";
import { FrameSelectionBoard } from "../lib/frame-selection";

afterEach(cleanup);

it("forwards engagement only from a registered iframe", () => {
  const { container } = render(<HtmlFrame html="" title="Updated view" canvasNavigation />);
  const source = container.querySelector("iframe")?.contentWindow;

  if (!source) throw new Error("Missing frame");
  const acknowledge = vi.fn();
  container.addEventListener("canvas-frame-engaged", acknowledge);
  const data = { canvasFrameEngaged: true };

  window.dispatchEvent(new MessageEvent("message", { source: window, data }));
  window.dispatchEvent(
    new MessageEvent("message", { source, data: { canvasFrameEngaged: false } }),
  );
  expect(acknowledge).not.toHaveBeenCalled();
  window.dispatchEvent(new MessageEvent("message", { source, data }));
  expect(acknowledge).toHaveBeenCalledOnce();
});

it("forwards only validated pan messages from the owning frame", () => {
  const { container } = render(
    <HtmlFrame html="<button>Action</button>" title="Chart" canvasNavigation />,
  );

  const frame = container.querySelector("iframe");

  if (!frame?.contentWindow) throw new Error("Missing frame");
  Object.defineProperties(frame, { clientWidth: { value: 400 }, clientHeight: { value: 200 } });
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 200, 100));
  const receive = vi.fn();
  container.addEventListener("canvas-frame-pan", receive);
  const data = { canvasFramePan: { clientX: 20, clientY: 20 } };
  act(() => window.dispatchEvent(new MessageEvent("message", { source: window, data })));
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { canvasFramePan: { clientX: Infinity, clientY: 0 } },
      }),
    ),
  );
  expect(receive).not.toHaveBeenCalled();
  act(() =>
    window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data })),
  );
  const overlay = document.body.lastElementChild;

  if (!(overlay instanceof HTMLElement)) throw new Error("Missing drag overlay");
  overlay.dispatchEvent(new MouseEvent("pointermove", { buttons: 4, clientX: 175, clientY: 100 }));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0]?.[0].detail).toEqual({ deltaX: 65, deltaY: 40 });
  overlay.dispatchEvent(new MouseEvent("pointerup"));
  expect(overlay.isConnected).toBe(false);
});

it("replays linked selections only to registered frames on the same board", () => {
  const { container } = render(
    <>
      <FrameSelectionBoard.Provider value="selection-test">
        <HtmlFrame html="" title="Selection control" canvasNavigation />
        <HtmlFrame html="" title="Same board detail" canvasNavigation />
      </FrameSelectionBoard.Provider>
      <FrameSelectionBoard.Provider value="other-board">
        <HtmlFrame html="" title="Another board detail" canvasNavigation />
      </FrameSelectionBoard.Provider>
      <HtmlFrame html="" title="Measurement copy" canvasNavigation />
    </>,
  );

  const windows = Array.from(container.querySelectorAll("iframe"), (frame) => frame.contentWindow);
  const [control, sameBoard, otherBoard, measurement] = windows;

  if (!control || !sameBoard || !otherBoard || !measurement) throw new Error("Missing frames");
  const detailMessages = vi.spyOn(sameBoard, "postMessage");
  const otherMessages = vi.spyOn(otherBoard, "postMessage");
  const measurementMessages = vi.spyOn(measurement, "postMessage");

  function send(source: Window, selection: JsonValue) {
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", { source, data: { canvasFrameSelection: selection } }),
      ),
    );
  }

  const channel = "release-device";
  send(control, { type: "set", channel, value: "iphone-se" });
  send(sameBoard, { type: "subscribe", channel });
  send(otherBoard, { type: "subscribe", channel });
  send(measurement, { type: "subscribe", channel });
  expect(detailMessages).toHaveBeenCalledWith(
    { canvasSelection: { channel, value: "iphone-se" } },
    "*",
  );
  expect(otherMessages).toHaveBeenCalledWith({ canvasSelection: { channel, value: null } }, "*");
  expect(measurementMessages).not.toHaveBeenCalled();

  detailMessages.mockClear();
  otherMessages.mockClear();
  send(window, { type: "set", channel, value: "iphone-16" });
  send(measurement, { type: "set", channel, value: "iphone-16" });
  send(control, { type: "set", channel, value: { id: "iphone-16" } });
  expect(detailMessages).not.toHaveBeenCalled();

  send(control, { type: "set", channel, value: null });
  expect(detailMessages).toHaveBeenCalledWith({ canvasSelection: { channel, value: null } }, "*");
  expect(otherMessages).not.toHaveBeenCalled();
});

it("captures middle drags over interactive frame content without starting primary drags", () => {
  const source = frameDocument("<button>Action</button>", new Map(), "dark", true);
  const script = source.slice(source.lastIndexOf("<script>") + 8, source.lastIndexOf("</script>"));

  if (!script) throw new Error("Missing bridge");
  const target = document.createElement("div");
  const postMessage = vi.fn();

  const execute = new Function(
    "document",
    "parent",
    "ResizeObserver",
    "addEventListener",
    "getComputedStyle",
    script,
  );

  execute(
    {
      body: {
        scrollHeight: 40,
        getBoundingClientRect: () => ({ height: 40 }),
        innerText: "Action",
      },
      documentElement: {},
    },
    { postMessage },
    class {
      observe() {}
    },
    target.addEventListener.bind(target),
    () => ({ marginTop: "0", marginBottom: "0" }),
  );
  postMessage.mockClear();

  const send = (type: string, button: number, x: number, y: number) => {
    const event = new MouseEvent(type, { button, clientX: x, clientY: y, cancelable: true });
    Object.defineProperty(event, "pointerId", { value: 7 });
    target.dispatchEvent(event);

    return event;
  };

  send("pointerdown", 0, 100, 100);
  send("pointermove", 0, 120, 130);
  expect(postMessage).not.toHaveBeenCalled();
  expect(send("pointerdown", 1, 100, 100).defaultPrevented).toBe(true);
  send("pointermove", 1, 130, 80);
  expect(postMessage).toHaveBeenCalledWith({ canvasFramePan: { clientX: 100, clientY: 100 } }, "*");
  send("pointerup", 1, 130, 80);
  postMessage.mockClear();
  send("pointermove", 0, 150, 100);
  expect(postMessage).not.toHaveBeenCalled();
});

it("relays wheel over form controls unless the control can scroll", () => {
  const source = frameDocument("", new Map(), "dark", true);
  const script = source.slice(source.lastIndexOf("<script>") + 8, source.lastIndexOf("</script>"));

  if (!script) throw new Error("Missing bridge");
  const target = document.createElement("div");
  target.innerHTML =
    '<select><option>All</option></select><input value="a"><textarea id="short"></textarea><textarea id="long"></textarea>';
  const postMessage = vi.fn();

  const execute = new Function(
    "document",
    "parent",
    "ResizeObserver",
    "addEventListener",
    "getComputedStyle",
    script,
  );

  execute(
    {
      body: { scrollHeight: 40, getBoundingClientRect: () => ({ height: 40 }), innerText: "" },
      documentElement: {},
    },
    { postMessage },
    class {
      observe() {}
    },
    target.addEventListener.bind(target),
    () => ({ marginTop: "0", marginBottom: "0" }),
  );
  postMessage.mockClear();
  const long = target.querySelector("#long");

  if (!long) throw new Error("Missing textarea");
  Object.defineProperties(long, { scrollHeight: { value: 200 }, clientHeight: { value: 40 } });

  const wheel = (selector: string) => {
    const element = target.querySelector(selector);

    if (!element) throw new Error(`Missing ${selector}`);
    const event = new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true });
    element.dispatchEvent(event);

    return event.defaultPrevented;
  };

  expect(wheel("select")).toBe(true);
  expect(wheel("input")).toBe(true);
  expect(wheel("#short")).toBe(true);
  expect(postMessage).toHaveBeenCalledTimes(3);
  postMessage.mockClear();
  expect(wheel("#long")).toBe(false);
  expect(postMessage).not.toHaveBeenCalled();
});
