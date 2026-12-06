import assert from "node:assert/strict";
import { test } from "vitest";
import {
  buildLinkGraph,
  traceLinks,
  type LinkTrace,
  type LinkWait,
} from "./callback-links";

const wait = (
  threadId: string,
  sourceThreadId: string | null,
  sourceState: LinkWait["sourceState"] = "working",
): LinkWait => ({
  threadId,
  sourceThreadId,
  sourceState,
  reason: `${threadId} needs ${sourceThreadId}`,
});

const shape = (trace: LinkTrace | null) =>
  Object.fromEntries(
    [...(trace?.nodes ?? [])].map(([id, node]) => [
      id,
      `${node.relation}:${node.depth}`,
    ]),
  );

test("links every chat on either end of a verified wait", () => {
  const graph = buildLinkGraph([
    wait("thr_a", "thr_b"),
    wait("thr_b", "thr_c"),
    wait("thr_x", "thr_y"),
  ]);

  assert.deepEqual([...graph.linked].sort(), [
    "thr_a",
    "thr_b",
    "thr_c",
    "thr_x",
    "thr_y",
  ]);
  assert.equal(graph.linked.has("thr_unrelated"), false);
});

test("unverified legacy waits and self edges are not links", () => {
  const graph = buildLinkGraph([
    wait("thr_a", null, "unverified"),
    wait("thr_b", "thr_b"),
  ]);

  assert.equal(graph.linked.size, 0);
});

test("blocked sources are marked on their edge", () => {
  const graph = buildLinkGraph([
    wait("thr_a", "thr_b", "needs-input"),
    wait("thr_c", "thr_d", "waiting"),
  ]);

  assert.equal(graph.sourcesOf.get("thr_a")?.[0]?.blocked, true);
  assert.equal(graph.sourcesOf.get("thr_c")?.[0]?.blocked, false);
});

test("a chat waiting on several chats keeps every source", () => {
  const graph = buildLinkGraph([
    wait("thr_parent", "thr_one"),
    wait("thr_parent", "thr_two"),
    wait("thr_parent", "thr_two"),
    wait("thr_parent", "thr_three", "error"),
  ]);

  assert.deepEqual(
    graph.sourcesOf.get("thr_parent")?.map((edge) => edge.source),
    ["thr_one", "thr_two", "thr_three"],
  );
  assert.deepEqual(shape(traceLinks(graph, "thr_parent")), {
    thr_parent: "self:0",
    thr_one: "upstream:1",
    thr_two: "upstream:1",
    thr_three: "upstream:1",
  });
  assert.deepEqual(shape(traceLinks(graph, "thr_two")), {
    thr_two: "self:0",
    thr_parent: "downstream:1",
  });
});

test("trace follows the whole upstream chain and every downstream waiter, not siblings", () => {
  const graph = buildLinkGraph([
    wait("thr_a", "thr_b"),
    wait("thr_b", "thr_c"),
    wait("thr_sibling", "thr_c"),
    wait("thr_z", "thr_a"),
  ]);

  const trace = traceLinks(graph, "thr_a");
  assert.deepEqual(shape(trace), {
    thr_a: "self:0",
    thr_b: "upstream:1",
    thr_c: "upstream:2",
    thr_z: "downstream:1",
  });
  assert.deepEqual(
    trace?.edges.map((edge) => `${edge.consumer}->${edge.source}`),
    ["thr_a->thr_b", "thr_b->thr_c", "thr_z->thr_a"],
  );
  assert.equal(trace?.nodes.get("thr_c")?.via?.consumer, "thr_b");
});

test("a source sees everyone waiting on it", () => {
  const graph = buildLinkGraph([
    wait("thr_a", "thr_s"),
    wait("thr_b", "thr_s"),
    wait("thr_c", "thr_a"),
  ]);

  const trace = traceLinks(graph, "thr_s");
  assert.deepEqual(
    [...(trace?.nodes.keys() ?? [])],
    ["thr_s", "thr_a", "thr_b", "thr_c"],
  );
  assert.equal(trace?.nodes.get("thr_c")?.depth, 2);
  assert.equal(traceLinks(graph, "thr_none"), null);
});

test("a cycle ends the walk instead of looping", () => {
  const graph = buildLinkGraph([
    wait("thr_a", "thr_b"),
    wait("thr_b", "thr_a"),
  ]);

  assert.deepEqual(shape(traceLinks(graph, "thr_a")), {
    thr_a: "self:0",
    thr_b: "upstream:1",
  });
});
