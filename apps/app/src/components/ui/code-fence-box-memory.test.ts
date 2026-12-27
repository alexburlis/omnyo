// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recallCodeFenceBox,
  rememberCodeFenceBox,
  resetCodeFenceBoxMemoryForTest,
} from "./code-fence-box-memory";

const BOX = { width: 600, height: 320, marginTop: 12, marginBottom: 12 };

const STORED_MESSAGES = 500;

const idleCallbacks: Array<() => void> = [];

function messageKey(messageId: string): string {
  return `omnyo.code-fence-boxes.1.${messageId}`;
}

function runIdleCallbacks(): void {
  for (const callback of idleCallbacks.splice(0)) callback();
}

beforeEach(() => {
  window.requestIdleCallback = (callback: IdleRequestCallback) => {
    idleCallbacks.push(() =>
      callback({ didTimeout: false, timeRemaining: () => 50 }),
    );

    return idleCallbacks.length;
  };

  window.cancelIdleCallback = () => {};

  resetCodeFenceBoxMemoryForTest();
  idleCallbacks.length = 0;
});

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("code fence box memory", () => {
  it("drops the boxes of the messages seen longest ago, counting a reopened message as just seen", () => {
    for (let index = 1; index <= STORED_MESSAGES; index += 1) {
      window.localStorage.setItem(
        messageKey(`m${index}`),
        JSON.stringify({ seen: index, fences: { "0": [BOX] } }),
      );
    }

    rememberCodeFenceBox("m1", 0, BOX);
    rememberCodeFenceBox("fresh", 0, BOX);
    runIdleCallbacks();

    expect(window.localStorage.getItem(messageKey("m2"))).toBeNull();

    for (const kept of ["m1", "m3", `m${STORED_MESSAGES}`, "fresh"]) {
      expect(window.localStorage.getItem(messageKey(kept))).not.toBeNull();
    }

    expect(recallCodeFenceBox("m1", 0, 600)).toEqual(BOX);
  });

  it("retains up to three distinct column widths per fence", () => {
    for (const width of [300, 420, 600, 800]) {
      rememberCodeFenceBox("msg_widths", 0, { ...BOX, width });
    }

    expect(recallCodeFenceBox("msg_widths", 0, 300)).toBeNull();

    for (const width of [420, 600, 800]) {
      expect(recallCodeFenceBox("msg_widths", 0, width)?.width).toBe(width);
    }
  });

  it("resets trimScheduled after a trim runs so later writes schedule another trim", () => {
    for (let index = 1; index <= STORED_MESSAGES; index += 1) {
      window.localStorage.setItem(
        messageKey(`b${index}`),
        JSON.stringify({ seen: index, fences: { "0": [BOX] } }),
      );
    }

    rememberCodeFenceBox("b-new-1", 0, BOX);
    expect(idleCallbacks).toHaveLength(1);
    runIdleCallbacks();
    expect(window.localStorage.getItem(messageKey("b1"))).toBeNull();

    rememberCodeFenceBox("b-new-2", 0, BOX);
    expect(idleCallbacks).toHaveLength(1);
    runIdleCallbacks();
    expect(window.localStorage.getItem(messageKey("b2"))).toBeNull();
  });
});
