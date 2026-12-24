import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { designIssues, fileIssues } from "./design-colors.mjs";
import { THEME, trackedFiles } from "./design-system-inventory.mjs";

test("application colors and desktop documents have a theme owner", () => {
  const root = join(import.meta.dirname, "..");
  const files = trackedFiles(root, { includeUntracked: true });

  const issues = designIssues(files, (file) =>
    readFileSync(join(root, file), "utf8"),
  );

  assert.equal(issues.length, 0, issues.join("\n"));
});

test("finds direct paint, fallback colors and palette utilities across UI sources", () => {
  for (const [file, source] of [
    ["apps/app/src/chat.tsx", 'className="hover:text-rose-500"'],
    ["apps/app/index.html", "<style>body { color: #aaa }</style>"],
    ["apps/desktop/src/window.ts", 'color: "red"'],
    ["apps/mobile/src/Header.tsx", 'backgroundColor: "#abcd"'],
    ["apps/mobile/app/page.tsx", 'color: "rgba(10,20,30,.5)"'],
    ["packages/shared-ui/src/badge.css", "color: var(--text, #12345678)"],
    ["packages/thread-view/src/text.ts", 'const color = "hsl(35 85% 50%)"'],
    ["plugins/chat/app.css", "color: oklch(0.52 0.1 152)"],
    ["plugins/chat/app.css", "--local-ink: white;"],
    ["plugins/chat/app.css", "border: 1px solid red;"],
    [
      "standalone-plugins/my-plugin/app.js",
      'style.fill = "color(display-p3 1 0 0)"',
    ],
  ]) {
    assert.match(fileIssues(file, source)[0], /:1: use a theme token/u, file);
  }
});

test("allows palette definitions, relative colors and masks without hiding adjacent paint", () => {
  for (const file of [
    THEME,
    "apps/app/src/lib/themes/nord.ts",
    "plugins/example/ui.test.ts",
  ]) {
    assert.deepEqual(fileIssues(file, "color: #abc"), []);
  }

  const source = [
    "/* Example: #123456 */",
    "mask-image: linear-gradient(#000, transparent);",
    "background: color-mix(in oklch, var(--ink) 8%, transparent);",
    "color: oklch(from var(--ink) l c h);",
    "fill: #f0f;",
  ].join("\n");

  assert.deepEqual(fileIssues("plugins/chat/app.css", source), [
    "plugins/chat/app.css:5: use a theme token for #f0f",
  ]);
});

test("an exception covers only its exact value and occurrence count", () => {
  const file = "plugins/connect/app.tsx";
  const qr = '<div className="bg-white" />';

  assert.deepEqual(fileIssues(file, qr), []);
  assert.equal(fileIssues(file, qr + qr).length, 1);
  assert.match(fileIssues(file, qr + ' color="#fff"')[0], /#fff/u);
  assert.match(fileIssues(file, "")[0], /stale/u);
});

test("each desktop document must insert its own theme CSS inside a style tag", () => {
  const file = "apps/desktop/src/windows.ts";

  const themed =
    "<!doctype html><html><style>${desktopDocumentCss({palette})}</style></html>";

  const bare =
    '<html lang="en"><style>body { color: CanvasText; }</style></html>';

  assert.deepEqual(fileIssues(file, themed), []);
  const issues = fileIssues(file, themed + "\n" + bare + "\n" + themed);

  assert.equal(issues.length, 1);
  assert.match(issues[0], /:2: include desktopDocumentCss/u);
  assert.equal(fileIssues(file, "<!doctype html><p>Unowned</p>").length, 1);
  assert.equal(
    fileIssues(file, "<html>${desktopDocumentCss()}</html>").length,
    1,
  );
  assert.equal(fileIssues(file, "return `<body>Unowned</body>`").length, 1);
  assert.equal(
    fileIssues(
      file,
      "<html><style>/* ${desktopDocumentCss()} */</style></html>",
    ).length,
    1,
  );
});
