import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const rowSources = ["app.tsx", "components/feed.tsx", "components/row-rail.tsx"];

describe("row trailing controls", () => {
  it("renders no inline Open beside button in any row", () => {
    for (const path of rowSources) {
      const source = read(path);

      assert.doesNotMatch(source, /onOpenBeside/u, `${path} passes no open-beside callback`);
      assert.doesNotMatch(source, /ct-open-beside/u, `${path} renders no open-beside button`);
      assert.doesNotMatch(source, /aria-label="Open beside"/u, `${path} labels no such button`);
    }

    assert.doesNotMatch(read("app.css"), /ct-open-beside/u, "the stylesheet has no leftover rules");
  });

  it("keeps the age slot a plain age label", () => {
    const rail = read("components/row-rail.tsx");

    const slot = rail.slice(
      rail.indexOf("export function RowAgeSlot"),
      rail.indexOf("interface RowRailProps"),
    );

    assert.doesNotMatch(slot, /<button/u);
    assert.match(slot, /<RowAge /u);
  });

  it("places RowAgeSlot inside every row link before trailing marks", () => {
    const app = read("app.tsx");
    const chatRow = app.slice(app.indexOf("const ChatRow"), app.indexOf("function ViewToggle"));
    const chatLink = chatRow.slice(chatRow.indexOf("<a"), chatRow.indexOf("</a>"));

    assert.match(
      chatLink,
      /<(?:RowAgeSlot|RowTrailing)[\s\S]*<ContinuationMark/u,
      "ChatRow places age inside <a>",
    );
    assert.match(chatLink, /<RowTrailing[\s\S]*Pin/u, "ChatRow places age before Pin");
    assert.match(chatLink, /<RowTrailing[\s\S]*<kbd/u, "ChatRow places age before kbd");

    const feed = read("components/feed.tsx");

    for (const [name, end] of [
      ["function KidRow", "interface ItemLinkProps"],
      ["function FeedRow", "function FeedMember"],
    ] as const) {
      const fn = feed.slice(feed.indexOf(name), feed.indexOf(end));
      const linkStart = name === "function KidRow" ? "<a" : "<ItemLink";
      const linkEnd = name === "function KidRow" ? "</a>" : "</ItemLink>";
      const link = fn.slice(fn.indexOf(linkStart), fn.indexOf(linkEnd));

      assert.match(
        link,
        /<(?:RowAgeSlot|RowTrailing)[\s\S]*<ContinuationMark/u,
        `${name} places age inside link`,
      );

      if (name === "function FeedRow")
        assert.match(
          link,
          /waiting \? \(\s*<WaitTiming[\s\S]*<RowTrailing/u,
          "Waiting replaces the age with its own timing",
        );
    }
  });

  it("keeps the other routes to a split and guards rename input", () => {
    const feed = read("components/feed.tsx");
    assert.match(feed, /useSidebarThreadSplit/u, "rows still drag into the main view");
    assert.match(feed, /beginSurfaceSplitDrag/u, "FeedCard/FeedRow surface starts split drag");
    const kid = feed.slice(feed.indexOf("function KidRow"), feed.indexOf("function KidRow") + 6000);
    assert.match(
      kid,
      /experimental_useSidebarThreadSplit\(thread\.id\)/u,
      "sub-chat rows drag too",
    );
    assert.match(kid, /splitProps\.onPointerDown\?\.\(event\)/u);
    assert.match(feed, /openFromClick/u, "modifier-click still opens beside");

    const titleEdit = read("components/title-edit.tsx");
    assert.match(
      titleEdit,
      /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/u,
      "rename input stops pointerdown propagation so selecting text never starts split drag",
    );
  });

  it("keeps the checked task toggle distinct on hover", () => {
    const taskCss = read("task-manager.css");
    assert.match(taskCss, /\.ct-task-toggle \{[^}]*width: 28px;[^}]*height: 28px;/u);
    assert.doesNotMatch(
      taskCss,
      /\.ct-task-toggle:hover,\s*\.ct-task-toggle\[aria-checked="true"\]/u,
    );
  });
});
