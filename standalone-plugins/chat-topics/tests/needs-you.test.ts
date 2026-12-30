import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("needs you", () => {
  it("uses instant touch tap haptics only for actions that open a chat and dismisses the drawer before navigation", () => {
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

    const needsYou = read("components/needs-you.tsx");
    assert.doesNotMatch(needsYou, /data-sidebar-thread-tap/u);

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

    assert.match(feed, /onNavigate\(\);\s*navigate\.toThread\(/u);

    const app = read("app.tsx");
    assert.match(app, /onNavigate\(\);\s*navigate\.toThread\(thread\.id,\s*chatTapOptions/u);
  });
});
