import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { experimental_inboxClassification } from "@omnyo/plugin-sdk";
import { buildTree } from "../lib/grouping.ts";
import {
  buildInboxFeedItems,
  countFeedSections,
  feedItemSection,
  feedStatusRow,
  isHiddenByCoworker,
} from "../lib/inbox-feed-model.ts";
import { orderInboxStatusRows } from "../lib/inbox-layout.ts";
import { OK, card, cause, entry, question, snapshot, waiting } from "./inbox-fixtures.ts";
import { chat } from "./work-fixtures.ts";

describe("inbox-feed-model", () => {
  for (const section of ["finished", "ready"] as const) {
    it(`orders ${section} rows by parent activity even with newer children and grandchildren`, () => {
      const parent = chat("parent", "open", { createdAt: 1_000 });
      const other = chat("other", "open", { createdAt: 2_000 });

      const child = chat("child", "open", {
        parentThreadId: parent.id,
        createdAt: 3_000,
        lastMessageAt: 4_000,
      });

      const nested = chat("nested", "open", {
        parentThreadId: child.id,
        createdAt: 5_000,
        latestAttentionAt: 6_000,
      });

      const threads = [parent, other, child, nested];
      const tree = buildTree(threads);
      const byId = new Map(threads.map((thread) => [thread.id, thread]));
      const archiveReady = section === "ready";
      const otherEntry = entry(other.id, { archiveReady, sortAt: other.createdAt });

      const order = (result = entry(parent.id, { archiveReady })) => {
        const inbox = [result, otherEntry];

        const { roots } = buildInboxFeedItems({
          snapshot: snapshot({ inbox }),
          cards: inbox.map((entry) => ({ entry })),
          tree,
        });

        return orderInboxStatusRows(
          null,
          roots.map((item) => feedStatusRow(item, byId, tree)),
        ).get(section);
      };

      const unchanged = ["inbox:other", "inbox:parent"];
      const promoted = ["inbox:parent", "inbox:other"];

      assert.deepEqual(order(), unchanged);
      byId.set(parent.id, { ...parent, lastMessageAt: other.createdAt });
      assert.deepEqual(order(), unchanged);
      byId.set(parent.id, { ...parent, lastMessageAt: 2_001 });
      assert.deepEqual(order(), promoted);
      byId.set(parent.id, { ...parent, latestAttentionAt: 2_001 });
      assert.deepEqual(order(), promoted);
      byId.set(parent.id, parent);
      assert.deepEqual(order(entry(parent.id, { archiveReady, sortAt: 2_001 })), promoted);
      const result = card(OK, { causes: [cause("report", { threadId: parent.id, at: 2_001 })] });

      assert.deepEqual(order(entry(parent.id, { archiveReady, card: result })), promoted);
    });
  }

  it("keeps Working in creation order across activity updates and breaks ties by chat id", () => {
    const threads = [
      chat("old", "working", { createdAt: 1, lastMessageAt: 900 }),
      chat("b", "working", { createdAt: 2, latestAttentionAt: 800 }),
      chat("a", "working", { createdAt: 2 }),
      chat("new", "working", { createdAt: 3, projectId: "another" }),
    ];

    const tree = buildTree(threads);
    const byId = new Map(threads.map((thread) => [thread.id, thread]));

    const running = ["old", "missing", "b", "a", "new"].map((id, index) =>
      entry(id, { view: "running", card: null, sortAt: 100 - index }),
    );

    const { roots } = buildInboxFeedItems({ snapshot: snapshot({ running }), cards: [], tree });
    const rows = () => roots.map((item) => feedStatusRow(item, byId, tree));
    const order = orderInboxStatusRows(null, rows());

    assert.deepEqual(order.get("run"), [
      "running:new",
      "running:a",
      "running:b",
      "running:old",
      "running:missing",
    ]);

    byId.set("old", chat("old", "working", { createdAt: 1, latestAttentionAt: 999 }));
    assert.equal(orderInboxStatusRows(order, rows()), order);
  });

  it("promotes a handoff predecessor that needs attention to top-level Needs you and matches canonical counts", () => {
    const sourceEntry = entry("thr_source", {
      state: "needs-you",
      shelved: true,
      card: question("q_source"),
      reason: { kind: "question", text: "Restore tool or defer?", threadId: "thr_source" },
    });

    const headEntry = entry("thr_head", {
      view: "running",
      state: "working",
      card: null,
      running: { label: "Working", progress: null },
      reason: { kind: "activity", text: "Working", threadId: "thr_head" },
    });

    const snap = snapshot({ inbox: [sourceEntry], running: [headEntry] });

    const tree = buildTree([
      chat("thr_source", "needs-you", { createdAt: 1, latestAttentionAt: 10, shelvedAt: 2 }),
      chat("thr_mid", "open", {
        originKind: "handoff",
        sourceThreadId: "thr_source",
        createdAt: 3,
      }),
      chat("thr_head", "working", {
        originKind: "handoff",
        sourceThreadId: "thr_mid",
        createdAt: 4,
      }),
    ]);

    const { roots, members } = buildInboxFeedItems({
      snapshot: snap,
      cards: [{ entry: sourceEntry }],
      tree,
    });

    const counts = countFeedSections(roots);

    assert.deepEqual(
      roots.map((item) => [item.entry.threadId, feedItemSection(item)]),
      [
        ["thr_source", "need"],
        ["thr_head", "run"],
      ],
    );
    assert.equal(counts.need, 1);
    assert.equal(counts.run, 1);
    assert.equal(members.has("thr_source"), false);
    assert.deepEqual(
      roots
        .filter((item) => feedItemSection(item) === "need" || feedItemSection(item) === "failed")
        .map((item) => item.entry.threadId),
      experimental_inboxClassification.selectNeedsYouEntries(snap).map((item) => item.threadId),
    );
  });

  it("keeps a quiet superseded handoff predecessor folded under its continuation head", () => {
    const sourceEntry = entry("thr_source", {
      state: "finished",
      reason: { kind: "recap", text: "Continued in thr_head", threadId: "thr_head" },
      card: card({ kind: "your-call" }),
    });

    const headEntry = entry("thr_head", {
      view: "running",
      state: "working",
      card: null,
      running: { label: "Working", progress: null },
      reason: { kind: "activity", text: "Working", threadId: "thr_head" },
    });

    const snap = snapshot({ inbox: [sourceEntry], running: [headEntry] });

    const tree = buildTree([
      chat("thr_source", "open", { createdAt: 1 }),
      chat("thr_head", "working", {
        originKind: "handoff",
        sourceThreadId: "thr_source",
        createdAt: 2,
      }),
    ]);

    const { roots, members } = buildInboxFeedItems({
      snapshot: snap,
      cards: [{ entry: sourceEntry }],
      tree,
    });

    assert.deepEqual(
      roots.map((item) => [item.entry.threadId, feedItemSection(item)]),
      [["thr_head", "run"]],
    );
    assert.equal(members.has("thr_source"), true);
    assert.equal(countFeedSections(roots).finished, 0);
    assert.equal(countFeedSections(roots).run, 1);
  });

  it("keeps an earlier chat’s wait action nested when its continuation has no Inbox entry", () => {
    const source = waiting("source", { group: "on-you", waitId: "report" });

    const tree = buildTree([
      chat("source", "waiting", { createdAt: 1 }),
      chat("head", "working", { originKind: "handoff", sourceThreadId: "source", createdAt: 2 }),
    ]);

    const { roots, members } = buildInboxFeedItems({
      snapshot: snapshot({ waiting: [source] }),
      cards: [],
      tree,
    });

    assert.deepEqual(
      roots.map((item) => item.key),
      ["waiting:head"],
    );
    assert.equal(countFeedSections(roots).waiting, 1);
    assert.deepEqual([...members.keys()], ["source"]);
    assert.equal(members.get("source")?.nested, true);
    assert.equal(members.get("source")?.entry.waiting?.waitId, "report");
  });

  it("surfaces coworker-claimed attention entries while hiding routine coworker activity", () => {
    const claimedNeeds = entry("thr_cw_need", {
      state: "needs-you",
      card: question("q_cw"),
    });

    const claimedFailed = entry("thr_cw_fail", {
      state: "failed",
      card: card(
        { kind: "resume", targetThreadId: "thr_cw_fail", targetTitle: null },
        { kind: "problem" },
      ),
    });

    const claimedBlocked = entry("thr_cw_blk", {
      state: "blocked",
      card: card({ kind: "reply", waiterTitles: [] }, { kind: "problem" }),
    });

    const claimedWorking = entry("thr_cw_run", {
      view: "running",
      state: "working",
      card: null,
    });

    const claimedWaiting = waiting("thr_cw_wait");
    const claimedFinished = entry("thr_cw_done", { state: "finished" });

    const claimedShelf = entry("thr_cw_shelf", {
      view: "resting",
      state: "resting",
      shelved: true,
      card: null,
    });

    const claims = new Set([
      "thr_cw_need",
      "thr_cw_fail",
      "thr_cw_blk",
      "thr_cw_run",
      "thr_cw_wait",
      "thr_cw_done",
      "thr_cw_shelf",
    ]);

    assert.equal(isHiddenByCoworker(claimedNeeds, claims), false);
    assert.equal(isHiddenByCoworker(claimedFailed, claims), false);
    assert.equal(isHiddenByCoworker(claimedBlocked, claims), true);
    assert.equal(isHiddenByCoworker(claimedWorking, claims), true);
    assert.equal(isHiddenByCoworker(claimedWaiting, claims), true);
    assert.equal(isHiddenByCoworker(claimedFinished, claims), true);
    assert.equal(isHiddenByCoworker(claimedShelf, claims), true);

    const snap = snapshot({
      inbox: [claimedNeeds, claimedFailed, claimedBlocked, claimedFinished],
      running: [claimedWorking],
      waiting: [claimedWaiting],
      shelf: [claimedShelf],
    });

    const tree = buildTree([]);

    const { roots } = buildInboxFeedItems({
      snapshot: snap,
      cards: [claimedNeeds, claimedFailed, claimedBlocked, claimedFinished].map((item) => ({
        entry: item,
      })),
      tree,
      coworkerClaims: claims,
    });

    const counts = countFeedSections(roots);

    assert.deepEqual(counts, {
      need: 1,
      failed: 1,
      finished: 0,
      ready: 0,
      run: 0,
      waiting: 0,
      shelf: 0,
    });
    assert.deepEqual(
      roots.map((item) => item.entry.threadId).sort(),
      experimental_inboxClassification
        .selectNeedsYouEntries(snap)
        .map((item) => item.threadId)
        .sort(),
    );
  });

  it("keeps reply-only blockers out of Needs you and counts shelved entries only in Shelf", () => {
    const workingAsk = entry("thr_work_ask", {
      state: "working",
      view: "inbox",
      reason: { kind: "question", text: "Pick one?", threadId: "thr_work_ask" },
      card: question("q_opt", { questionMode: "optional", questionFrom: null }),
    });

    const blocked = entry("thr_blocked", {
      state: "blocked",
      view: "inbox",
      card: card({ kind: "reply", waiterTitles: [] }, { kind: "problem" }),
    });

    const failed = entry("thr_failed", {
      state: "failed",
      view: "inbox",
      card: card(
        { kind: "resume", targetThreadId: "thr_failed", targetTitle: null },
        { kind: "problem" },
      ),
    });

    const shelvedBlocked = entry("thr_shelved_blocked", {
      state: "blocked",
      view: "resting",
      shelved: true,
      card: null,
    });

    const snap = snapshot({
      inbox: [workingAsk, blocked, failed],
      shelf: [shelvedBlocked],
    });

    const { roots } = buildInboxFeedItems({
      snapshot: snap,
      cards: [{ entry: workingAsk }, { entry: blocked }, { entry: failed }],
      tree: buildTree([]),
    });

    const counts = countFeedSections(roots);

    assert.deepEqual(counts, {
      need: 1,
      failed: 1,
      finished: 1,
      ready: 0,
      run: 0,
      waiting: 0,
      shelf: 1,
    });

    const totalCounted = Object.values(counts).reduce((sum, value) => sum + value, 0);
    assert.equal(totalCounted, roots.length);
  });
});
