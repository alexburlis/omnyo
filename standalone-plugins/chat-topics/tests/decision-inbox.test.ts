import assert from "node:assert/strict";
import test from "node:test";
import {
  canArchiveRow,
  canShelveRow,
  canSnoozeRow,
  chooseOption,
  cleanDecisionText,
  decisionCardContent,
  decisionGroups,
  decisionKey,
  deckEntries,
  decisionTarget,
  EMPTY_DRAFT,
  exactQuestions,
  inboxOperation,
  questionCommand,
  questionKey,
} from "../lib/decision-inbox.ts";
import {
  getDecisionSelection,
  resetDecisionSelection,
  selectDecisionThread,
  setDecisionPane,
} from "../lib/decision-selection.ts";
import type { GlanceCard } from "../lib/feed.ts";
import type { ThreadQuestion } from "../lib/questions.ts";
import { card, cause, entry, question, snapshot, waiting } from "./inbox-fixtures.ts";

test("excludes read finished chats and keeps actionable items with project scoping", () => {
  const ask = entry("ask", { card: question("q") });

  const working = entry("working", {
    projectId: "other",
    state: "working",
    card: question("optional", { questionMode: "optional" }),
  });

  const blocked = entry("blocked", { state: "blocked" });
  const failed = entry("failed", { state: "failed" });
  const readDone = entry("read-done", { state: "finished", archiveReady: false });
  const unreadDone = entry("unread-done", { state: "finished", archiveReady: false });

  const explicitAsk = entry("explicit-ask", {
    state: "finished",
    archiveReady: false,
    reason: { kind: "ask", text: "Pick a deploy window", threadId: "explicit-ask" },
  });

  const returned = entry("returned", {
    state: "finished",
    archiveReady: false,
    card: card({ kind: "keep-waiting", waitId: "w1", until: 2_000 }, { kind: "returned" }),
  });

  const proposal = entry("proposal", {
    state: "finished",
    card: card({
      kind: "accept-proposal",
      proposalKind: "watch",
      waitId: "w2",
      checks: ["ci"],
      label: "Watch CI?",
    }),
  });

  const text = entry("text", { state: "blocked", card: question("qt", { textOnly: true }) });
  const ready = entry("ready", { archiveReady: true, card: card({ kind: "archive" }) });
  const report = waiting("report", { group: "on-you" });

  const unreadByThread = new Map([
    ["read-done", false],
    ["unread-done", true],
  ]);

  const data = snapshot({
    inbox: [
      ask,
      failed,
      ready,
      working,
      readDone,
      unreadDone,
      explicitAsk,
      returned,
      proposal,
      blocked,
      text,
    ],
    running: [entry("busy", { view: "running" })],
    waiting: [waiting("event"), report],
    shelf: [entry("parked", { shelved: true })],
  });

  assert.deepEqual(decisionGroups(data, { unreadByThread }), {
    need: [ask, working, proposal, blocked, report],
    failed: [failed],
    finished: [unreadDone, explicitAsk, returned, text],
    ready: [ready],
  });

  assert.deepEqual(decisionGroups(data, { unreadByThread, projectId: "other" }), {
    need: [working],
    failed: [],
    finished: [],
    ready: [],
  });
});

test("uses Glance summaries, filters plumbing boilerplate, and preserves real failure reasons", () => {
  const glance: GlanceCard = {
    threadId: "knock",
    status: "done",
    phase: "done",
    headline: "The reader and compositor can stay. Test scene continuity first.",
    sidebarSummary: "Webtoon reuse plan defined",
    blocker: null,
    next: null,
    facts: [
      { label: "Pilot evidence", value: "16 images / 22 orders", tone: "neutral" },
      { label: "Production", value: "Paused", tone: "neutral" },
      { label: "Next", value: "Continuity test", tone: "info" },
      { label: "Extra", value: "Truncated", tone: "muted" },
    ],
    stale: false,
    unseen: false,
    updatedAt: 10,
  };

  assert.equal(cleanDecisionText("Turn finished", "Chat"), null);
  assert.equal(
    cleanDecisionText("No current completion report verifies the requested outcome.", "Chat"),
    null,
  );
  assert.equal(cleanDecisionText("The agent did not suggest a reply during this turn."), null);
  assert.equal(cleanDecisionText("Finished, not assessed: missing report"), null);
  assert.equal(cleanDecisionText("Goal stopped: judge unavailable: no environment"), null);
  assert.equal(
    cleanDecisionText("Goal stopped: judge unavailable: no environment", "Chat", {
      preserveFailureReason: true,
    }),
    "Goal stopped: judge unavailable: no environment",
  );

  const unread = entry("knock", {
    title: "Knock Twice pilot production",
    recap: "Mapped reusable production tools.",
    card: card(
      { kind: "reply", waiterTitles: [] },
      {
        causes: [
          cause("r1", { summary: "Turn finished" }),
          cause("r2", { summary: "Goal stopped: judge unavailable" }),
        ],
      },
    ),
  });

  const unreadContent = decisionCardContent({ section: "finished", entry: unread }, glance);
  assert.equal(unreadContent.badgeLabel, "Open");
  assert.equal(unreadContent.badgeTone, "unread");
  assert.equal(unreadContent.eyebrow, "Knock Twice pilot production");
  assert.equal(
    unreadContent.headline,
    "The reader and compositor can stay. Test scene continuity first.",
  );
  assert.equal(unreadContent.detail, "Finished the work.");
  assert.equal(unreadContent.facts.length, 3);
  assert.equal(unreadContent.sidebarSubtitle, "Finished the work.");
  assert.deepEqual(unreadContent.extraCauses, []);

  const staleContent = decisionCardContent(
    { section: "finished", entry: unread },
    { ...glance, stale: true },
  );

  assert.equal(staleContent.headline, "Mapped reusable production tools.");
  assert.deepEqual(staleContent.facts, []);

  const failed = entry("broken", {
    title: "Worker check",
    state: "failed",
    card: card(
      { kind: "resume", targetThreadId: "broken", targetTitle: null },
      {
        kind: "problem",
        failure: {
          threadId: "broken",
          reason: "Failed: Goal stopped: judge unavailable: no environment",
          errorCode: "E_PROVIDER",
          queuedCount: 2,
          scheduledCount: 1,
        },
      },
    ),
  });

  const failedContent = decisionCardContent({ section: "failed", entry: failed }, null);
  assert.equal(failedContent.badgeLabel, "Failed");
  assert.equal(failedContent.headline, "Goal stopped: judge unavailable: no environment");
  assert.equal(
    failedContent.codeDetail,
    "E_PROVIDER · 2 queued messages waiting · 1 scheduled message waiting",
  );
  assert.deepEqual(failedContent.extraCauses, []);
});

test("shortens the queue question without rewriting the decision", () => {
  const text = "May I correct the alerts release filter? This affects live alerts.";

  const item = entry("chat", {
    state: "needs-you",
    card: question("q"),
    reason: { kind: "question", text, threadId: "chat" },
  });

  const content = decisionCardContent({ section: "need", entry: item });
  assert.equal(content.sidebarSubtitle, "Correct the alerts release filter?");
  assert.equal(content.detail, text);
});

test("keeps the archive outcome and its reason distinct from a result recap", () => {
  for (const [section, kind, status] of [
    ["ready", "recap", "Ready to archive"],
    ["finished", "recap", "Open"],
    ["finished", "unassessed", "Unassessed"],
  ] as const) {
    const item = entry("chat", {
      archiveReady: section === "ready",
      reason: { kind, text: "Current evidence", threadId: "chat" },
      recap: "Result summary",
    });

    const content = decisionCardContent({ section, entry: item });
    assert.equal(content.badgeLabel, status);
    assert.equal(content.detail, "Current evidence");
    assert.equal(content.sidebarSubtitle, section === "ready" ? null : "Current evidence");
    assert.equal(content.headline, "Result summary");
  }
});

function ask(id: string, threadId: string, revision = 1): ThreadQuestion {
  return {
    id,
    threadId,
    revision,
    createdAt: 1,
    updatedAt: 2,
    state: "open",
    answeredBy: null,
    queuedMessageId: null,
    answer: null,
    question: {
      key: null,
      prompt: "Which export?",
      shortLabel: "Export",
      context: null,
      mode: "required",
      multiSelect: true,
      additiveNotes: true,
      allowFreeText: true,
      delegable: false,
      options: ["csv", "excel"].map((value) => ({
        value,
        label: value,
        description: null,
        preview: null,
        recommended: false,
      })),
    },
  };
}

test("matches only named questions for the actual child and retains only unchanged drafts", () => {
  const host = entry("root", {
    card: question("one", { questionIds: ["one", "two", "foreign"] }),
    reason: { kind: "question", threadId: "child", text: "Export" },
  });

  const one = ask("one", "child");
  const two = ask("two", "child");
  const all = [two, ask("foreign", "root"), one, ask("extra", "child")];
  const open = exactQuestions(host, all);

  assert.deepEqual(open, [one, two]);
  const chosen = chooseOption(one, EMPTY_DRAFT, "csv");

  const drafts = new Map([
    [questionKey(one), { ...chooseOption(one, chosen, "excel"), text: "  Keep both  " }],
  ]);

  assert.equal(questionCommand(open, drafts), null);
  const partial = exactQuestions(host, [one, { ...two, state: "withdrawn" }]);
  assert.deepEqual(questionCommand(partial, drafts), {
    threadId: "child",
    answers: [
      { id: "one", revision: 1, answer: { selected: ["csv", "excel"], freeText: "Keep both" } },
    ],
  });
  const reopened = ask("one", "child", 2);

  assert.notEqual(decisionKey(host, partial), decisionKey(host, [reopened]));
  assert.equal(questionCommand([reopened], drafts), null);
  assert.deepEqual(exactQuestions(host, [ask("other", "child")]), []);
});

test("maps primary triage operations and secondary capability guards accurately", () => {
  const wait = waiting("a", { waitThreadId: "child", group: "on-you" });
  const item = entry("a", { card: question("q") });

  assert.deepEqual(
    deckEntries(snapshot({ inbox: [item], waiting: [wait] })).map((row) => row.entry),
    [item],
  );
  assert.equal(decisionTarget(wait), "child");
  assert.deepEqual(inboxOperation({ entry: wait, section: "need" }), {
    kind: "act",
    label: "It happened",
    request: { action: "happened", threadId: "a", waitId: "wait-1", note: null },
  });

  const unsafe = entry("f", {
    state: "failed",
    card: card(
      { kind: "problem-chooser", targetThreadId: "child", retryAllowed: false },
      { kind: "problem" },
    ),
  });

  assert.equal(inboxOperation({ entry: unsafe, section: "failed" }), null);
  assert.equal(decisionTarget(unsafe), "child");

  const retryable = entry("f2", {
    state: "failed",
    card: card(
      { kind: "problem-chooser", targetThreadId: "child-2", retryAllowed: true },
      { kind: "problem" },
    ),
  });

  assert.deepEqual(inboxOperation({ entry: retryable, section: "failed" }), {
    kind: "retry",
    label: "Retry turn",
    targetThreadId: "child-2",
  });

  const resume = entry("r", {
    state: "failed",
    card: card({ kind: "resume", targetThreadId: "child", targetTitle: null }, { kind: "problem" }),
  });

  const resumeOp = inboxOperation({ entry: resume, section: "failed" });
  assert.equal(resumeOp?.kind, "act");
  assert.equal(resumeOp?.label, "Retry turn");

  if (resumeOp?.kind === "act") {
    assert.deepEqual(resumeOp.request, {
      action: "resume",
      threadId: "r",
      targetThreadId: "child",
      latch: resume.latch,
      displayedReceiptIds: ["r1"],
    });
  }

  const ready = entry("done", { card: card({ kind: "archive" }) });
  assert.equal(inboxOperation({ entry: ready, section: "finished" }), null);
  const archiveOp = inboxOperation({ entry: ready, section: "ready" });
  assert.equal(archiveOp?.kind, "act");
  assert.equal(archiveOp?.label, "Archive");

  if (archiveOp?.kind === "act") {
    assert.deepEqual(archiveOp.request, {
      action: "archive",
      stopRunning: false,
      threadId: "done",
      latch: ready.latch,
      displayedReceiptIds: ["r1"],
    });
  }

  const unread = entry("u", { card: card({ kind: "reply", waiterTitles: [] }) });
  assert.deepEqual(inboxOperation({ entry: unread, section: "finished" }, { isUnread: true }), {
    kind: "mark-read",
    label: "Mark read",
    threadId: "u",
  });
  assert.equal(inboxOperation({ entry: unread, section: "finished" }, { isUnread: false }), null);

  const runs = entry("group", {
    card: card({ kind: "archive-runs", mode: "done", threadIds: ["r1", "r2"] }, { kind: "runs" }),
  });

  const runsOp = inboxOperation({ entry: runs, section: "ready" });
  assert.equal(runsOp?.kind, "act");
  assert.equal(runsOp?.label, "Archive 2 done runs");

  assert.equal(canArchiveRow({ entry: ready, section: "ready" }), true);
  assert.equal(canSnoozeRow({ entry: ready, section: "ready" }), true);
  assert.equal(canShelveRow({ entry: ready, section: "ready" }), true);
  assert.equal(canArchiveRow({ entry: item, section: "need" }), false);
  assert.equal(canSnoozeRow({ entry: resume, section: "failed" }), false);
  assert.equal(canArchiveRow({ entry: runs, section: "ready" }), false);
});

test("keeps an optional child question visible during work and omits unanswered optional answers", () => {
  const child = entry("parent", {
    state: "working",
    card: question("opt", { questionFrom: "Child", questionMode: "optional" }),
    optionalQuestion: { id: "opt", threadId: "child", label: "Export format" },
  });

  const required = ask("required", "child");
  const optional = ask("opt", "child");

  optional.question.mode = "optional";
  assert.deepEqual(decisionGroups(snapshot({ inbox: [child] })).need, [child]);
  assert.deepEqual(exactQuestions(child, [required, optional]), [optional]);
  const drafts = new Map([[questionKey(required), { selected: ["csv"], text: "" }]]);

  assert.equal(questionCommand([optional], drafts), null);
  assert.deepEqual(questionCommand([required, optional], drafts)?.answers, [
    { id: "required", revision: 1, answer: { selected: ["csv"] } },
  ]);
});

test("resets pane to card when selecting a thread in the shared selection store", () => {
  resetDecisionSelection();
  assert.deepEqual(getDecisionSelection(), { selectedId: null, pane: "card", sourceTarget: null });
  setDecisionPane({ kind: "source", target: "thr_1" });
  assert.deepEqual(getDecisionSelection(), {
    selectedId: null,
    pane: "source",
    sourceTarget: "thr_1",
  });
  selectDecisionThread("thr_2");
  assert.deepEqual(getDecisionSelection(), {
    selectedId: "thr_2",
    pane: "card",
    sourceTarget: null,
  });
  setDecisionPane("queue");
  assert.deepEqual(getDecisionSelection(), {
    selectedId: "thr_2",
    pane: "queue",
    sourceTarget: null,
  });
  selectDecisionThread("thr_3");
  assert.deepEqual(getDecisionSelection(), {
    selectedId: "thr_3",
    pane: "card",
    sourceTarget: null,
  });
  resetDecisionSelection();
});
