import assert from "node:assert/strict";
import test from "node:test";
import {
  decisionGroups,
  chooseOption,
  decisionKey,
  deckEntries,
  decisionTarget,
  EMPTY_DRAFT,
  exactQuestions,
  inboxOperation,
  questionCommand,
  questionKey,
} from "../lib/decision-inbox.ts";
import type { ThreadQuestion } from "../lib/questions.ts";
import { card, entry, question, snapshot, waiting } from "./inbox-fixtures.ts";

test("keeps text-only requests answerable outside Needs you", () => {
  const text = entry("text", { state: "blocked", card: question("q", { textOnly: true }) });
  const groups = decisionGroups(snapshot({ inbox: [text] }));
  assert.deepEqual(groups.need, []);
  assert.deepEqual(groups.finished, [text]);
});

test("keeps decisions across projects in server order, including questions during work and owner waits", () => {
  const ask = entry("ask", { card: question("q") });

  const working = entry("working", {
    projectId: "other",
    state: "working",
    card: question("optional", { questionMode: "optional" }),
  });

  const blocked = entry("blocked", { state: "blocked" });
  const failed = entry("failed", { state: "failed" });
  const done = entry("done");
  const ready = entry("ready", { archiveReady: true });
  const report = waiting("report", { group: "on-you" });
  assert.deepEqual(
    decisionGroups(
      snapshot({
        inbox: [ask, failed, ready, working, done, blocked],
        running: [entry("busy", { view: "running" })],
        waiting: [waiting("event"), report],
        shelf: [entry("parked", { shelved: true })],
      }),
    ),
    { need: [ask, working, blocked, report], failed: [failed], finished: [done], ready: [ready] },
  );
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

test("never acts on waiting duplicates, unsafe retries, grouped runs or unverified archive candidates", () => {
  const wait = waiting("a", { waitThreadId: "child", group: "on-you" });
  const item = entry("a", { card: question("q") });

  assert.deepEqual(
    deckEntries(snapshot({ inbox: [item], waiting: [wait] })).map((row) => row.entry),
    [item],
  );
  assert.equal(decisionTarget(wait), "child");

  const unsafe = entry("f", {
    state: "failed",
    card: card(
      { kind: "problem-chooser", targetThreadId: "child", retryAllowed: false },
      { kind: "problem" },
    ),
  });

  assert.equal(inboxOperation({ entry: unsafe, section: "failed" }), null);
  assert.equal(decisionTarget(unsafe), "child");

  const resume = entry("r", {
    state: "failed",
    card: card({ kind: "resume", targetThreadId: "child", targetTitle: null }, { kind: "problem" }),
  });

  assert.deepEqual(inboxOperation({ entry: resume, section: "failed" })?.request, {
    action: "resume",
    threadId: "r",
    targetThreadId: "child",
    latch: resume.latch,
    displayedReceiptIds: ["r1"],
  });
  const ready = entry("done", { card: card({ kind: "archive" }) });
  assert.equal(inboxOperation({ entry: ready, section: "finished" }), null);
  assert.deepEqual(inboxOperation({ entry: ready, section: "ready" })?.request, {
    action: "archive",
    stopRunning: false,
    threadId: "done",
    latch: ready.latch,
    displayedReceiptIds: ["r1"],
  });
  const group = entry("group", { card: card({ kind: "archive" }, { kind: "runs" }) });
  assert.equal(inboxOperation({ entry: group, section: "ready" }), null);
});

test("an optional child question stays visible during work and an omitted answer stays open", () => {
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
