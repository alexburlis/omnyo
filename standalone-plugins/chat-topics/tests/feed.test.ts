import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { age, createdLabel, rowLine, rowSummary, upcomingDay, upcomingLabel } from "../lib/feed.ts";
import { buildTree, hasOwnActivity, type ChatNode } from "../lib/grouping.ts";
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
  it("shows Queued only while all owned work is queued", () => {
    const queued = {
      id: "job",
      kind: "command",
      phase: "queued",
      label: "Starting command",
      actor: { kind: "agent", id: "one", label: "Command" },
    } as const;

    assert.equal(rowLine(node("working", { activity: [queued] })).verb, "Queued");
    assert.equal(
      rowLine(node("working", { activity: [queued, { ...queued, id: "next", phase: "running" }] }))
        .verb,
      "Working",
    );
  });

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

  it("keeps a parent badge and explanation on its own work summary without child rollups", () => {
    const tree = buildTree([
      chat("root", "ready-to-archive"),
      chat("scope", "needs-you", { parentThreadId: "root", displayTitle: "Release scope" }),
    ]);

    const root = tree.nodes.get("root");
    assert.ok(root);

    assert.equal(root.state, "done");
    assert.deepEqual(rowLine(root), {
      verb: "Ready to archive",
      reason: "Recorded ready-to-archive reason",
    });
    assert.equal(root.own, "done");
    assert.equal(root.children[0]?.thread.id, "scope");
  });

  it("ignores child work and child questions on a shelved parent row", () => {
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
    assert.equal(root.state, "done");
    assert.equal(root.thread.isUnread, true);
    assert.equal(root.thread.work?.postponement, null);
    assert.equal(rowLine(root).verb, "Ready to archive");
    assert.doesNotMatch(rowLine(root).reason ?? "", /Sub-chat/u);
  });

  it("uses the row state and discloses a missing summary", () => {
    for (const [status, verb] of [
      ["active", "Working"],
      ["idle", "Unassessed"],
    ] as const) {
      const [item] = buildTree([
        chat("one", "open", { status, runtimeStatus: status, work: null }),
      ]).roots;

      assert.ok(item);
      assert.deepEqual(rowLine(item), { verb, reason: "Work summary unavailable" });
    }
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
    assert.equal(hasOwnActivity(item.thread), true);
    assert.equal(node("working").state, "run");
  });

  it("keeps a child's optional decision and sibling work off the parent row", () => {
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
    assert.equal(root.state, "idle");
    assert.equal(root.children.length, 2);
    assert.equal(hasOwnActivity(root.thread), false);
    assert.doesNotMatch(rowLine(root).reason ?? "", /Sub-chat/u);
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

  it("keeps the decision first and the full question available", () => {
    const text =
      "Needs you: May I correct the live repeat alerts release filter so we can retry the failed job?";

    const item = node("needs-you", {
      primary: { label: "needs-you", reason: { code: "question", text } },
    });

    assert.equal(rowSummary(item, null), "Correct the live repeat alerts release filter?");
    assert.equal(rowLine(item).reason, text);
  });

  it("removes stacked status labels without stripping action verbs", () => {
    const item = node("open");
    const reason = item.thread.work!.primary.reason;
    reason.text = "Unassessed · Open - Open the release notes";
    assert.equal(rowSummary(item, null), "Open the release notes");
    reason.text = "No completion assessment is available.";
    assert.equal(rowSummary(item, null), null);
    reason.text = "Open · one";
    assert.equal(rowSummary(item, null), null);
    reason.text = "Open — Run the release check on staging before deploying the new candidate";
    assert.equal(rowSummary(item, null), "Run the release check on staging…");
  });

  it("keeps assessment labels out of subtitles and ready rows title-only", () => {
    for (const [label, code, status] of [
      ["open", "assessed-open", "Open"],
      ["open", "assessment-missing", "Unassessed"],
      ["open", "assessment-stale", "Unassessed"],
      ["open", "unverified-work", "Unassessed"],
      ["ready-to-archive", "assessed-complete", "Ready to archive"],
    ] as const) {
      const item = node(label, { primary: { label, reason: { code, text: "Current evidence" } } });
      assert.equal(
        rowSummary(item, "Earlier result"),
        label === "open" ? "Current evidence" : null,
      );
      assert.equal(rowLine(item).verb, status);
    }
  });

  it("uses actionable canonical reasons before a stale card", () => {
    assert.equal(rowSummary(node("needs-you"), "All done"), "Recorded needs-you reason");
    assert.equal(rowSummary(node("blocked"), "All done"), "Recorded blocked reason");
    assert.equal(
      rowSummary(node("waiting"), "Needs you: obsolete question"),
      "Recorded waiting reason",
    );
  });

  it("omits a missing work summary rather than reviving a saved subtitle", () => {
    assert.equal(rowSummary(node("waiting"), "Waiting"), "Recorded waiting reason");
    const item = node("open");
    item.thread.work = null;
    assert.equal(rowSummary(item, "Earlier result"), null);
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
    assert.ok(parent);
    assert.equal(parent.children[0]?.thread.id, "child");
    assert.equal(
      rowLine(parent).verb,
      label === "working" ? "Working" : label === "waiting" ? "Waiting" : "Open",
    );
    assert.doesNotMatch(rowLine(parent).reason ?? "", /failed/iu);
  });
}
