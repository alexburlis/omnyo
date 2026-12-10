// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  observeChatReadPaint,
  CHAT_READ_PAINTED_EVENT,
} from "./chat-read-painted";

const post = vi.hoisted(() => vi.fn());

vi.mock("./native-shell/native-shell", () => ({
  getNativeShell: () => ({ post }),
}));

let stop: (() => void) | undefined;

let root: HTMLElement;

let painted = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  history.replaceState(null, "", "/projects/p/threads/thr_t");
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(() => callback(Date.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 500, 300),
  );
  root = document.createElement("div");
  root.innerHTML = "<div data-message-column>Actual message text</div>";
  document.body.append(root);
  painted = vi.fn();
  post.mockClear();
  window.addEventListener(CHAT_READ_PAINTED_EVENT, painted);
});

afterEach(() => {
  stop?.();
  document.body.replaceChildren();
  window.removeEventListener(CHAT_READ_PAINTED_EVENT, painted);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("waits for visible thumbnail decode and actual frames before reporting the correct thread", async () => {
  const img = document.createElement("img");
  img.src = "blob:thumbnail";
  root.append(img);
  Object.defineProperties(img, {
    complete: { configurable: true, value: true },
    naturalWidth: { value: 40 },
  });
  let decode: () => void = () => {};

  img.decode = () =>
    new Promise<void>((done) => {
      decode = done;
    });
  stop = observeChatReadPaint(root, "thr_t");
  await vi.advanceTimersByTimeAsync(100);
  expect(painted).not.toHaveBeenCalled();
  decode();
  await vi.advanceTimersByTimeAsync(16);
  expect(painted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(32);
  expect(post).toHaveBeenCalledExactlyOnceWith({
    type: "chat-read-painted",
    path: "/projects/p/threads/thr_t",
  });
  expect(root.dataset.chatReadPainted).toBe("/projects/p/threads/thr_t");
});

it("never reports hidden or wrong-thread content", async () => {
  root.hidden = true;
  stop = observeChatReadPaint(root, "thr_t");
  await vi.advanceTimersByTimeAsync(100);
  expect(painted).not.toHaveBeenCalled();
  root.hidden = false;
  history.replaceState(null, "", "/projects/p/threads/thr_other");
  root.append(document.createTextNode("Changed"));
  await vi.advanceTimersByTimeAsync(100);
  expect(painted).not.toHaveBeenCalled();
});
