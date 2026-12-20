import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  age,
  createdLabel,
  rowLine,
  rowSummary,
  runningRows,
  upcomingDay,
  upcomingLabel,
} from "../lib/feed.ts";
import { buildTree, hasFamilyActivity, type ChatNode } from "../lib/grouping.ts";
import { chat, work } from "./work-fixtures.ts";

function node(
  label: Parameters<typeof work>[0],
  change: Parameters<typeof work>[1] = {},
): ChatNode {
  const tree = buildTree([chat("one", label, { work: work(label, change) })]);
  const found = tree.nodes.get("one");
  assert.ok(found);

  return found;
}

describe("shared work presentation", () => {
  it("uses the recorded primary label and explanation", () => {
    assert.deepEqual(rowLine(node("blocked")), {
      verb: "Blocked",
      reason: "Recorded blocked reason",
    });
    assert.deepEqual(rowLine(node("waiting")), {
      verb: "Waiting",
      reason: "Recorded waiting reason",
    });
    assert.deepEqual(rowLine(node("ready-to-archive")), {
      verb: "Ready to archive",
      reason: "Recorded ready-to-archive reason",
    });
  });

  it("says what an External chat is awaiting", () => {
    assert.deepEqual(rowLine(node("external")), {
      verb: "Awaiting",
      reason: "App Store review",
    });

    const unnamed = node("external", {
      assessment: { ...work("external").assessment, waitingOn: null },
    });

    assert.deepEqual(rowLine(unnamed), { verb: "Awaiting", reason: "Recorded external reason" });
  });

  it("keeps the family badge and explanation on the same supplied work summary", () => {
    const tree = buildTree([
      chat("root", "ready-to-archive"),
      chat("scope", "needs-you", { parentThreadId: "root", displayTitle: "Release scope" }),
    ]);

    const root = tree.nodes.get("root");
    assert.ok(root);

    assert.equal(root.state, "need");
    assert.deepEqual(rowLine(root), {
      verb: "Needs you",
      reason: "Sub-chat Release scope: Recorded needs-you reason",
    });
    assert.equal(root.own, "done");
  });

  it("retains another child's advancing work alongside the family's required answer", () => {
    const tree = buildTree([
      chat("root", "ready-to-archive", { shelvedAt: 50, isUnread: true }),
      chat("scope", "needs-you", { parentThreadId: "root", displayTitle: "Release scope" }),
      chat("job", "working", {
        parentThreadId: "root",
        displayTitle: "Release job",
        work: work("working", {
          activity: [
            {
              id: "job",
              kind: "plugin",
              phase: "running",
              label: "Installing the release",
              actor: { kind: "agent", id: "producer", label: "Release producer" },
            },
          ],
        }),
      }),
    ]);

    const root = tree.shelf[0];
    assert.ok(root);

    assert.equal(root.own, "done");
    assert.equal(root.state, "need");
    assert.equal(root.thread.isUnread, true);
    assert.equal(root.thread.work?.postponement, null);
    assert.equal(rowLine(root).verb, "Needs you");
    assert.match(rowLine(root).reason ?? "", /Sub-chat Release scope: Recorded needs-you reason/u);
    assert.match(rowLine(root).reason ?? "", /Sub-chat Release job: Installing the release/u);
  });

  it("shows why a summary is unavailable without inventing work from runtime fields", () => {
    const item = node("open");
    item.thread.work = null;
    item.thread.status = "active";
    assert.deepEqual(rowLine(item), { verb: "Open", reason: "Work summary unavailable" });
  });

  it("preserves activity when a required answer takes primary priority", () => {
    const item = node("needs-you", {
      requiredInput: [{ id: "question", kind: "question", label: "Choose scope" }],
      activity: [
        {
          id: "job",
          kind: "plugin",
          label: "Release job running",
          phase: "running",
          actor: { kind: "agent", id: "owner", label: "Release job" },
        },
      ],
    });

    assert.equal(rowLine(item).verb, "Needs you");
    assert.match(rowLine(item).reason ?? "", /Release job running/u);
    assert.equal(item.thread.work?.requiredInput.length, 1);
  });

  it("surfaces an optional decision while retaining working activity and clears after resolution", () => {
    const item = node("working", {
      optionalInput: [
        { id: "optional", kind: "question", label: "Where should personal docs live?" },
      ],
      activity: [
        {
          id: "job",
          kind: "workflow",
          phase: "running",
          label: "Review fixes",
          actor: { kind: "agent", id: null, label: "Fixer" },
        },
      ],
    });

    assert.equal(item.state, "run");
    assert.equal(rowLine(item).verb, "Open decision");
    assert.match(rowLine(item).reason ?? "", /Where should personal docs live\?/u);
    assert.match(rowLine(item).reason ?? "", /Review fixes/u);
    assert.equal(item.thread.work?.primary.label, "working");
    assert.equal(hasFamilyActivity(item), true);
    assert.equal(node("working").state, "run");
  });

  it("retains a child's optional decision without hiding a sibling's work", () => {
    const tree = buildTree([
      chat("root", "open"),
      chat("job", "working", {
        parentThreadId: "root",
        work: work("working", {
          activity: [
            {
              id: "job",
              kind: "workflow",
              phase: "running",
              label: "Review fixes",
              actor: { kind: "agent", id: null, label: "Fixer" },
            },
          ],
        }),
      }),
      chat("choice", "open", {
        parentThreadId: "root",
        displayTitle: "Personal docs",
        work: work("open", {
          optionalInput: [{ id: "q", kind: "question", label: "Choose a docs location" }],
        }),
      }),
    ]);

    const root = tree.roots[0];
    assert.ok(root);
    assert.equal(root.state, "run");
    assert.equal(rowLine(root).verb, "Open decision");
    assert.match(rowLine(root).reason ?? "", /Sub-chat Personal docs: Choose a docs location/u);
    assert.equal(hasFamilyActivity(root), true);
  });

  it("retains a failure explanation when the chat is read", () => {
    const item = node("blocked", {
      failures: [
        {
          code: "dependency-failed",
          text: "The job failed before returning its result",
          sourceId: "job",
        },
      ],
    });

    item.thread.isUnread = true;
    const before = rowLine(item);
    item.thread.isUnread = false;
    assert.deepEqual(rowLine(item), before);
    assert.match(before.reason ?? "", /job failed/u);
  });

  it("keeps grouping independent of unrelated Glance or Tidy state", () => {
    const item = node("open", {
      assessment: {
        availability: "disabled",
        reason: "Predictions disabled",
        ask: null,
        recap: null,
        sourceSeq: null,
        suggestion: "unavailable",
        noSuggestionReason: null,
        waitingOn: null,
      },
    });

    assert.equal(item.own, "idle");
    assert.equal(rowLine(item).verb, "Open");
  });
});

describe("feed dates", () => {
  it("formats age and local creation time without treating either as work status", () => {
    const at = new Date(2026, 9, 28, 10, 15).getTime();
    assert.equal(age(at + 120_000, at), "2m");
    assert.equal(createdLabel(at + 120_000, at), "10:15");
  });

  it("names upcoming times by day so a return reads as when it comes back", () => {
    const now = new Date(2026, 9, 29, 22, 0).getTime();

    assert.equal(upcomingLabel(now, new Date(2026, 9, 29, 23, 30).getTime()), "23:30");
    assert.equal(upcomingLabel(now, new Date(2026, 9, 30, 9, 0).getTime()), "tomorrow 09:00");
    assert.equal(upcomingLabel(now, new Date(2026, 10, 2, 9, 0).getTime()), "Mon 09:00");
    assert.equal(upcomingLabel(now, new Date(2026, 10, 12, 9, 0).getTime()), "12 Nov");
    assert.equal(upcomingDay(now, new Date(2026, 9, 30, 9, 0).getTime()), "tomorrow");
    assert.equal(upcomingDay(now, new Date(2026, 9, 30, 9, 0).getTime() + 2 * 86_400_000), "Sun");
    assert.equal(upcomingDay(now, new Date(2027, 0, 5, 9, 0).getTime()), "5 Jan 2027");
  });
});

describe("sidebar summaries", () => {
  it("shows the reconnect reason instead of an old progress update", () => {
    const text = "Waiting for Build PC to reconnect.";

    const tree = buildTree([
      chat("offline", "waiting", {
        status: "active",
        runtimeStatus: "waiting-for-host",
        host: { id: "host-build", name: "Build PC" },
      }),
    ]);

    const item = tree.nodes.get("offline");
    assert.ok(item);
    assert.equal(rowSummary(item, "Compiling the project"), text);
    assert.equal(rowLine(item).reason, text);
  });

  it("uses a generic machine wait when the name is unavailable", () => {
    const tree = buildTree([
      chat("offline", "waiting", {
        status: "active",
        runtimeStatus: "waiting-for-host",
        host: null,
      }),
    ]);

    const item = tree.nodes.get("offline");
    assert.ok(item);
    assert.equal(rowSummary(item, "Compiling"), "Waiting for the execution machine to reconnect.");
  });

  it("prefers the current Glance summary without replacing the title", () => {
    const item = node("waiting");
    const title = item.thread.displayTitle;
    assert.equal(
      rowSummary(item, "Checking the export on iPhone"),
      "Checking the export on iPhone",
    );
    assert.equal(item.thread.displayTitle, title);
  });

  it("leaves a running chat with only its title", () => {
    assert.equal(rowSummary(node("working"), "Checking the export on iPhone"), null);
    assert.equal(rowSummary(node("working"), null), null);
  });

  it("shows the question on a running chat that asks you", () => {
    const asking = node("working", {
      activity: [
        {
          id: "turn:1",
          kind: "turn",
          phase: "running",
          label: "The agent is working.",
          actor: { kind: "agent", id: null, label: "Agent" },
        },
      ],
      optionalInput: [{ id: "q", kind: "question", label: "Which cleanup should I include?" }],
    });

    assert.equal(
      rowSummary(asking, "Checking the export on iPhone"),
      "Which cleanup should I include?",
    );
  });

  it("cleans markdown and status prefixes and drops boilerplate for need and blocked nodes", () => {
    const needMd = node("needs-you");

    if (needMd.thread.work) {
      needMd.thread.work.primary.reason.text =
        "Needs you: Check [the guide](/Users/alex/guide.md) and `config`";
    }

    assert.equal(rowSummary(needMd, null), "Check the guide and config");

    const blockedPrefix = node("blocked");

    if (blockedPrefix.thread.work) {
      blockedPrefix.thread.work.primary.reason.text = "Blocked: Waiting on release";
    }

    assert.equal(rowSummary(blockedPrefix, null), "Waiting on release");

    const boilerplate = node("needs-you");

    if (boilerplate.thread.work) {
      boilerplate.thread.work.primary.reason.text = "Answer the pending question.";
    }

    assert.equal(rowSummary(boilerplate, "Turn finished"), null);
  });

  it("uses actionable canonical reasons before a stale card", () => {
    assert.equal(rowSummary(node("needs-you"), "All done"), "Recorded needs-you reason");
    assert.equal(rowSummary(node("blocked"), "All done"), "Recorded blocked reason");
    assert.equal(
      rowSummary(node("waiting"), "Needs you: obsolete question"),
      "Recorded waiting reason",
    );
  });

  it("falls back to meaningful reasons and omits placeholders and repeated titles", () => {
    assert.equal(rowSummary(node("waiting"), "Waiting"), "Recorded waiting reason");
    const item = node("open");
    item.thread.work = null;
    assert.equal(rowSummary(item, item.thread.displayTitle), null);
    assert.equal(rowSummary(item, "Work summary unavailable"), null);
    assert.equal(rowSummary(item, null), null);
  });
});

for (const label of ["working", "waiting", "open"] as const) {
  it(`keeps a failed child out of its ${label} parent's status and explanation`, () => {
    const tree = buildTree([
      chat("parent", label),
      chat("child", "failed", {
        parentThreadId: "parent",
        work: work("failed", {
          failures: [{ code: "run-failed", text: "Child provider failed", sourceId: "child" }],
        }),
      }),
    ]);

    const parent = tree.nodes.get("parent");
    const child = tree.nodes.get("child");
    assert.ok(parent);
    assert.ok(child);
    assert.equal(
      rowLine(parent).verb,
      label === "working" ? "Working" : label === "waiting" ? "Waiting" : "Open",
    );
    assert.doesNotMatch(rowLine(parent).reason ?? "", /failed/iu);
    assert.equal(child.state, "failed");
    assert.match(rowLine(child).reason ?? "", /Child provider failed/u);
  });
}

describe("calm Running list", () => {
  it("keeps the five most recently active roots and reports the remaining count", () => {
    const items = [2, 7, 1, 5, 3, 6, 4].map((sortAt) => ({
      id: String(sortAt),
      entry: { sortAt },
    }));

    const result = runningRows(items, 5);
    assert.deepEqual(
      result.rows.map((item) => item.id),
      ["7", "6", "5", "4", "3"],
    );
    assert.equal(result.remaining, 2);
    assert.deepEqual(
      items.map((item) => item.id),
      ["2", "7", "1", "5", "3", "6", "4"],
    );
  });

  it("shows all rows after the session reveal and handles short and empty lists", () => {
    const items = [1, 3, 2].map((sortAt) => ({ entry: { sortAt } }));
    assert.deepEqual(runningRows(items, 5), { rows: [items[1], items[2], items[0]], remaining: 0 });
    assert.deepEqual(runningRows(items, Infinity), {
      rows: [items[1], items[2], items[0]],
      remaining: 0,
    });
    assert.deepEqual(runningRows([], 5), { rows: [], remaining: 0 });
  });

  it("sorts resumed older running chats into top 5 using custom activity timestamp and deterministic id ties", () => {
    const items = [
      { id: "newer-1", entry: { sortAt: 100, threadId: "thr_c" }, activityAt: 100 },
      { id: "newer-2", entry: { sortAt: 200, threadId: "thr_d" }, activityAt: 200 },
      { id: "newer-3", entry: { sortAt: 300, threadId: "thr_e" }, activityAt: 300 },
      { id: "newer-4", entry: { sortAt: 400, threadId: "thr_f" }, activityAt: 400 },
      { id: "tie-b", entry: { sortAt: 500, threadId: "thr_b" }, activityAt: 500 },
      { id: "tie-a", entry: { sortAt: 500, threadId: "thr_a" }, activityAt: 500 },
      { id: "resumed-older", entry: { sortAt: 50, threadId: "thr_old" }, activityAt: 999 },
    ];

    const result = runningRows(items, 5, (item) => item.activityAt);
    assert.deepEqual(
      result.rows.map((item) => item.id),
      ["resumed-older", "tie-a", "tie-b", "newer-4", "newer-3"],
    );
    assert.equal(result.remaining, 2);
  });
});
