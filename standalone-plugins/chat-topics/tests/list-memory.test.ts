import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { openIntentFromClick, readPulseFilter, writePulseFilter } from "../lib/list-memory.ts";

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalThis, "window");
  } else {
    globalThis.window = originalWindow;
  }
});

function installWindowStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  const fakeWindow = { sessionStorage: storage };

  Reflect.set(globalThis, "window", fakeWindow);

  return storage;
}

function mouseClickEvent(
  overrides: {
    button?: number;
    shiftKey?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
  } = {},
) {
  return {
    button: overrides.button ?? 0,
    shiftKey: overrides.shiftKey ?? false,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
  };
}

describe("openIntentFromClick", () => {
  it("maps click modifiers to app open intents", () => {
    assert.equal(openIntentFromClick(mouseClickEvent()), "here");
    assert.equal(openIntentFromClick(mouseClickEvent({ altKey: true })), "tab");
    assert.equal(openIntentFromClick(mouseClickEvent({ metaKey: true })), "beside");
    assert.equal(openIntentFromClick(mouseClickEvent({ ctrlKey: true })), "beside");
    assert.equal(openIntentFromClick(mouseClickEvent({ shiftKey: true })), null);
    assert.equal(openIntentFromClick(mouseClickEvent({ button: 2 })), null);
  });
});

describe("pulse filter session memory", () => {
  it("persists per-scope pulse filter under omnyo.listMemory.v1 without clobbering scrollTop", () => {
    const storage = installWindowStorage();

    storage.setItem("omnyo.listMemory.v1", JSON.stringify({ "inbox:agents": { scrollTop: 240 } }));

    assert.equal(readPulseFilter("inbox"), null);

    writePulseFilter("inbox", "need");
    assert.equal(readPulseFilter("inbox"), "need");
    assert.equal(readPulseFilter("project:p1"), null);

    assert.deepEqual(JSON.parse(storage.getItem("omnyo.listMemory.v1") ?? "{}"), {
      "inbox:agents": { scrollTop: 240, filter: "need" },
    });

    writePulseFilter("inbox", null);
    assert.equal(readPulseFilter("inbox"), null);
  });
});
