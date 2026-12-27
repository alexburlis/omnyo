import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { snapshotPayloadSchema } from "../contract";
import { captureSelection } from "../selection";
import { captureClickSnapshot, captureReactComponentStack } from "../snapshot";

function makeDom(html: string) {
  const dom = new JSDOM(
    `<!doctype html><html class="dark" data-theme="omnyo"><head><title>Omnyo Test</title></head><body class="app-body">${html}</body></html>`,
    {
      url: "https://app.omnyo.link/projects/proj_1/threads/thr_1?tab=chat#bottom",
    },
  );

  Object.assign(globalThis, {
    NodeFilter: dom.window.NodeFilter,
    getComputedStyle: dom.window.getComputedStyle,
    innerWidth: 1600,
    innerHeight: 1200,
  });

  const defaultRect = {
    x: 654,
    y: 934,
    left: 654,
    top: 934,
    right: 1458,
    bottom: 1030,
    width: 804,
    height: 96,
    toJSON() {
      return {};
    },
  };

  for (const element of dom.window.document.querySelectorAll("*")) {
    element.getBoundingClientRect = () => defaultRect;
  }

  return dom;
}

test("privacy markers exclude selected controls, label references, descendants and siblings", () => {
  for (const marker of ["data-private", "data-sensitive", "data-redact-bug-report"]) {
    const dom = makeDom(`
      <button aria-labelledby="label">Public <span ${marker} title="hidden-detail">hidden-text</span></button>
      <section ${marker} id="hidden-sibling"><span id="label">hidden-label</span></section>
    `);

    const target = dom.window.document.querySelector("button");
    const hidden = dom.window.document.getElementById("label");
    assert(target && hidden);
    const selection = captureSelection(target, "/", null);
    assert.equal(selection.name, "Public");
    const snapshot = captureClickSnapshot(target, selection);
    assert.doesNotMatch(JSON.stringify(snapshot), /hidden-(detail|text|sibling|label)/);
    assert.throws(() => captureSelection(hidden, "/", null), /Private selection/);
    assert.throws(() => captureClickSnapshot(hidden, selection), /Private selection/);
  }
});

test("captureClickSnapshot captures attributes with values, computed styles, ancestor layout/scroll chain, subtree, and diagnostics at click time", () => {
  const dom = makeDom(`
    <div data-thread-initial-load="thr_1" style="display: flex; flex-direction: column; overflow: hidden;">
      <div data-testid="route-loading-skeleton" role="status" aria-busy="true" style="display: flex; flex-direction: column; overflow: hidden;">
        <div class="middle-pane" style="display: block; overflow: hidden;">
          <div class="timeline-body">Message 1</div>
        </div>
        <div class="composer-slot">
          <div id="composer-skeleton" data-testid="composer-skeleton" class="h-24 rounded-2xl" style="display: block; height: 96px; overflow-y: hidden;">
            <span>Skeleton inner</span>
          </div>
        </div>
      </div>
    </div>
  `);

  const middlePane = dom.window.document.querySelector(".middle-pane");
  const target = dom.window.document.getElementById("composer-skeleton");
  const routeSkeleton = dom.window.document.querySelector('[data-testid="route-loading-skeleton"]');
  assert(middlePane && target && routeSkeleton);

  Object.defineProperties(routeSkeleton, {
    clientHeight: { value: 800, configurable: true },
    scrollHeight: { value: 2400, configurable: true },
    clientWidth: { value: 804, configurable: true },
    scrollWidth: { value: 804, configurable: true },
  });

  const selection = captureSelection(target, "/projects/proj_1/threads/thr_1", "thr_1");

  const snapshot = captureClickSnapshot(target, selection, {
    recentErrors: [
      {
        kind: "error",
        message: "Sample error",
        source: "app.tsx:10",
        at: "2026-12-10T10:00:00.000Z",
      },
    ],
    longTasks: [{ startTimeMs: 1200, durationMs: 185, name: "self" }],
  });

  assert.doesNotThrow(() => snapshotPayloadSchema.parse(snapshot));
  assert.equal(snapshot.meta.url.pathname, "/projects/proj_1/threads/thr_1");
  assert.equal(snapshot.meta.url.search, "?tab=chat");
  assert.equal(snapshot.meta.url.hash, "#bottom");
  assert.equal(snapshot.meta.document.htmlClasses, "dark");
  assert.equal(snapshot.meta.document.htmlDataAttributes["data-theme"], "omnyo");

  assert.equal(snapshot.element.attributes["data-testid"], "composer-skeleton");
  assert.equal(snapshot.element.computedStyle.display, "block");
  assert.equal(snapshot.element.computedStyle.height, "96px");

  const routeAncestor = snapshot.ancestors.find(
    (ancestor) => ancestor.attributes["data-testid"] === "route-loading-skeleton",
  );

  assert(routeAncestor);
  assert.equal(routeAncestor.attributes["aria-busy"], "true");
  assert.equal(routeAncestor.layout.display, "flex");
  assert.equal(routeAncestor.layout.overflow, "hidden");
  assert.equal(routeAncestor.scroll.scrollHeight, 2400);

  const threadLoadAncestor = snapshot.ancestors.find(
    (ancestor) => ancestor.attributes["data-thread-initial-load"] === "thr_1",
  );

  assert(threadLoadAncestor);

  const clipping = snapshot.diagnostics.scrollContainers.find(
    (entry) => entry.testId === "route-loading-skeleton",
  );

  assert(clipping);
  assert.equal(clipping.isClippingWithoutScroll, true);

  assert.equal(snapshot.diagnostics.recentErrors.length, 1);
  assert.equal(snapshot.diagnostics.longTasks[0]?.durationMs, 185);

  assert.equal(snapshot.subtree.children.length, 1);
  assert.equal(snapshot.subtree.children[0]?.tag, "span");
  assert.equal(snapshot.subtree.children[0]?.text, "Skeleton inner");
});

test("captureClickSnapshot excludes form values, editable text, hidden text, and customizer markup", () => {
  const dom = makeDom(`
    <section id="panel">
      <span>Visible</span>
      <input type="password" value="super-secret-password" aria-label="secret field" placeholder="secret placeholder" />
      <textarea>private-textarea-draft</textarea>
      <div contenteditable="true">private-editor-draft</div>
      <span hidden>secret-hidden-text</span>
      <div data-self-improvement="">customizer-overlay</div>
    </section>
  `);

  const panel = dom.window.document.getElementById("panel");
  assert(panel);
  const selection = captureSelection(panel, "/", null);
  const snapshot = captureClickSnapshot(panel, selection);
  const serialized = JSON.stringify(snapshot);

  assert.match(serialized, /Visible/);
  assert.doesNotMatch(
    serialized,
    /super-secret-password|secret field|secret placeholder|private-textarea-draft|private-editor-draft|secret-hidden-text|customizer-overlay/,
  );
});

test("captureReactComponentStack extracts component names and dev source without reading props or state", () => {
  const dom = makeDom(`<div id="target"></div>`);
  const target = dom.window.document.getElementById("target");
  assert(target);

  function RouteLoadingSkeleton() {}

  function GrantedThreadTimeline() {}

  const MemoWrapper = { displayName: "Memo(LoadingThreadDetailView)" };

  Object.defineProperty(target, "__reactFiber$test123", {
    enumerable: true,
    value: {
      type: "div",
      memoizedProps: { secretToken: "never-leak-this" },
      return: {
        type: RouteLoadingSkeleton,
        _debugSource: { fileName: "route-loading-skeleton.tsx", lineNumber: 78, columnNumber: 9 },
        return: {
          type: GrantedThreadTimeline,
          return: {
            type: MemoWrapper,
            return: null,
          },
        },
      },
    },
  });

  const frames = captureReactComponentStack(target);
  assert.deepEqual(frames, [
    { name: "RouteLoadingSkeleton", source: "route-loading-skeleton.tsx:78:9" },
    { name: "GrantedThreadTimeline" },
    { name: "Memo(LoadingThreadDetailView)" },
  ]);
  assert.doesNotMatch(JSON.stringify(frames), /never-leak-this/);
});

test("large element attributes cannot exceed the click snapshot budget", () => {
  const dom = makeDom("<button>Control</button>");
  const target = dom.window.document.querySelector("button");
  assert(target);

  for (let i = 0; i < 350; i++) target.setAttribute(`data-key-${i}`, "例".repeat(300));
  const snapshot = captureClickSnapshot(target, captureSelection(target, "/", null));
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.selection.name, "Control");
  assert(Buffer.byteLength(JSON.stringify(snapshot)) <= 200_000);
  snapshotPayloadSchema.parse(snapshot);
});
