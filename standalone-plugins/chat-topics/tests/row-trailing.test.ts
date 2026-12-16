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

  it("places RowAgeSlot inside every row link before trailing marks and guards action inset", () => {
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
      ["function FeedCard", "function reportEventMenuItems"],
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
        assert.match(link, /<RowTrailing[\s\S]*<WaitChip/u, "FeedRow places age before WaitChip");
    }

    const css = read("app.css");
    assert.match(
      css,
      /:is\(\.ct-row-link, \.ctf-row-link, \.ctf-kid\) > \.ct-age-slot \{/u,
      "age slot targets link children directly",
    );
    assert.doesNotMatch(
      css,
      /:is\(\.ct-row, \.ctf-row-main, \.ctf-kid-row\) > \.ct-age-slot/u,
      "no stale sibling margin rules remain",
    );
    assert.match(
      css,
      /:is\(\.ct-row, \.ctf-row-main, \.ctf-kid-row\):not\(:has\(\[data-ct-trailing\]\)\):has\(\s*> \.ct-rail\[data-action="true"\]\s*\) \{\s*--ct-age-inset: 46px;/u,
      "failed/action rows reserve 46px so age clears retry and menu buttons",
    );
  });

  it("moves a state mark aside for the row menu, like the age it replaces", () => {
    const css = read("app.css");
    const start = css.indexOf("A state mark sits where the age would");
    const rule = css.slice(start, css.indexOf("}", start));

    for (const shown of [
      /:hover \.ctf-row-mark/u,
      /:has\(:focus-visible\) \.ctf-row-mark/u,
      /:has\(\.cg-row-menu\[data-state="open"\]\)\s+\.ctf-row-mark/u,
      /\[data-menu-open="true"\][\s\S]*\.ctf-row-mark/u,
    ]) {
      assert.match(rule, shown, "the mark moves whenever the menu button shows");
    }

    assert.match(rule, /translate: calc\(-1 \* var\(--ct-age-inset, 0px\)\) 0;/u);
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

  it("scopes Waiting row rules and avoids phantom hover masks", () => {
    const css = read("app.css");
    assert.match(
      css,
      /\.ctf-row\[data-wait-in\]\s*>\s*\.ctf-row-surface\s*>\s*\.ctf-row-main:has\(\.ctf-wait-chip\)\s*>\s*\.ct-rail \{[^}]*padding-inline-end: var\(--ct-rest-reserve\)/u,
      "the rail reserves the hover actions' room beside the chip",
    );
    assert.match(css, /--ct-rest-reserve: 52px/u, "chip, retry and menu keep 4px gaps");
    assert.match(
      css,
      /\.ctf-row\[data-wait-in\]\s*>\s*\.ctf-row-surface\s*>\s*\.ctf-row-main:has\(\.ctf-wait-chip\)\s*>\s*\.ct-rail\[data-action="true"\]\s*>\s*\.ct-rail-end \{[^}]*gap: 4px/u,
    );
    assert.match(
      css,
      /\.ctf-row\[data-wait-in\] > \.ctf-row-surface > \.ctf-row-main \.ct-age-slot \{\s*display: none;/u,
      "waiting age hiding is scoped so nested KidRows keep their age",
    );
    assert.match(
      css,
      /\.ctf-row\[data-wait-in\]\s*>\s*\.ctf-row-surface\s*>\s*\.ctf-row-main:not\(:has\(\.ctf-wait-chip\)\):is\([\s\S]*?--ct-cover: var\(--ct-age-inset, 0px\);/u,
      "non-chip waiting rows omit the 30px age cover on hover",
    );
    assert.match(css, /\.ctf-title \{[^}]*text-overflow: ellipsis/u);
    assert.match(
      css,
      /padding-inline-end: var\(--ct-rest-reserve, 0px\)/u,
      "the resting timeline rule keeps the reserve instead of collapsing it",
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
