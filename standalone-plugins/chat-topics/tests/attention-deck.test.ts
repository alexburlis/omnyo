import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deckIndex,
  deckRootKey,
  estimateDeckHeight,
  nextDeckPlace,
  windowedNav,
} from "../lib/attention-deck.ts";

describe("attention deck", () => {
  it("starts on the first chat and has nothing to show when none wait", () => {
    assert.equal(deckIndex(["a", "b"], null), 0);
    assert.equal(deckIndex([], { key: "a", index: 0 }), -1);
    assert.equal(nextDeckPlace([], -1), null);
  });

  it("goes round every waiting chat and back to the first", () => {
    assert.deepEqual(nextDeckPlace(["a", "b"], 0), { key: "b", index: 1 });
    assert.deepEqual(nextDeckPlace(["a", "b"], 1), { key: "a", index: 0 });
  });

  it("follows its chat when the order changes and takes the next one when it leaves", () => {
    assert.equal(deckIndex(["new", "a", "b"], { key: "b", index: 1 }), 2);
    assert.equal(deckIndex(["a", "c"], { key: "b", index: 1 }), 1);
    assert.equal(deckIndex(["a"], { key: "b", index: 1 }), 0);
  });

  it("finds the chat that owns a focused sub-chat row", () => {
    const items = [
      { key: "a", nested: false },
      { key: "a1", nested: true },
      { key: "b", nested: false },
    ];

    assert.equal(deckRootKey(items, "a1"), "a");
    assert.equal(deckRootKey(items, "b"), "b");
    assert.equal(deckRootKey(items, "gone"), null);
    assert.equal(deckRootKey(items, null), null);
  });

  it("estimates the card from its content so rows below hold still when it appears", () => {
    assert.equal(estimateDeckHeight({ title: "Short title", detail: "One line" }), 139);
    assert.equal(
      estimateDeckHeight({
        title: "Approve the prediction fork migration",
        detail: "Asks which of two approaches to take",
      }),
      174,
    );
    assert.equal(estimateDeckHeight({ title: "Short title", detail: null }), 122);
  });

  it("lists the chats behind the card for keyboard navigation", () => {
    assert.equal(
      windowedNav([
        { threadId: "t1", projectId: "p1" },
        { threadId: "t2", projectId: "p2" },
      ]),
      "t1:p1 t2:p2",
    );
    assert.equal(windowedNav([]), undefined);
  });
});
