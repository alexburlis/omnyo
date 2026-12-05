import assert from "node:assert/strict";
import { it } from "node:test";
import { readRunningRowsLimit, setRunningExpanded, setRunningShowAll } from "../lib/feed-store.ts";

it("reveals all Running rows for the session without storing a lasting preference", () => {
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
    assert.equal(readRunningRowsLimit(), 5);
    setRunningShowAll(true);
    assert.equal(readRunningRowsLimit(), Infinity);
    assert.deepEqual([...stored.keys()], []);
    setRunningExpanded(false);
    setRunningExpanded(true);
    assert.equal(readRunningRowsLimit(), Infinity);
    assert.deepEqual([...stored.keys()], ["chat-topics:inbox-running-open"]);
  } finally {
    setRunningShowAll(false);
    Reflect.deleteProperty(globalThis, "window");
  }
});
