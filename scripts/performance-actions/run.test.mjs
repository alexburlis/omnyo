import assert from "node:assert/strict";
import test from "node:test";
import { observeThreadFrame } from "./navigation.mjs";
import { observeSendFrame } from "./plugins.mjs";
import { EventEmitter } from "node:events";
import {
  confirmRemoval,
  createFixtureNavigation,
  groups,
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

test("send frame requires one visible exact message, one Stop and the cleared editor together", () => {
  const text = "Inspect fixture 4";
  const message = { textContent: text, children: [] };
  const stop = {};
  const editor = { textContent: "" };
  const status = { confirmed: true };

  const check = ({
    messages = [message],
    buttons = [stop],
    draft = editor,
    hidden,
  } = {}) => {
    const shell = {
      querySelector: (selector) => {
        assert.equal(selector, '[contenteditable="true"]');

        return draft;
      },
      querySelectorAll: (selector) => {
        if (
          selector ===
          '[data-promptbox-submit-group] button[aria-label="Stop run"]'
        )
          return buttons;
        assert.equal(selector, "[data-message-column] *");

        return messages;
      },
    };

    return observeSendFrame(text, {
      document: {
        querySelector: (selector) => {
          assert.equal(selector, '[data-testid="app-layout-content-shell"]');

          return shell;
        },
      },
      actionVisible: (node) => node !== hidden,
      confirmActionFrame: () => status,
    });
  };

  for (const missing of [
    { messages: [] },
    { buttons: [] },
    { draft: null },
    { messages: [message, message] },
    { buttons: [stop, stop] },
    { messages: [{ ...message, textContent: text + "0" }] },
    { draft: { textContent: " " } },
    { hidden: message },
    { hidden: stop },
  ])
    assert.equal(check(missing), null);

  assert.equal(
    check({ messages: [{ ...message, children: [message] }, message] }),
    status,
  );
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
    confirmActionFrame: () => "confirmed",
  };

  assert.equal(confirmRemoval(selector, page), null);
  current = null;
  assert.equal(confirmRemoval(selector, page), "confirmed");
});

test("opening a chat requires the exact route, readable answer and editor in the same frame", () => {
  const input = { threadPath: "/threads/a", answerText: "last answer" };
  const editor = {};
  const answer = {};

  const observe = ({
    path = input.threadPath,
    text = input.answerText,
    hidden,
    editors = [editor],
  } = {}) => {
    const node = { textContent: text, parentElement: answer };
    const nodes = [node];

    const page = {
      location: { pathname: path },
      NodeFilter: { SHOW_TEXT: 4 },
      document: {
        querySelector: () => ({
          textContent: text,
          querySelectorAll: () => editors,
        }),
        createTreeWalker: () => ({ nextNode: () => nodes.shift() }),
      },
      actionVisible: (element) => element !== hidden,
      confirmActionFrame: () => "confirmed",
    };

    return observeThreadFrame(input, page);
  };

  for (const invalid of [
    { path: "/threads/b" },
    { text: "last answer preview" },
    { hidden: editor },
    { hidden: answer },
    { editors: [] },
  ]) {
    assert.equal(observe(invalid), null);
  }

  assert.equal(observe(), "confirmed");
});
