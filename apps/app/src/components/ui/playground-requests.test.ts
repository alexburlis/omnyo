import {
  inboxEntryAsksWhileWorking,
  inboxEntrySection,
  inboxProposal,
  inboxSnapshotSchema,
  isTriageableNeedsYouEntry,
  selectInboxNeedsYouEntries,
} from "@omnyo/domain";
import type {
  DecisionRequest,
  NonPlanApprovalSubject,
} from "../thread/decision-view/useThreadDecisionRequest";
import type { InboxProposalKind } from "@omnyo/domain";
import {
  requestStates,
  type RequestKind,
} from "../../../.ladle/playground/decision-examples";
import { workspaceExamples } from "../../../.ladle/playground/settings";
import { describe, expect, it } from "vitest";
import {
  advance,
  inboxGroups,
  initialWorkspaceChat,
  visibleRows,
  workspaceChats,
} from "../../../.ladle/playground/inbox";
import {
  inboxSnapshot,
  workspaceId,
} from "../../../.ladle/playground/request-snapshot";

const now = 1_800_000_000_000;

function sample(example: string) {
  return initialWorkspaceChat(workspaceChats(example), example)!;
}

describe("Playground Inbox snapshot", () => {
  it("keeps a selectable sample for every app decision, approval subject and actionable proposal", () => {
    const decisions = {
      question: "choices",
      approval: "permission",
      plan_review: "plan",
      proposal: "proposal",
      prose_ask: "prose",
    } satisfies Record<DecisionRequest["kind"], RequestKind>;

    const subjects = {
      command: "permission",
      file_change: "file",
      permission_grant: "scope",
      tool_use: "tool",
    } satisfies Record<NonPlanApprovalSubject["kind"], RequestKind>;

    const proposals = {
      report: "report",
      watch: "proposal",
      wait: "watch-event",
      "stop-waiting": "stop-waiting",
      shelve: "shelve",
    } satisfies Record<Exclude<InboxProposalKind, "archive">, RequestKind>;

    for (const key of [
      ...Object.values(decisions),
      ...Object.values(subjects),
      ...Object.values(proposals),
    ]) {
      expect(workspaceExamples[key]).toBeTruthy();
      expect(sample(key).flow?.request).toBe(key);
    }

    for (const [key, label] of Object.entries(requestStates)) {
      expect(workspaceExamples).toHaveProperty(key, label);
      expect(sample(key).flow?.stage).toBe(key);
    }

    expect(sample("loading").flow?.stage).toBeUndefined();
  });

  it("counts optional input once while running and clears it on answer", () => {
    const chat = sample("optional");
    const snapshot = inboxSnapshot([chat], now);
    const [entry] = selectInboxNeedsYouEntries(snapshot);
    expect(inboxEntryAsksWhileWorking(entry!)).toBe(true);
    expect(entry?.card?.questionMode).toBe("optional");
    expect(entry?.optionalQuestion?.id).toBe(entry?.card?.questionIds[0]);
    expect(entry?.running).toBeTruthy();
    expect(snapshot.counts).toMatchObject({
      needsYou: 1,
      questions: 1,
      running: 0,
    });

    const answered = advance(
      [chat],
      chat.id,
      { send: "Skip dark mode.", quickReply: true },
      chat.id,
      now,
    );

    const next = inboxSnapshot(answered, now);
    expect(selectInboxNeedsYouEntries(next)).toEqual([]);
    expect(next.running[0]?.threadId).toBe(workspaceId(chat));
    expect(next.counts).toMatchObject({
      needsYou: 0,
      questions: 0,
      running: 1,
    });
  });

  it.each([
    "plan",
    "choices",
    "permission",
    "file",
    "scope",
    "tool",
    "queued",
    "form",
    "external",
    "unsupported",
  ])("counts %s as one blocking conversation", (example) => {
    const chat = sample(example);
    const snapshot = inboxSnapshot([chat], now);
    const [entry] = selectInboxNeedsYouEntries(snapshot);
    expect(entry?.card?.questionMode).toBe("required");
    expect(entry?.card?.questionIds).toHaveLength(
      example === "choices" || example === "queued" ? 2 : 1,
    );
    expect(snapshot.counts).toMatchObject({ needsYou: 1, questions: 1 });
  });

  it.each(["proposal", "watch-event", "report", "shelve", "stop-waiting"])(
    "classifies %s without exposing a live approval action",
    (example) => {
      const snapshot = inboxSnapshot([sample(example)], now);
      const [entry] = selectInboxNeedsYouEntries(snapshot);
      expect(entry?.reason.kind).toBe("decision");
      expect(inboxProposal(entry!)).toBeNull();
      expect(snapshot.counts).toMatchObject({ needsYou: 1, questions: 0 });
    },
  );

  it("distinguishes a returned result, a reply suggestion and a manual wait", () => {
    const manual = sample("manual");

    const snapshot = inboxSnapshot(
      [sample("prose"), manual, sample("returned")],
      now,
    );

    const [returned] = selectInboxNeedsYouEntries(snapshot);
    expect(returned?.card?.kind).toBe("returned");
    expect(returned?.card?.primary.kind).toBe("continue-with-result");
    const prose = snapshot.inbox.find((entry) => entry.reason.kind === "ask")!;
    expect(inboxEntrySection(prose)).toBe("finished");
    expect(snapshot.counts).toMatchObject({
      onYou: [manual.flow!.summary],
      needsYou: 1,
      questions: 0,
      waiting: 1,
    });
  });

  it("points a blocked parent to the child that can answer", () => {
    const rows = workspaceChats("blocked");
    const parent = initialWorkspaceChat(rows, "blocked")!;
    const child = rows.find((row) => row.id === parent.flow?.target)!;

    const entries = selectInboxNeedsYouEntries(
      inboxSnapshot([parent, child], now),
    );

    const blocked = entries.find((entry) => entry.state === "blocked")!;
    expect(blocked.reason.threadId).toBe(workspaceId(child));
    expect(isTriageableNeedsYouEntry(blocked)).toBe(false);
    expect(
      entries.filter(isTriageableNeedsYouEntry).map((entry) => entry.threadId),
    ).toEqual([workspaceId(child)]);
  });

  it("keeps failures actionable without overstating questions or offering an unsafe retry", () => {
    const failed = sample("failure");
    const snapshot = inboxSnapshot([failed, sample("retry")], now);
    const entries = selectInboxNeedsYouEntries(snapshot);
    expect(entries.map(inboxEntrySection)).toEqual(["failed", "failed"]);
    expect(snapshot.counts).toMatchObject({ needsYou: 0, questions: 0 });

    for (const entry of entries) {
      expect(entry.card?.primary).toMatchObject({
        kind: "problem-chooser",
        retryAllowed: entry.threadId !== workspaceId(failed),
      });
    }

    const blocked = entries.find(
      (entry) => entry.threadId === workspaceId(failed),
    );

    expect(blocked?.card?.failure?.queuedCount).toBe(failed.queue?.length);
  });

  it.each(["", "optional", "manual"])(
    "matches the sidebar after adding on-you waits for %s",
    (example) => {
      const rows = workspaceChats(example);
      const snapshot = inboxSnapshotSchema.parse(inboxSnapshot(rows, now));

      const attention = [
        ...selectInboxNeedsYouEntries(snapshot),
        ...snapshot.waiting.filter(
          (entry) => entry.waiting?.group === "on-you",
        ),
      ];

      const sidebar = inboxGroups(visibleRows(rows, "Inbox", false)).find(
        (group) => group.label === "Needs you",
      )!;

      expect(attention.map((entry) => entry.threadId).sort()).toEqual(
        sidebar.rows.map(workspaceId).sort(),
      );
    },
  );
});
