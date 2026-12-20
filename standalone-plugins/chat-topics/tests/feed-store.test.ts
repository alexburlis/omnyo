import assert from "node:assert/strict";
import { it } from "node:test";
import { setRunningExpanded } from "../lib/feed-store.ts";

it("persists only whether Running is expanded", () => {
  const stored = new Map<string, string>();
  Object.assign(globalThis, {
    window: {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    },
  });

  try {
    const key = "chat-topics:inbox-running-open";
    setRunningExpanded(false);
    assert.deepEqual([...stored], [[key, "false"]]);
    setRunningExpanded(true);
    assert.deepEqual([...stored], [[key, "true"]]);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
