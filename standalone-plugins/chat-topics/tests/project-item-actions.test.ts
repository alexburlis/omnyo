import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  moveSiblingItem,
  parseProjectItemDragPayload,
  projectItemStorageKey,
  readProjectItemCollapsed,
  reorderSiblingBeforeTarget,
  writeProjectItemCollapsed,
} from "../lib/project-item-actions.ts";

describe("project-items sub-page interactions", () => {
  it("persists collapsed and expanded sub-page state by owner and item id", () => {
    const store = new Map<string, string>();

    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    assert.equal(readProjectItemCollapsed("canvas/p1", "sec_1", true, storage), true);
    assert.equal(readProjectItemCollapsed("canvas/p1", "sec_2", false, storage), false);

    writeProjectItemCollapsed("canvas/p1", "sec_1", false, storage);
    writeProjectItemCollapsed("canvas/p1", "sec_2", true, storage);

    assert.equal(store.get(projectItemStorageKey("canvas/p1", "sec_1")), "expanded");
    assert.equal(store.get(projectItemStorageKey("canvas/p1", "sec_2")), "collapsed");
    assert.equal(readProjectItemCollapsed("canvas/p1", "sec_1", true, storage), false);
    assert.equal(readProjectItemCollapsed("canvas/p1", "sec_2", false, storage), true);
  });

  it("moves sibling sub-page items up or down and respects list bounds", () => {
    assert.deepEqual(moveSiblingItem(["a", "b", "c"], "a", -1), null);
    assert.deepEqual(moveSiblingItem(["a", "b", "c"], "c", 1), null);
    assert.deepEqual(moveSiblingItem(["a", "b", "c"], "missing", 1), null);
    assert.deepEqual(moveSiblingItem(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
    assert.deepEqual(moveSiblingItem(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
  });

  it("reorders siblings before drop targets and validates owner-scoped drag payloads", () => {
    assert.deepEqual(reorderSiblingBeforeTarget(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
    assert.deepEqual(reorderSiblingBeforeTarget(["a", "b", "c"], "a", "a"), null);
    assert.deepEqual(reorderSiblingBeforeTarget(["a", "b"], "foreign", "a"), null);

    assert.equal(
      parseProjectItemDragPayload(
        JSON.stringify({ owner: "canvas/p1", id: "c" }),
        "canvas/p1",
        "a",
      ),
      "c",
    );
    assert.equal(
      parseProjectItemDragPayload(
        JSON.stringify({ owner: "canvas/p2", id: "c" }),
        "canvas/p1",
        "a",
      ),
      null,
    );
    assert.equal(
      parseProjectItemDragPayload(
        JSON.stringify({ owner: "canvas/p1", id: "a" }),
        "canvas/p1",
        "a",
      ),
      null,
    );
    assert.equal(parseProjectItemDragPayload("not-json", "canvas/p1", "a"), null);
  });
});
