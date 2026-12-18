import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  anchorsOf,
  missingFromOrder,
  openingTags,
  parseCensus,
  renderCensus,
  takeCensus,
  areaOf,
  brokenLinks,
  exportedNames,
  findGaps,
  packageRoute,
  pageFor,
  pagesFrom,
  renderCatalogIndex,
  matchingLines,
  parseInventoryBlocks,
  renderInventory,
  scan,
  targetOf,
  undocumentedExports,
  undocumentedTokens,
} from "./design-system-inventory.mjs";

const PAGE = [
  "# Spinners",
  "",
  "```inventory",
  '{ "rules": [ { "id": "spin", "pattern": "animate-spin", "unless": "INVARIANT" } ],',
  '  "sites": [ { "file": "apps/app/src/a.tsx", "symbol": "Busy", "note": "Use Spinner" } ] }',
  "```",
].join("\n");

test("reads every inventory block on a page", () => {
  const [block] = parseInventoryBlocks(PAGE);

  assert.equal(block.rules[0].id, "spin");
  assert.equal(block.sites[0].symbol, "Busy");
});

test("names the page when a block is not JSON", () => {
  assert.throws(
    () => parseInventoryBlocks("```inventory\n{ nope\n```\n", "cards.md"),
    /cards\.md: inventory block is not JSON/u,
  );
});

test("matches lines, skipping the ones the rule says to leave", () => {
  const rule = { pattern: /animate-spin/u, unless: /INVARIANT/u };

  const text = [
    "a animate-spin",
    "b",
    "c animate-spin INVARIANT",
    "d animate-spin",
  ].join("\n");

  assert.deepEqual(matchingLines(rule, text), [1, 4]);
});

test("scans only the paths, file types and non-test files a rule covers", () => {
  const rule = {
    id: "spin",
    note: "",
    pattern: /animate-spin/u,
    unless: null,
    paths: ["apps/app/src", "plugins"],
    exclude: ["plugins/skip/"],
    fileTypes: ["tsx"],
    includeTests: false,
  };

  const files = {
    "apps/app/src/a.tsx": "animate-spin",
    "apps/app/src/a.test.tsx": "animate-spin",
    "apps/app/src/b.css": "animate-spin",
    "plugins/skip/c.tsx": "animate-spin",
    "plugins/keep/d.tsx": "x\nanimate-spin",
    "standalone-plugins/e.tsx": "animate-spin",
  };

  const [result] = scan([rule], Object.keys(files), (file) => files[file]);

  assert.deepEqual(result.hits, [
    { file: "apps/app/src/a.tsx", lines: [1] },
    { file: "plugins/keep/d.tsx", lines: [2] },
  ]);
});

test("renders counts by area, a table per rule and the hand-listed sites", () => {
  const body = renderInventory(
    [
      {
        rule: { id: "spin", note: "Loader icons too." },
        hits: [
          { file: "plugins/keep/d.tsx", lines: [2, 9] },
          { file: "apps/app/src/a.tsx", lines: [1] },
        ],
      },
    ],
    [{ file: "apps/app/src/z.tsx", symbol: "Busy", note: "Use Spinner" }],
  );

  assert.match(
    body,
    /\*\*3 matching lines in 2 files\*\* \(plugins 2 · app 1\), plus 1 listed by hand\./u,
  );
  assert.match(body, /### `spin` — 3 lines in 2 files/u);
  assert.ok(
    body.indexOf("apps/app/src/a.tsx") < body.indexOf("plugins/keep/d.tsx"),
  );
  assert.match(
    body,
    /\| \[plugins\/keep\/d\.tsx\]\(\.\.\/\.\.\/\.\.\/plugins\/keep\/d\.tsx\) \| 2, 9 \|/u,
  );
  assert.match(
    body,
    /\| \[apps\/app\/src\/z\.tsx\]\(.+\) \| `Busy` \| Use Spinner \|/u,
  );
});

test("sorts a file into the most specific area", () => {
  assert.equal(areaOf("packages/shared-ui/src/x.tsx"), "shared-ui");
  assert.equal(areaOf("packages/thread-view/src/x.tsx"), "other packages");
  assert.equal(areaOf("standalone-plugins/glance/x.tsx"), "standalone plugins");
});

const CATALOG = [
  {
    id: "color",
    title: "Color",
    family: "Foundation",
    need: "Pick a colour.",
    modules: [],
  },
  {
    id: "button",
    title: "Button",
    family: "Actions",
    need: "Start an action.",
    modules: ["button"],
  },
  {
    id: "list-panel",
    title: "List panel",
    family: "Pattern",
    need: "Show a list.",
    modules: [],
  },
];

test("puts each catalog entry on its own page", () => {
  assert.deepEqual(CATALOG.map(pageFor), [
    "foundations/color.md",
    "components/button.md",
    "patterns/list-panel.md",
  ]);
});

test("indexes foundations, then families in catalog order, then patterns", () => {
  const index = renderCatalogIndex(CATALOG, ["Actions"]);

  assert.ok(index.indexOf("### Foundations") < index.indexOf("### Actions"));
  assert.ok(index.indexOf("### Actions") < index.indexOf("### Patterns"));
  assert.match(
    index,
    /\| \[Button\]\(components\/button\.md\) \| Start an action\. \| `button` \|/u,
  );
});

test("reports entries without a page and excluded modules the modules page leaves out", () => {
  const gaps = findGaps(
    CATALOG,
    { accordion: "stock", toggle: "stock" },
    (page) => page !== "patterns/list-panel.md",
    "`accordion` is unused stock.",
  );

  assert.deepEqual(gaps, {
    missingPages: ["patterns/list-panel.md"],
    missingModules: ["toggle"],
  });
});

test("reads the pages a run is limited to", () => {
  assert.deepEqual(pagesFrom(["--page", "a.md", "--json", "--page", "b.md"]), [
    "a.md",
    "b.md",
  ]);
  assert.deepEqual(pagesFrom(["--check"]), []);
});

test("counts a token as documented by name, wildcard, range or its plain twin", () => {
  const css = [
    "@theme inline { --color-card: var(--card); --color-ring: var(--ring); }",
    ":root {",
    "  --card: white;",
    "  --ring: blue;",
    "  --ansi-0: #000; --ansi-15: #fff; --ansi-16: #ccc;",
    "  --text-sm--line-height: 1.25rem;",
    "  --orphan: 1px;",
    "}",
  ].join("\n");

  const pages = [
    "| `--card` | the card fill |",
    "`--ansi-0…15` are the terminal colours.",
    "Palette references to `--ansi-*` and `--color-*` do not document new tokens.",
    "`--text-*--line-height` pairs each size.",
  ].join("\n");

  assert.deepEqual(undocumentedTokens(css, pages), [
    "--ansi-16",
    "--color-ring",
    "--orphan",
    "--ring",
  ]);
});

test("reports relative links whose target is missing, ignoring code and URLs", () => {
  const text = [
    "[ok](./a.md) [gone](./b.md#top) [web](https://x.test) [anchor](#here)",
    "`[not](./code.md)`",
    "```",
    "[fenced](./fenced.md)",
    "```",
    "## Here",
  ].join("\n");

  const broken = brokenLinks(
    ["docs/page.md"],
    () => text,
    (path) => path === "docs/a.md",
  );

  assert.deepEqual(broken, [{ file: "docs/page.md", target: "./b.md#top" }]);
});

test("lists declared and re-exported names, then the ones no page names", () => {
  const source = [
    "export const BUTTON_CLASS = 'x';",
    "export function Button() {}",
    "export type ButtonProps = {};",
    "export { buttonVariants, Inner as Outer, type Size };",
    "const hidden = 1;",
  ].join("\n");

  assert.deepEqual(exportedNames(source).sort(), [
    "BUTTON_CLASS",
    "Button",
    "ButtonProps",
    "Outer",
    "Size",
    "buttonVariants",
  ]);

  assert.deepEqual(
    undocumentedExports(
      ["button.tsx"],
      () => source,
      "`Button`, `ButtonProps`, `BUTTON_CLASS`, `Size`",
    ),
    ["button.tsx: buttonVariants", "button.tsx: Outer"],
  );
});

test("points a target's in-page anchor at its own page", () => {
  assert.equal(
    targetOf(
      "# Spinners\n\nTarget: **Build first**, a new [`Spinner`](#build-first).",
      "spinners.md",
    ),
    "**Build first**, a new [`Spinner`](spinners.md#build-first)",
  );
});

test("makes GitHub's heading anchors and flags links to a missing one", () => {
  const target =
    "# Touch\n\n## Where touch starts\n\n## `coarse-pointer-sizing`\n\n## Rules\n\n## Rules\n";

  assert.deepEqual(
    [...anchorsOf(target)],
    [
      "touch",
      "where-touch-starts",
      "coarse-pointer-sizing",
      "rules",
      "rules-1",
    ],
  );

  const page =
    "[a](touch.md#rules-1) [b](touch.md#gone) [c](#self) [d](touch.md#L12)";

  const broken = brokenLinks(
    ["docs/page.md"],
    (file) => (file === "docs/page.md" ? `${page}\n\n## Self\n` : target),
    () => true,
  );

  assert.deepEqual(
    broken.map(({ target }) => target),
    ["touch.md#gone"],
  );
});

test("routes each package to the import it can use today", () => {
  const forkable = ["plugins/tasks"];

  assert.deepEqual(
    packageRoute(
      "plugins/tasks",
      {
        name: "omnyo-plugin-tasks",
        scripts: { test: "vitest run", typecheck: "tsc" },
      },
      { "@/*": ["../../packages/shared-ui/src/*"] },
      forkable,
    ),
    {
      dir: "plugins/tasks",
      name: "omnyo-plugin-tasks",
      route: "`@/components/ui/<module>`",
      forkable: true,
      test: "Vitest",
      typecheck: true,
    },
  );

  assert.equal(
    packageRoute("plugins/drafts", { name: "d" }, null, forkable).route,
    "Set up `@/` first",
  );

  assert.equal(
    packageRoute(
      "standalone-plugins/glance",
      {
        dependencies: { "@omnyo/shared-ui": "workspace:*" },
        scripts: { test: "tsx --test" },
      },
      null,
      forkable,
    ).test,
    "own runner",
  );

  assert.equal(
    packageRoute("standalone-plugins/local-voice", {}, null, forkable).route,
    "Add `@omnyo/shared-ui` first",
  );

  assert.equal(
    packageRoute(
      "plugins/connect",
      { dependencies: { "@omnyo/shared-ui": "workspace:*" } },
      { "@/*": ["./*"] },
      forkable,
      { shared: 2, alias: 0 },
    ).route,
    "`@omnyo/shared-ui/<module>`",
  );

  assert.equal(
    packageRoute(
      "plugins/team-chat",
      {},
      { "@/*": ["../../packages/shared-ui/src/*"] },
      forkable,
      { shared: 7, alias: 11 },
    ).route,
    "`@/components/ui/<module>` (7 files use `@omnyo/shared-ui/<module>`)",
  );
});

const BUTTONS = [
  "export function Bar() {",
  "  return (",
  "    <div>",
  "      <button",
  '        type="button"',
  '        className="rounded border px-2 py-1"',
  "        onClick={() => (a > b ? go() : stop())}",
  "      >",
  "        End call",
  "      </button>",
  '      <button type="button" className="contents" />',
  '      <Button variant="ghost" />',
  "    </div>",
  "  );",
  "}",
].join("\n");

test("reads whole JSX opening tags across lines, past arrows in braces", () => {
  const tags = openingTags(BUTTONS, "button");

  assert.deepEqual(
    tags.map((tag) => [tag.start, tag.end]),
    [
      [4, 8],
      [11, 11],
    ],
  );

  assert.match(tags[0].text, /className="rounded border px-2 py-1"/);
  assert.equal(
    openingTags(BUTTONS, "*").filter((tag) => tag.name === "div").length,
    1,
  );
});

test("a tag rule matches the tag text and reports the opening line", () => {
  const [block] = parseInventoryBlocks(
    [
      "```inventory",
      '{ "rules": [ { "id": "bordered", "tag": "button", "pattern": "className=\\"[^\\"]*\\\\bborder\\\\b" } ] }',
      "```",
    ].join("\n"),
  );

  const [result] = scan(
    block.rules.map((rule) => ({
      ...rule,
      pattern: new RegExp(rule.pattern),
      unless: null,
      tag: rule.tag,
      leave: false,
      note: "",
      paths: ["apps/app/src"],
      exclude: [],
      fileTypes: ["tsx"],
      includeTests: false,
    })),
    ["apps/app/src/bar.tsx"],
    () => BUTTONS,
  );

  assert.deepEqual(result.hits, [
    {
      file: "apps/app/src/bar.tsx",
      lines: [4],
      offsets: [BUTTONS.indexOf("<button")],
    },
  ]);
});

test("puts leave-alone rules and sites in their own section", () => {
  const rule = (id, leave) => ({ id, note: "", leave, tag: "button" });

  const text = renderInventory(
    [
      {
        rule: rule("move", false),
        hits: [{ file: "apps/app/src/a.tsx", lines: [4] }],
      },
      {
        rule: rule("keep", true),
        hits: [{ file: "apps/app/src/b.tsx", lines: [9] }],
      },
    ],
    [
      {
        file: "apps/app/src/c.tsx",
        symbol: "Row",
        lines: [12],
        note: "Use ListRow",
      },
      {
        file: "apps/app/src/d.tsx",
        symbol: "Hit",
        lines: [3],
        leave: true,
        note: "Canvas hit target",
      },
    ],
  );

  const [moved, kept] = text.split("## Left alone on purpose");

  assert.match(
    moved,
    /\*\*1 matching lines in 1 files\*\* \(app 1\), plus 1 listed by hand/,
  );
  assert.match(moved, /`Row`, lines 12/);
  assert.match(kept, /`keep` — 1 elements in 1 files/);
  assert.match(kept, /`Hit`, lines 3/);
});

test("a census element is owned by any non-token rule or pinned line inside its tag", () => {
  const census = parseCensus(
    [
      "```census",
      '{ "tokenFamilies": ["focus-rings"], "items": [ { "id": "button", "tag": "button", "pattern": "", "paths": ["apps/app/src"] } ] }',
      "```",
    ].join("\n"),
  );

  const file = "apps/app/src/bar.tsx";

  const pages = [
    {
      name: "focus-rings.md",
      results: [
        { rule: { id: "ring", leave: false }, hits: [{ file, lines: [11] }] },
      ],
      sites: [],
    },
    {
      name: "buttons.md",
      results: [
        { rule: { id: "raw", leave: false }, hits: [{ file, lines: [6] }] },
      ],
      sites: [],
    },
  ];

  const [button] = takeCensus(census, pages, [file], () => BUTTONS);

  assert.equal(button.moved, 1);
  assert.deepEqual(button.unclaimed, [{ file, line: 11 }]);

  pages.push({
    name: "list-rows.md",
    results: [],
    sites: [{ file, lines: [11], leave: true }],
  });

  const [after] = takeCensus(census, pages, [file], () => BUTTONS);

  assert.equal(after.left, 1);
  assert.deepEqual(after.unclaimed, []);
  assert.deepEqual(after.contested, []);

  pages.push({
    name: "icon-buttons.md",
    results: [],
    sites: [{ file, lines: [7] }],
  });

  const [contested] = takeCensus(census, pages, [file], () => BUTTONS);

  assert.equal(contested.moved, 1);
  assert.deepEqual(contested.contested, [
    { file, line: 4, pages: ["buttons.md", "icon-buttons.md"] },
  ]);
  assert.match(
    renderCensus([contested]),
    /claimed by more than one family[\s\S]*\[buttons\]\(buttons\.md\), \[icon-buttons\]\(icon-buttons\.md\)/,
  );

  pages.at(-1).sites[0].leave = true;
  assert.deepEqual(
    takeCensus(census, pages, [file], () => BUTTONS)[0].contested,
    contested.contested,
  );
});

test("the playbook counts conditional roles, SVG targets and script calls inside JSX separately", () => {
  const census = parseCensus(
    readFileSync(
      new URL("../docs/design-system/migration/README.md", import.meta.url),
      "utf8",
    ),
  );

  const file = "plugins/demo/app.tsx";

  const source = [
    '<div role={open ? "dialog" : undefined}>',
    '<button onClick={() => document.createElement("a")}>Export</button>',
    "<svg><path onClick={pick} /></svg>",
    "<span tabIndex={active ? 0 : -1} />",
    '<div onKeyDown={() => node.closest("[contenteditable=true]")} />',
    "</div>",
    'part("div", "label");',
    'part("button", "pin");',
  ].join("\n");

  const pages = [
    {
      name: "link-buttons.md",
      results: [
        {
          rule: { id: "download", census: "dom-element", leave: true },
          hits: [{ file, lines: [2] }],
        },
      ],
      sites: [],
    },
  ];

  const rows = takeCensus(census, pages, [file], () => source);

  assert.deepEqual(
    Object.fromEntries(
      rows
        .filter((row) => row.unclaimed.length)
        .map((row) => [row.id, row.unclaimed.map((hit) => hit.line)]),
    ),
    {
      "role-widget": [1],
      button: [2],
      svg: [3],
      handler: [3, 5],
      focusable: [4],
      "dom-element": [8],
    },
  );
  assert.equal(rows.find((row) => row.id === "dom-element").left, 1);
});

test("tag claims distinguish neighbours and count a focusable button once", () => {
  const census = parseCensus(
    [
      "```census",
      JSON.stringify({
        defaults: { fileTypes: ["html"], exclude: ["plugins/fixture/"] },
        items: [
          { id: "button", tag: "button" },
          { id: "focusable", tag: "*", pattern: "tabindex=" },
        ],
      }),
      "```",
    ].join("\n"),
  );

  const file = "plugins/demo/page.html";
  const files = [file, "plugins/fixture/page.html", "plugins/demo/other.tsx"];

  const read = () =>
    '<button tabindex="0">Save</button><button>Cancel</button>';

  const results = scan(
    [{ ...census.items[0], pattern: /tabindex=/u }],
    files,
    read,
  );

  const [buttons, focus] = takeCensus(
    census,
    [{ name: "buttons.md", results, sites: [] }],
    files,
    read,
  );

  assert.equal(buttons.moved, 1);
  assert.deepEqual(buttons.unclaimed, [{ file, line: 1 }]);
  assert.equal(focus.moved, 0);
  assert.deepEqual(focus.unclaimed, []);
});

test("a census item with no tag counts lines, such as DOM-built elements", () => {
  const census = parseCensus(
    [
      "```census",
      JSON.stringify({
        tokenFamilies: [],
        items: [
          {
            id: "dom-element",
            pattern: "createElement\\([\"'](?:button|a)[\"']",
            fileTypes: ["ts"],
            paths: ["apps/app/src"],
          },
        ],
      }),
      "```",
    ].join("\n"),
  );

  const file = "apps/app/src/boot.ts";

  const text = [
    'const reload = document.createElement("button");',
    'reload.textContent = "Reload";',
    'const link = document.createElement("a");',
    'const box = document.createElement("div");',
  ].join("\n");

  const pages = [
    {
      name: "buttons.md",
      results: [],
      sites: [{ file, lines: [1] }],
    },
  ];

  const [dom] = takeCensus(
    census,
    pages,
    [file, "apps/app/src/x.tsx"],
    () => text,
  );

  assert.equal(dom.moved, 1);
  assert.deepEqual(dom.unclaimed, [{ file, line: 3 }]);
});

test("names the families the playbook's order leaves out", () => {
  const readme =
    "## Order\n\n1. [Spinners](spinners.md) and [Tabs](tabs.md#build-first).\n\n## Status\n\n[Cards](cards.md)\n";

  assert.deepEqual(missingFromOrder(readme, ["spinners", "tabs", "cards"]), [
    "cards",
  ]);
  assert.deepEqual(missingFromOrder("## Status", ["cards"]), ["cards"]);
});
