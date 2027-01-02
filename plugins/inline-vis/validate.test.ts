import { describe, expect, it } from "vitest";
import { threadPreviewFiles } from "./portable";
import { formatInlineVisReport, validateInlineVis } from "./validate";

const fence = (body: string, marker = "```") =>
  `${marker}inline-vis\n${body}\n${marker}`;

const messages = (markdown: string) =>
  validateInlineVis(markdown).problems.map(
    (problem) => `${problem.severity}:${problem.line}:${problem.message}`,
  );

it("only selects renderable thread documents outside fences for machine moves", () => {
  const doc = (file: string) =>
    '::inline-vis{file="' + file + '" source="thread-storage"}';

  expect([
    ...threadPreviewFiles(
      [
        fence(doc("example.html"), "~~~~"),
        "    literal " + doc("literal.html"),
        '::inline-vis{file="workspace.html"}',
        doc("../escape.md"),
        doc("C:/absolute.htm"),
        doc("notes/read me.md"),
        "::inline-vis[source=thread-storage file=demo.html]",
      ].join("\n"),
    ),
  ]).toEqual(["notes/read me.md", "demo.html"]);
});

describe("validateInlineVis", () => {
  it("passes a self-contained page and counts fences and directives", () => {
    const report = validateInlineVis(
      [
        "Lead sentence.",
        fence(
          '<table id="t"><tr><th>A</th></tr></table><svg><rect fill="url(#g)"/></svg><img src="data:image/png;base64,AA"><script src="https://cdn.example/x.js"></script><a href="https://example.com">x</a><script>let rows=[1,2];</script>',
        ),
        '::inline-vis{file="charts/out.html" height="480"}',
        '::inline-vis{source="thread-storage" file="reports/r.md"}',
      ].join("\n"),
    );

    expect(report).toEqual({ fences: 1, directives: 2, problems: [] });
    expect(formatInlineVisReport(report)).toBe(
      "Checked 1 fence and 2 directives: no problems.",
    );
  });

  it("recognizes browser-accepted case and trailing whitespace on script tags", () => {
    expect(messages(fence("<SCRIPT>let value = 1;</SCRIPT \t>"))).toEqual([]);
  });

  it("says when there is nothing to check", () => {
    expect(formatInlineVisReport(validateInlineVis("```ts\nlet a\n```"))).toBe(
      "No inline-vis fence or directive found.",
    );
  });

  it("finds an unclosed, empty or oversized fence", () => {
    expect(messages("text\n```inline-vis\n<p>x</p>")).toEqual([
      "error:2:The fence never closes, so the reader sees raw code. Close it with ``` on its own line.",
    ]);
    expect(messages(fence("  "))[0]).toMatch(/^error:1:The block is empty/);
    expect(messages(fence(`<p>${"x".repeat(70_000)}</p>`))[0]).toMatch(
      /^error:1:The page is 70007 characters, over the 65536-character limit/,
    );
  });

  it("ignores inline-vis examples inside other fences and honours longer fences", () => {
    expect(
      validateInlineVis("````markdown\n```inline-vis\n<p>\n```\n````").fences,
    ).toBe(0);

    const nested = validateInlineVis(
      fence("<pre>```js\nx\n```</pre><script></script>", "````"),
    );

    expect(nested).toEqual({ fences: 1, directives: 0, problems: [] });
  });

  it("catches a fence that closed early inside a script", () => {
    expect(
      messages("```inline-vis\n<script>\nconst s = `\n```\n`;</script>\n```"),
    ).toContainEqual(
      expect.stringMatching(
        /^error:1:Opening and closing <script> tags do not match/,
      ),
    );
  });

  it.each([
    [
      "fetch",
      '<script>fetch("/data.json")</script>',
      /^error:1:Network requests/,
    ],
    [
      "websocket",
      "<script>new WebSocket('wss://x')</script>",
      /^error:1:Network requests/,
    ],
    [
      "storage",
      "<script>localStorage.setItem('a','1')</script>",
      /^error:1:Storage and cookies/,
    ],
    [
      "iframe",
      '<iframe src="https://x.test"></iframe>',
      /^error:1:Nested frames/,
    ],
    [
      "http script",
      '<script src="http://cdn.test/a.js"></script>',
      /^error:1:Plain http resources/,
    ],
    [
      "relative image",
      '<img src="chart.png">',
      /^error:1:A fenced page has no sibling files/,
    ],
    [
      "relative stylesheet",
      '<link rel="stylesheet" href="a.css">',
      /^error:1:A fenced page has no sibling files/,
    ],
    [
      "css import",
      "<style>@import 'theme.css';</style>",
      /^error:1:A fenced page has no sibling files/,
    ],
    [
      "protocol relative",
      '<img src="//cdn.test/a.png">',
      /^error:1:Protocol-relative/,
    ],
    [
      "viewport height",
      "<style>html,body{height:100vh}</style>",
      /^warning:1:A viewport-based height/,
    ],
    [
      "dialog",
      "<script>alert('hi')</script>",
      /^warning:1:alert, confirm and prompt/,
    ],
    [
      "popup",
      "<script>window.open('https://x')</script>",
      /^warning:1:Pop-ups are blocked/,
    ],
    ["form", "<form><input></form>", /^warning:1:Forms never submit/],
  ])("flags %s", (_name, body, expected) => {
    expect(messages(fence(body))).toContainEqual(
      expect.stringMatching(expected),
    );
  });

  it("does not flag links, fragments, data URLs or a preconnect link", () => {
    expect(
      messages(
        fence(
          '<a href="page.html">x</a><use href="#icon"/><link rel="preconnect" href="https://x.test"><div style="background:url(data:image/png;base64,AA)"></div>',
        ),
      ),
    ).toEqual([]);
  });

  it("checks markup only outside scripts, but scripts for blocked APIs", () => {
    expect(
      messages(
        fence(
          `<script>const cell = (src) => '<img src="' + src + '">'; const tag = "<script>"; el.style.background = "url(" + u + ")";</script>`,
        ),
      ),
    ).toEqual([]);
    expect(
      messages(
        fence('<script>let a = "<img src=x.png>";</script><img src="y.png">'),
      ),
    ).toEqual([
      "error:1:A fenced page has no sibling files, so y.png cannot load. Inline it, use a data: URL, or an https:// URL.",
    ]);
    expect(
      messages(fence('<script>const t = "<p>"; fetch("/x")</script>')),
    ).toContainEqual(expect.stringMatching(/^error:1:Network requests/));
  });

  it("checks directive attributes and placement", () => {
    expect(messages('::inline-vis{file="../x.html"}')[0]).toMatch(
      /^error:1:"file" must not contain traversal segments/,
    );
    expect(messages('::inline-vis{file="a.pdf"}')[0]).toMatch(
      /^error:1:"file" must end with/,
    );
    expect(messages('::inline-vis{height="480"}')[0]).toMatch(
      /^error:1:The directive needs a file/,
    );
    expect(messages('::inline-vis{file="a.html" source="disk"}')[0]).toMatch(
      /^error:1:source must be workspace or thread-storage/,
    );
    expect(messages('::inline-vis{file="a.html" height="40"}')[0]).toMatch(
      /^error:1:height must be a whole number of pixels from 80 to 2000/,
    );
    expect(messages('::inline-vis[file="a.html"]')).toEqual([]);
    expect(messages('See ::inline-vis{file="a.html"} here')[0]).toMatch(
      /^error:1:Write the directive alone on its own line/,
    );
    expect(messages(fence('::inline-vis{file="a.html"}'))).toContainEqual(
      expect.stringMatching(/^error:2:A directive inside an inline-vis fence/),
    );
    expect(messages("```inline-vis title=x\n<p>x</p>\n```")[0]).toMatch(
      /^warning:1:An inline-vis fence takes no attributes/,
    );
  });
});
