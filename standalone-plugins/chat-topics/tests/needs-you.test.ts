import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { needsYouTone } from "../lib/needs-you.ts";

describe("needs you", () => {
  it("marks the heading once, as failed only when nothing else waits", () => {
    assert.equal(needsYouTone(0, 0), null);
    assert.equal(needsYouTone(3, 0), "attention");
    assert.equal(needsYouTone(3, 2), "attention");
    assert.equal(needsYouTone(2, 2), "failed");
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

    const feedReplyBlock = feed.slice(
      feed.indexOf('kind="reply"'),
      feed.indexOf("function RowMenu("),
    );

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
