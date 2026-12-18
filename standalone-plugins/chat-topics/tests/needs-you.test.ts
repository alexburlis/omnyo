import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  foldNeedsYou,
  needsYouTone,
  rootRowKey,
  stackIndex,
  windowedNav,
} from "../lib/needs-you.ts";

const rows = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

const noneOpen = () => false;

describe("needs you", () => {
  it("keeps a browsed request through arrivals, follows focus and clamps after removal", () => {
    const stack = ["new", "a", "b", "c"].map((key) => ({ key }));
    const place = { key: "b", index: 1 };
    assert.equal(stackIndex(stack, null, null), 0);
    assert.equal(stackIndex(stack, place, null), 2);
    assert.equal(stackIndex(stack, place, "c"), 3);
    assert.equal(stackIndex(stack.slice(0, 2), place, null), 1);
    assert.equal(stackIndex(stack.slice(0, 1), place, null), 0);
    assert.equal(stackIndex([], place, null), -1);
  });

  it("shows every waiting chat until a fold would hide at least two", () => {
    for (const count of [0, 4, 5])
      assert.deepEqual(foldNeedsYou(rows(count), false, noneOpen), {
        shown: rows(count),
        hidden: [],
        toggle: null,
      });
  });

  it("keeps the first four and folds the rest", () => {
    assert.deepEqual(foldNeedsYou(rows(6), false, noneOpen), {
      shown: [1, 2, 3, 4],
      hidden: [5, 6],
      toggle: "more",
    });
  });

  it("shows all of them when unfolded and offers to fold them again", () => {
    assert.deepEqual(foldNeedsYou(rows(9), true, noneOpen), {
      shown: rows(9),
      hidden: [],
      toggle: "fewer",
    });
  });

  it("never folds the open chat, wherever new arrivals push it", () => {
    assert.deepEqual(
      foldNeedsYou(rows(9), false, (row) => row === 6),
      { shown: rows(6), hidden: [7, 8, 9], toggle: "more" },
    );
    assert.deepEqual(
      foldNeedsYou(rows(9), false, (row) => row === 2),
      { shown: rows(4), hidden: [5, 6, 7, 8, 9], toggle: "more" },
    );
    assert.deepEqual(
      foldNeedsYou(rows(9), true, (row) => row === 8),
      { shown: rows(9), hidden: [], toggle: null },
    );
  });

  it("marks the heading once, as failed only when nothing else waits", () => {
    assert.equal(needsYouTone(0, 0), null);
    assert.equal(needsYouTone(3, 0), "attention");
    assert.equal(needsYouTone(3, 2), "attention");
    assert.equal(needsYouTone(2, 2), "failed");
  });

  it("finds the chat that owns a focused sub-chat row", () => {
    const items = [
      { key: "a", nested: false },
      { key: "a1", nested: true },
      { key: "b", nested: false },
    ];

    assert.equal(rootRowKey(items, "a1"), "a");
    assert.equal(rootRowKey(items, "b"), "b");
    assert.equal(rootRowKey(items, "gone"), null);
    assert.equal(rootRowKey(items, null), null);
  });

  it("lists the folded chats for keyboard navigation", () => {
    assert.equal(
      windowedNav([
        { threadId: "t1", projectId: "p1" },
        { threadId: "t2", projectId: "p2" },
      ]),
      "t1:p1 t2:p2",
    );
    assert.equal(windowedNav([]), undefined);
  });

  it("opts thread-opening needs-you and answer actions into instant touch tap haptics and dismisses drawer before navigation", () => {
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

    const needsYou = read("components/needs-you.tsx");
    assert.match(needsYou, /opensThread\?:\s*boolean;/u);
    assert.match(needsYou, /data-sidebar-thread-tap=\{opensThread \? "" : undefined\}/u);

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
    const feedReplyBlock = feed.slice(feed.indexOf('kind="reply"'), feed.indexOf("peekRowButton"));
    assert.match(feedReplyBlock, /\bopensThread\b/u);
    assert.match(feed, /onNavigate\(\);\s*navigate\.toThread\(/u);

    const app = read("app.tsx");
    const appReplyStart = app.indexOf('kind="reply"');
    const appReplyBlock = app.slice(appReplyStart, app.indexOf("<SubChatToggle", appReplyStart));
    assert.match(appReplyBlock, /\bopensThread\b/u);
    assert.match(app, /onNavigate\(\);\s*navigate\.toThread\(thread\.id,\s*chatTapOptions/u);
    assert.match(app, /onNavigate\(\);\s*navigate\.toThread\(threadId,\s*chatTapOptions\(\)\);/u);
  });
});
