import assert from "node:assert/strict";
import test from "node:test";
import {
  installActionVisibility,
  observeThreadFrame,
  threadReady,
} from "./visibility.mjs";
import { shortcutRestored } from "./settings.mjs";
import { observeSendFrame } from "./plugins.mjs";
import { EventEmitter } from "node:events";
import {
  confirmRemoval,
  createFixtureNavigation,
  groups,
  installActionTiming,
  summarize,
  trackFixtureResponses,
} from "./run.mjs";

test("drains in-flight RPC bodies before leaving a fixture and rejects unexpected failures", async () => {
  const page = new EventEmitter();
  const origin = "http://127.0.0.1:1234";
  const path = "/api/v1/plugins/glance/rpc/cards.index";

  const errors = [],
    background = {};

  const drain = trackFixtureResponses(page, origin, errors, background);

  const send = (target, method, status, json) => {
    const { promise, resolve } = Promise.withResolvers();

    const request = {
      url: () => origin + target,
      method: () => method,
      response: () => promise,
    };

    page.emit("request", request);

    return () => {
      const response = {
        request: () => request,
        url: request.url,
        status: () => status,
        json,
      };

      page.emit("response", response);
      resolve(response);
    };
  };

  const inactive = () => ({
    ok: false,
    error: 'plugin "glance" is not running (status: stopped)',
  });

  const finish = send(path, "POST", 503, inactive);
  let done = false;

  const waiting = drain().then(() => {
    done = true;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false);
  send(path, "POST", 503, () => {
    throw new Error("lost");
  })();
  finish();
  await waiting;
  assert.deepEqual(background, { [path]: 1 });
  assert.deepEqual(errors, ["Unreadable response " + path]);
  send(path, "POST", 500, inactive)();
  send(path, "GET", 503, inactive)();
  send(path + ".other", "POST", 503, inactive)();
  send(path, "POST", 503, () => ({ ok: false, error: "unexpected" }))();
  await drain();
  assert.deepEqual(
    errors.slice(1).sort(),
    [
      "500 " + path,
      "503 " + path,
      "503 " + path,
      "503 " + path + ".other",
    ].sort(),
  );
});

test("arms a route response only after the previous fixture drains and before navigation", async () => {
  const origin = "http://127.0.0.1:1234";
  const prior = Promise.withResolvers();
  const response = Promise.withResolvers();
  const expected = () => true;
  const calls = [];

  const page = {
    waitForResponse(predicate, options) {
      assert.equal(predicate, expected);
      assert.equal(options.timeout, 10000);
      calls.push("listen");

      return response.promise;
    },
    async goto(url) {
      calls.push(url);
      response.resolve("catalog");
    },
  };

  const go = createFixtureNavigation(page, origin, () => prior.promise);
  await assert.rejects(go("http://127.0.0.1:1235/"), /Non-fixture/);
  const loaded = go(origin + "/plugins", expected);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  prior.resolve();
  assert.equal(await loaded, "catalog");
  await go(origin);
  assert.deepEqual(calls, ["listen", origin + "/plugins", origin]);
});

test("a missing catalog response fails setup only after navigation settles", async () => {
  const origin = "http://127.0.0.1:1234";
  const navigation = Promise.withResolvers();

  const page = {
    waitForResponse: async () => {
      throw new Error("missing catalog");
    },
    goto: () => navigation.promise,
  };

  const go = createFixtureNavigation(page, origin, async () => {});
  let settled = false;

  const pending = assert
    .rejects(
      go(origin + "/plugins", () => true),
      /missing catalog/,
    )
    .then(() => {
      settled = true;
    });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  navigation.resolve();
  await pending;
});

test("a stalled fixture RPC fails validation instead of hanging the entire run", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventEmitter();
  const origin = "http://127.0.0.1:1234";
  const drain = trackFixtureResponses(page, origin, [], {});
  page.emit("request", {
    url: () => origin + "/api/v1/plugins/glance/rpc/cards.index",
    method: () => "POST",
    response: () => new Promise(() => {}),
  });

  const failed = assert.rejects(
    drain(),
    /Fixture response validation timed out/,
  );

  t.mock.timers.tick(10000);
  await failed;
});

const rows = Array.from({ length: 10 }, (_, round) =>
  Object.entries(groups).flatMap(([group, count]) =>
    Array.from({ length: count }, (_, i) => ({
      round,
      group,
      name: group + "-" + i,
      ms: round + 1,
    })),
  ),
).flat();

test("every action must have all samples strictly under 300 ms", () => {
  const report = summarize(rows, 10);
  assert.deepEqual(report.failed, []);
  assert.equal(report.metrics.length, 100);
  assert.deepEqual(report.metrics[0], {
    group: "navigation",
    name: "navigation-0",
    min: 1,
    median: 5.5,
    p90: 9,
    max: 10,
  });

  for (const ms of [300, 300.001, NaN, Infinity, -1, 0]) {
    const miss = summarize([...rows.slice(0, -1), { ...rows.at(-1), ms }], 10);
    assert.deepEqual(miss.failed, ["messages/messages-4"]);
  }
});

test("rejects incomplete or duplicated action data", () => {
  assert.throws(() => summarize([], 0));

  for (const invalid of [
    rows.slice(1),
    [...rows, rows[0]],
    rows.with(0, rows[1]),
    rows.with(0, { ...rows[0], round: 1 }),
    rows.with(0, { ...rows[0], group: "wrong" }),
  ]) {
    assert.ok(summarize(invalid, 10).failed.length);
  }
});

test("dismissal waits for removal even if a closing node is already invisible", () => {
  const selector = '[data-testid="thread-composer-meta"]';
  let current = { hidden: true };

  const page = {
    document: {
      querySelector: (value) => {
        assert.equal(value, selector);

        return current;
      },
    },
    confirmActionFrame: (ready) => (ready() ? "confirmed" : null),
  };

  assert.equal(confirmRemoval(selector, page), null);
  current = null;
  assert.equal(confirmRemoval(selector, page), "confirmed");
});

function rect(left, top, right, bottom) {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

function element(box, parentElement, style = {}) {
  const node = {
    isConnected: true,
    parentElement,
    style: {
      display: "block",
      opacity: 1,
      overflowX: "visible",
      overflowY: "visible",
      ...style,
    },
    clientLeft: 0,
    clientTop: 0,
    clientWidth: box.width,
    clientHeight: box.height,
    getBoundingClientRect: () => box,
    contains(candidate) {
      for (
        let ancestor = candidate;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        if (ancestor === this) return true;
      }

      return false;
    },
    checkVisibility(options) {
      assert.deepEqual(options, {
        opacityProperty: true,
        visibilityProperty: true,
      });

      for (let ancestor = this; ancestor; ancestor = ancestor.parentElement) {
        if (
          ancestor.style.opacity === 0 ||
          ancestor.style.visibility === "hidden"
        )
          return false;
      }

      return true;
    },
  };

  return node;
}

const input = { threadPath: "/threads/a", answerText: "last answer" };

function threadFixture({
  path = input.threadPath,
  text = input.answerText,
  glyphs = [rect(30, 250, 130, 270)],
  editorBox = rect(30, 330, 470, 370),
  footerStyle,
  messageStyle,
  viewportStyle,
  draft = "",
  stopCount = 1,
  messageCount = 1,
  inactive = false,
  unrelatedEditor = false,
  overlay,
} = {}) {
  const root = element(rect(0, 0, 500, 400));

  const viewport = element(rect(10, 40, 490, 400), root, {
    overflowX: "hidden",
    overflowY: "auto",
    ...viewportStyle,
  });

  viewport.scrollHeight = 1200;
  viewport.scrollTop = 840;
  const footer = element(rect(10, 320, 490, 400), viewport, footerStyle);
  const editor = element(editorBox, footer);
  const stop = element(rect(440, 373, 470, 399), footer);
  editor.textContent = draft;
  footer.querySelector = () => (unrelatedEditor ? null : editor);
  footer.querySelectorAll = () => Array(stopCount).fill(stop);

  const column = element(rect(15, 60, 485, 900), viewport, messageStyle);
  column.textContent = text;
  column.closest = () => viewport;
  const message = { textContent: text, parentElement: column };
  const overlayElement = overlay ? element(overlay, root) : null;

  const covers = (box, x, y) =>
    box && box.left <= x && box.right >= x && box.top <= y && box.bottom >= y;

  viewport.closest = () => (inactive ? viewport : null);
  viewport.querySelector = () => footer;
  viewport.querySelectorAll = () => [column];

  const shell = {
    querySelectorAll: (selector) =>
      selector === '[contenteditable="true"]' ? [editor] : [viewport],
  };

  const page = {
    location: { pathname: path },
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      documentElement: root,
      querySelector: () => shell,
      elementFromPoint(x, y) {
        if (covers(overlay, x, y)) return overlayElement;

        if (covers(editorBox, x, y)) return editor;

        return column;
      },
      createTreeWalker: () => {
        const messages = Array(messageCount).fill(message);

        return { nextNode: () => messages.shift() };
      },
      createRange: () => ({
        selectNodeContents() {},
        getClientRects: () => glyphs,
      }),
    },
    getComputedStyle: (node) => node.style,
    confirmActionFrame: (ready) => (ready() ? "confirmed" : null),
    threadReady: (data) => threadReady(data, page),
  };

  installActionVisibility(page);

  return { page, editor, stop, viewport };
}

test("opening a chat requires readable message text above its own visible composer", () => {
  for (const invalid of [
    { path: "/threads/b" },
    { text: "last answer preview" },
    { glyphs: [rect(30, -40, 130, -20)] },
    { glyphs: [rect(30, 25, 130, 45)] },
    { glyphs: [rect(480, 250, 510, 270)] },
    { glyphs: [rect(30, 310, 130, 330)] },
    { glyphs: [rect(30, 330, 130, 350)] },
    { glyphs: [rect(30, 250, 130, 270), rect(30, 320, 130, 340)] },
    { glyphs: [] },
    { messageStyle: { opacity: 0 } },
    { footerStyle: { opacity: 0 } },
    { editorBox: rect(30, 390, 470, 410) },
    { editorBox: rect(30, 430, 470, 470) },
    { inactive: true },
    { unrelatedEditor: true },
    { overlay: rect(100, 243, 145, 275) },
    { overlay: rect(220, 320, 280, 380) },
  ]) {
    assert.equal(
      observeThreadFrame(input, threadFixture(invalid).page),
      null,
      JSON.stringify(invalid),
    );
  }

  const { page, viewport } = threadFixture();
  assert.equal(observeThreadFrame(input, page), "confirmed");
  assert.equal(
    observeThreadFrame({ ...input, latest: true }, page),
    "confirmed",
  );
  viewport.scrollTop -= 5;
  assert.equal(observeThreadFrame({ ...input, latest: true }, page), null);
});

test("send frame requires one readable exact message, a visible Stop and the cleared editor together", () => {
  const text = "Inspect fixture 4";
  const data = { threadPath: input.threadPath, text };

  for (const invalid of [
    { text: text + "0" },
    { draft: " " },
    { messageCount: 0 },
    { messageCount: 2 },
    { stopCount: 0 },
    { stopCount: 2 },
    { glyphs: [rect(30, 330, 130, 350)] },
    { unrelatedEditor: true },
    { editorBox: rect(30, 430, 470, 470) },
  ]) {
    assert.equal(
      observeSendFrame(data, threadFixture({ text, ...invalid }).page),
      null,
      JSON.stringify(invalid),
    );
  }

  const { page, stop } = threadFixture({ text });
  assert.equal(observeSendFrame(data, page), "confirmed");
  stop.style.opacity = 0;
  assert.equal(observeSendFrame(data, page), null);
});

test("visible action markers must intersect the viewport and survive ancestor clipping", () => {
  const { page, viewport } = threadFixture();
  assert.equal(
    page.actionVisible(element(rect(30, 30, 100, 50), viewport)),
    true,
  );
  assert.equal(
    page.actionVisible(element(rect(30, 10, 100, 30), viewport)),
    false,
  );
  assert.equal(
    page.actionVisible(element(rect(30, 410, 100, 440), viewport)),
    false,
  );
  assert.equal(
    page.actionVisible(
      element(rect(30, 80, 100, 110), viewport, { opacity: 0 }),
    ),
    false,
  );
  assert.equal(
    page.actionVisible(
      element(rect(30, 80, 100, 110), viewport, { visibility: "hidden" }),
    ),
    false,
  );
});

test("the confirming animation frame rechecks visibility and uses the actual browser clock", async () => {
  const { page, editor } = threadFixture();
  let frame;
  let now = 100;
  let start;
  Object.assign(page, {
    addEventListener(type, receive) {
      if (type === "pointerdown") start = receive;
    },
    actionStart: null,
    performance: { now: () => now },
    requestAnimationFrame: (receive) => {
      frame = receive;
    },
    setTimeout() {},
    clearTimeout() {},
  });
  installActionTiming(page);
  assert.throws(() => observeThreadFrame(input, page), /Missing browser input/);
  start({ timeStamp: 90 });
  now = 120;
  const transient = observeThreadFrame(input, page);
  editor.style.opacity = 0;
  frame(117);
  assert.equal(await transient, null);

  editor.style.opacity = 1;
  const stable = observeThreadFrame(input, page);
  now = 140;
  frame(135);
  assert.deepEqual(await stable, { inputDelayMs: 10, readyMs: 30, ms: 50 });

  const failed = observeThreadFrame(input, page);
  page.threadReady = () => {
    throw new Error("Cannot verify visibility");
  };

  frame(150);
  await assert.rejects(failed, /Cannot verify visibility/u);
});

test("an absolute menu escapes intermediate overflow but still clips inside its own list", () => {
  const { page, viewport } = threadFixture();

  const prompt = element(rect(20, 320, 480, 390), viewport, {
    overflowY: "hidden",
  });

  const popup = element(rect(20, 120, 480, 315), prompt, {
    position: "absolute",
  });

  popup.offsetParent = viewport;
  const list = element(rect(20, 120, 480, 315), popup, { overflowY: "auto" });
  assert.equal(
    page.actionVisible(element(rect(30, 150, 450, 180), list)),
    true,
  );
  assert.equal(
    page.actionVisible(element(rect(30, 340, 450, 370), list)),
    false,
  );
  popup.offsetParent = prompt;
  assert.equal(
    page.actionVisible(element(rect(30, 150, 450, 180), list)),
    false,
  );
});

test("clearing search must restore an on-screen shortcut absent from the filtered list", () => {
  const { page, viewport } = threadFixture();

  const button = (label, y) => ({
    ...element(rect(30, y, 120, y + 28), viewport),
    getAttribute: () => label,
  });

  const rows = [button("New chat", 100), button("Toggle sidebar", 3794)];
  assert.equal(shortcutRestored(rows, ["New chat"], page), false);
  rows.push(button("Open project", 150));
  assert.equal(shortcutRestored(rows, ["New chat"], page), true);
});
