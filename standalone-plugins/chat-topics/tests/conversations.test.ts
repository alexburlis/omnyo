import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conversationModel,
  conversationItems,
  type ConversationSpace,
  type ConversationGroup,
} from "../lib/conversations.ts";
import { chat } from "./work-fixtures.ts";
import { entry, question, snapshot, waiting } from "./inbox-fixtures.ts";

const threads = [
  chat("active", "working", { createdAt: 100, originPluginId: "automations" }),
  chat("review", "needs-you", { createdAt: 2, originPluginId: "sentry" }),
  chat("project", "open", { createdAt: 4, isPinned: true }),
  chat("failed", "failed", { createdAt: 5, isUnread: true }),
  chat("history", "open", { createdAt: 6, shelvedAt: 800 }),
  chat("automated", "open", { createdAt: 7 }),
  chat("paused", "waiting", { createdAt: 8 }),
  chat("working", "working", { createdAt: 9 }),
  chat("child", "open", { createdAt: 10, parentThreadId: "project" }),
  chat("hidden", "open", { isHidden: true }),
  chat("archived", "open", { createdAt: 15, isArchived: true }),
  chat("archived bot", "open", { createdAt: 16, isArchived: true, originPluginId: "automations" }),
];

const data = snapshot({
  inbox: [
    entry("project"),
    entry("review", { card: question("ask") }),
    entry("failed", { state: "failed" }),
    entry("automated", { automationId: "automation" }),
  ],
  running: [
    entry("active", { view: "running" }),
    entry("working", { view: "running" }),
    entry("review", { view: "running" }),
  ],
  waiting: [waiting("paused")],
  shelf: [entry("history", { shelved: true })],
});

function list(
  space: ConversationSpace,
  archived = false,
  query = "",
  folded: ReadonlySet<ConversationGroup> = new Set(),
) {
  return conversationItems(
    conversationModel(threads, data, null, archived),
    space,
    new Set(),
    folded,
    query,
    new Map(),
  );
}

test("Chats sort by activity only and searching a child preserves its parent", () => {
  const items = list("agents");
  assert.deepEqual(
    items.map((item) => item.kind === "chat" && item.row.node.thread.id),
    ["working", "paused", "history", "failed", "project"],
  );
  assert.deepEqual(
    list("agents", false, "child").map((item) => item.kind === "chat" && item.row.node.thread.id),
    ["project", "child"],
  );
});

test("Bots includes both sources and archives remain separate", () => {
  const ids = (space: ConversationSpace, archived: boolean) =>
    list(space, archived).map((item) => item.kind === "chat" && item.row.node.thread.id);

  assert.deepEqual(ids("bots", false), ["active", "automated", "review"]);
  assert.deepEqual(ids("bots", true), ["archived bot"]);
  assert.deepEqual(ids("agents", true), ["archived"]);
});

test("Inbox places every chat once and tracks unread independently of action status", () => {
  const rows = list("inbox");
  assert.deepEqual(
    rows.flatMap((r) => (r.kind === "heading" ? [r.group] : [])),
    ["Needs you", "Bots", "Results", "Working", "Waiting", "Shelf"],
  );
  assert.deepEqual(rows[0], {
    kind: "heading",
    group: "Needs you",
    count: 2,
    unread: 1,
    expanded: true,
  });
  const ids = rows.flatMap((r) => (r.kind === "chat" ? [r.row.node.thread.id] : []));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(
    !list("inbox", false, "", new Set(["Working"])).some(
      (r) => r.kind === "chat" && r.row.node.thread.id === "working",
    ),
  );
});

test("Working rows replace summaries with agent steps, regardless of section", () => {
  const running = (id: string, done: number) =>
    entry(id, {
      view: "running",
      card: null,
      recap: "Building the new release",
      running: { label: "Building", progress: { done, total: 4 } },
    });

  const { rows } = conversationModel(
    [
      chat("plan"),
      chat("bot", "open", { originPluginId: "automations" }),
      chat("local", "working"),
    ],
    snapshot({ running: [running("plan", 0), running("bot", 2)] }),
    null,
    false,
  );

  assert.equal(rows.get("plan")?.summary, null);
  assert.deepEqual(rows.get("plan")?.run?.progress, { done: 0, total: 4 });
  assert.equal(rows.get("bot")?.group, "Bots");
  assert.deepEqual(rows.get("bot")?.run?.progress, { done: 2, total: 4 });
  assert.deepEqual(rows.get("local")?.run, { progress: null });
});

test("An answer takes priority over parallel work and archives never show progress", () => {
  const { rows } = conversationModel(threads, data, null, false);
  assert.equal(rows.get("review")?.run, null);
  assert.equal(rows.get("failed")?.run, null);

  const archived = conversationModel(
    [chat("working", "working", { isArchived: true })],
    data,
    null,
    true,
  );

  assert.equal(archived.rows.get("working")?.run, null);
});

test("An answered bot returns to Bots in its original project", () => {
  const answered = snapshot({ running: [entry("review", { view: "running" })] });
  const model = conversationModel(threads, answered, "omnyo", false);
  assert.equal(model.rows.get("review")?.group, "Bots");
  assert.equal(conversationModel(threads, answered, "other", false).rows.size, 0);
});

test("An Inbox with only folded work still contains its heading and count", () => {
  const model = conversationModel([chat("running", "working")], null, null, false);
  const items = conversationItems(model, "inbox", new Set(), new Set(["Working"]), "", new Map());
  assert.deepEqual(items, [
    { kind: "heading", group: "Working", count: 1, unread: 0, expanded: false },
  ]);
});
