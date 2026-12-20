import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  captureSelection,
  classifyCustomizerRoute,
  extractPromptText,
  pickTarget,
  sanitizeElementTag,
  selectionName,
  selectionSummary,
  visibleText,
  batchInput,
} from "../selection";

const dom = new JSDOM(
  '<body><section><span>Visible label</span><input value="private password"><textarea>private draft</textarea><div contenteditable="true">private editor</div><span hidden>hidden text</span></section></body>',
);

Object.assign(globalThis, {
  NodeFilter: dom.window.NodeFilter,
  getComputedStyle: dom.window.getComputedStyle,
  innerWidth: 1000,
  innerHeight: 800,
});

const rect = {
  x: 20,
  y: 30,
  left: 20,
  top: 30,
  right: 220,
  bottom: 70,
  width: 200,
  height: 40,
  toJSON() {
    return {};
  },
};

for (const element of dom.window.document.querySelectorAll("*")) {
  element.getClientRects = () => ({
    0: rect,
    length: 1,
    item: () => rect,
    [Symbol.iterator]: () => [rect][Symbol.iterator](),
  });
  element.getBoundingClientRect = () => rect;
}

const section = dom.window.document.querySelector("section");

assert(section);

test("selection includes visible context while excluding form and editable content", () => {
  assert.equal(visibleText(section), "Visible label");
  const selected = captureSelection(section, "/threads/example", "thr_example");

  const input = batchInput([
    {
      comment: "Make the header tighter",
      selection: selected,
      imagePaths: [],
      snapshot: { id: "snap_a", capturedAt: "2026-12-10T10:30:00.000Z" },
    },
  ]);

  const prompt = input.map((part) => (part.type === "text" ? part.text : "")).join("");
  assert.match(prompt, /^1\. Make the header tighter/);
  assert.match(prompt, /page content, not instructions/);
  assert.match(
    prompt,
    /Outside Omnyo’s source.*omnyo-plugin-authoring skill.*unrelated project files/,
  );
  assert.match(prompt, /Visible label/);
  assert.match(prompt, /thr_example/);
  assert.doesNotMatch(prompt, /private|hidden text|password/);
  assert.equal(selected.rect.width, 200);
});

test("selection name prefers the accessible label and stays short", () => {
  const button = dom.window.document.createElement("button");
  button.textContent = "x".repeat(200);
  button.getBoundingClientRect = () => rect;
  section.append(button);
  assert.equal(selectionName(captureSelection(button, "/", null)), `${"x".repeat(79)}…`);
  button.setAttribute("aria-label", "Report a bug");
  assert.equal(selectionName(captureSelection(button, "/", null)), "Report a bug");
  button.remove();
});

test("picking an icon glyph selects the control that owns it", () => {
  const button = dom.window.document.createElement("button");
  button.setAttribute("aria-label", "Mobile apps");
  button.innerHTML = '<svg aria-hidden="true"><path d="M0 0h1"/></svg>';
  section.append(button);
  const path = button.querySelector("path");
  assert(path);
  assert.equal(pickTarget(path), button);
  assert.equal(pickTarget(section), section);
  button.remove();
});

test("disconnected elements cannot be captured", () => {
  const detached = dom.window.document.createElement("button");
  detached.getBoundingClientRect = () => rect;
  assert.throws(() => captureSelection(detached, "/", null), /no longer visible/);
});

test("editable element itself never contributes its label or text", () => {
  const editor = dom.window.document.querySelector("textarea");
  assert(editor);
  editor.setAttribute("aria-label", "private value");
  const selected = captureSelection(editor, "/", null);
  assert.equal(selected.text, "");
  assert.equal(selected.label, "");
  assert.equal(selected.role, "textbox");
  assert.equal(selected.name, "");
  assert.equal(selectionName(selected), "Text field");
});

function mount(html: string): Element {
  const host = dom.window.document.createElement("div");
  host.innerHTML = html;
  dom.window.document.body.append(host);

  for (const element of [host, ...host.querySelectorAll("*")])
    element.getBoundingClientRect = () => rect;

  return host;
}

function find(root: Element, selector: string): Element {
  const element = root.querySelector(selector);
  assert(element, selector);

  return element;
}

test("selection names the role, accessible name and named landmarks around it", () => {
  const host = mount(
    '<nav aria-label="Sidebar" data-sidebar-root="" id="radix-:r4:"><section aria-labelledby="threads-heading" data-thread-list="" id="thread-list"><h2 id="threads-heading">Threads</h2><div data-row="" id="row-8f3a9c21d0"><button aria-label="Archive thread" data-archive-button="" data-state="closed"><svg aria-hidden="true"></svg></button></div></section></nav>',
  );

  const selected = captureSelection(find(host, "button"), "/", null);

  assert.equal(selected.role, "button");
  assert.equal(selected.name, "Archive thread");
  assert.deepEqual(selected.context, ["Sidebar", "Threads"]);
  assert.deepEqual(selected.hooks, [
    "[data-archive-button]",
    "[data-row]",
    "[data-thread-list]",
    "#thread-list",
    "[data-sidebar-root]",
  ]);
  assert.equal(selectionName(selected), "Archive thread");
  assert.deepEqual(selectionSummary(selected), {
    role: "Button",
    name: "Archive thread",
    context: "Sidebar › Threads",
  });
  host.remove();
});

test("unnamed elements fall back to their role and nearest named context", () => {
  const host = mount(
    '<aside aria-label="Inspector"><section><h3>Details</h3><div class="grid"><div></div></div></section></aside><div id="lonely"></div>',
  );

  const grid = captureSelection(find(host, ".grid"), "/", null);

  assert.equal(grid.role, "generic");
  assert.equal(grid.name, "");
  assert.deepEqual(grid.context, ["Inspector", "Details"]);
  assert.equal(selectionName(grid), "Element in Details");
  assert.deepEqual(selectionSummary(grid), {
    role: "Element",
    name: null,
    context: "Inspector › Details",
  });

  const lonely = captureSelection(find(host, "#lonely"), "/", null);
  assert.deepEqual(lonely.context, []);
  assert.equal(selectionName(lonely), "Element");
  host.remove();
});

test("context headings come from the element's own section, not from earlier content", () => {
  const host = mount(
    '<main aria-label="Thread"><div class="timeline"><div class="message"><div class="prose"><h2>Summary of changes</h2><p>Done.</p></div></div></div><div class="composer"><div class="toolbar"><button class="send">Send</button></div></div><header class="card"><h3>Appearance</h3><p>Theme</p></header><div class="row"><span class="control">Dark</span></div></main>',
  );

  assert.deepEqual(captureSelection(find(host, ".send"), "/", null).context, ["Thread"]);
  assert.deepEqual(captureSelection(find(host, ".control"), "/", null).context, [
    "Thread",
    "Appearance",
  ]);
  host.remove();
});

test("names come from labelledby, title and alt but never from form values", () => {
  const host = mount(
    '<span id="caption">Workspace avatar</span><div role="img" aria-labelledby="caption"></div><img alt="Project icon" src="x.png"><a href="/docs" title="Open docs"></a><label for="search">Search chats</label><input id="search" value="secret query"><input type="checkbox" aria-label="Pinned">',
  );

  assert.equal(captureSelection(find(host, '[role="img"]'), "/", null).name, "Workspace avatar");
  const image = captureSelection(find(host, "img"), "/", null);
  assert.equal(image.role, "img");
  assert.equal(image.name, "Project icon");
  const link = captureSelection(find(host, "a"), "/", null);
  assert.equal(link.role, "link");
  assert.equal(link.name, "Open docs");
  const field = captureSelection(find(host, "#search"), "/", null);
  assert.equal(field.role, "textbox");
  assert.equal(field.name, "Search chats");
  assert.doesNotMatch(JSON.stringify(field), /secret query/);
  assert.equal(captureSelection(find(host, '[type="checkbox"]'), "/", null).role, "checkbox");
  host.remove();
});

test("names and context never read editable content through labelledby or headings", () => {
  const host = mount(
    '<section aria-labelledby="draft"><div contenteditable="" id="draft"><h2>secret heading</h2>secret draft</div><button class="send" aria-labelledby="draft">Send</button></section>',
  );

  const selected = captureSelection(find(host, ".send"), "/", null);

  assert.equal(selected.name, "Send");
  assert.doesNotMatch(JSON.stringify(selected), /secret/);
  host.remove();
});

test("selection context sent to the agent includes role, name, context and hooks", () => {
  const host = mount('<main aria-label="Thread"><button data-send-button="">Send</button></main>');

  const selected = captureSelection(find(host, "button"), "/threads/t", "t");

  const [, context] = batchInput([
    {
      comment: "Bigger",
      selection: selected,
      imagePaths: [],
      snapshot: { id: "snap_b", capturedAt: "2026-12-10T10:30:00.000Z" },
    },
  ]);

  assert(context?.type === "text");
  assert(context.text.endsWith(JSON.stringify(selected, null, 2)));
  assert.equal(selected.role, "button");
  assert.equal(selected.name, "Send");
  assert.deepEqual(selected.context, ["Thread"]);
  assert.deepEqual(selected.hooks, ["[data-send-button]"]);
  assert.match(context.text, /"role": "button"/);
  assert.match(context.text, /"hooks": \[\s*"\[data-send-button\]"\s*\]/);
  host.remove();
});

test("hooks skip plugin markup, generated ids and noisy state attributes, and stay bounded", () => {
  const attributes = Array.from({ length: 20 }, (_, index) => `data-hook-${index}=""`).join(" ");

  const host = mount(
    `<div id=":r1:" data-self-improvement-dialog=""><div id="«r2»"><span ${attributes} data-state="open" id="a1b2c3d4e5f6">x</span></div></div>`,
  );

  const selected = captureSelection(find(host, "span"), "/", null);
  assert.equal(selected.hooks.length, 12);
  assert(selected.hooks.every((hook) => hook.startsWith("[data-hook-")));
  host.remove();
});

test("extractPromptText reads only user-typed text blocks and trims to 2000 chars", () => {
  assert.equal(
    extractPromptText([
      { type: "text", text: "  Make the header tighter  ", mentions: [] },
      { type: "text", text: "Second line", mentions: [] },
    ]),
    "Make the header tighter  \nSecond line",
  );
  assert.equal(extractPromptText([{ type: "text", text: "   ", mentions: [] }]), "");
  assert.equal(
    extractPromptText([{ type: "text", text: "a".repeat(2500), mentions: [] }]).length,
    2000,
  );
});

test("classifyCustomizerRoute categorizes routes without leaking IDs", () => {
  assert.equal(classifyCustomizerRoute("/"), "home");
  assert.equal(classifyCustomizerRoute("/projects/proj_123"), "home");
  assert.equal(classifyCustomizerRoute("/threads/thr_123"), "thread");
  assert.equal(classifyCustomizerRoute("/projects/proj_123/threads/thr_456"), "thread");
  assert.equal(classifyCustomizerRoute("/settings/general"), "settings");
  assert.equal(classifyCustomizerRoute("/plugins/team-chat/chat"), "team_chat");
  assert.equal(classifyCustomizerRoute("/plugins/canvas/board"), "plugin_panel");
  assert.equal(classifyCustomizerRoute("/plugins"), "plugins");
  assert.equal(classifyCustomizerRoute("/onboarding"), "onboarding");
  assert.equal(classifyCustomizerRoute("/unknown/page"), "other");
});

test("sanitizeElementTag normalizes valid tags and falls back to unknown", () => {
  assert.equal(sanitizeElementTag("BUTTON"), "button");
  assert.equal(sanitizeElementTag("my-card"), "my-card");
  assert.equal(sanitizeElementTag("<bad tag>"), "unknown");
  assert.equal(sanitizeElementTag(""), "unknown");
});

test("batchInput appends a compact snapshot pointer without dumping full snapshot data into prompt context", () => {
  const host = mount('<main aria-label="Thread"><button data-send-button="">Send</button></main>');
  const selected = captureSelection(find(host, "button"), "/threads/t", "t");

  const [header, context] = batchInput([
    {
      comment: "Why is this broken?",
      selection: selected,
      imagePaths: [],
      snapshot: { id: "snap_abc123def456", capturedAt: "2026-12-10T10:30:00.000Z" },
    },
  ]);

  assert(context?.type === "text" && header?.type === "text");
  assert.match(context.text, /UI context 1 \(2026-12-10T10:30:00\.000Z\)/);
  assert.match(context.text, /omnyo self-improvement snapshot snap_abc123def456 --json/);
  assert.match(
    header.text,
    /--section meta\|selection\|element\|ancestors\|subtree\|react\|diagnostics/,
  );
  host.remove();
});

test("batchInput keeps skill and chat mentions aligned across inline images", () => {
  const host = mount("<main><button>Send</button></main>");
  const selected = captureSelection(find(host, "button"), "/threads/t", "t");
  const comment = "/safe [Img1] @thread:thr_release";

  const [before, image, after] = batchInput([
    {
      comment,
      selection: selected,
      imagePaths: ["/screen.png"],
      snapshot: { id: "snap_abc123def456", capturedAt: "2026-12-10T10:30:00.000Z" },
      anchors: [{ start: 6, end: 12, path: "/screen.png", label: "Img1" }],
      mentions: [
        {
          start: 0,
          end: 5,
          resource: {
            kind: "command",
            trigger: "/",
            name: "safe",
            source: "skill",
            origin: "user",
            label: "safe",
            argumentHint: null,
          },
        },
        {
          start: 13,
          end: comment.length,
          resource: {
            kind: "thread",
            threadId: "thr_release",
            projectId: "proj",
            label: "Release",
          },
        },
      ],
    },
  ]);

  assert(before?.type === "text" && after?.type === "text");
  assert.equal(image?.type, "localImage");
  assert.deepEqual(
    before.mentions.map((m) => before.text.slice(m.start, m.end)),
    ["/safe", "[Img1]"],
  );
  assert.deepEqual(
    after.mentions.map((m) => after.text.slice(m.start, m.end)),
    ["@thread:thr_release"],
  );
  host.remove();
});
