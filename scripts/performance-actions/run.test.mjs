import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { groups, summarize, trackFixtureResponses } from "./run.mjs";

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
