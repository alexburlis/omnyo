import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

  it("opts thread-opening deck and answer actions into instant touch tap haptics while keeping non-navigation buttons excluded", () => {
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

    const deck = read("components/attention-deck.tsx");
    assert.match(deck, /opensThread\?:\s*boolean;/u);
    assert.match(deck, /data-sidebar-thread-tap=\{opensThread \? "" : undefined\}/u);
    assert.doesNotMatch(
      deck.slice(deck.indexOf("data-deck-next"), deck.indexOf("Next")),
      /data-sidebar-thread-tap/u,
    );

    const answerCard = read("components/answer-card.tsx");

    const openBlock = answerCard.slice(
      answerCard.indexOf('model.kind === "open"'),
      answerCard.indexOf("const typed"),
    );

    assert.match(openBlock, /data-sidebar-thread-tap=""/u);
    assert.doesNotMatch(
      answerCard.slice(answerCard.indexOf("const typed")),
      /data-sidebar-thread-tap/u,
    );

    const feed = read("components/feed.tsx");
    const deckReply = feed.slice(feed.indexOf('label="Reply"'), feed.indexOf("onOpen={(event) =>"));
    assert.match(deckReply, /\bopensThread\b/u);

    const app = read("app.tsx");

    const appDeckAction = app.slice(
      app.indexOf('label="Reply"'),
      app.indexOf("onOpen={(event) =>"),
    );

    assert.match(appDeckAction, /\bopensThread\b/u);
    assert.match(
      appDeckAction,
      /onNavigate\(\);\s*navigate\.toThread\(thread\.id,\s*chatTapOptions\(\)\);/u,
    );
  });
});
