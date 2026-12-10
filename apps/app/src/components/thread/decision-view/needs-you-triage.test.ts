import { describe, expect, it } from "vitest";
import type { InboxEntry } from "@omnyo/domain";
import {
  buildNeedsYouTriagePath,
  isNeedsYouTriageSearch,
  selectNeedsYouTriageQueue,
} from "./needs-you-triage";

function makeEntry(
  id: string,
  state: InboxEntry["state"],
  sortAt: number,
  targetThreadId = id,
): InboxEntry {
  return {
    threadId: id,
    projectId: "proj_1",
    title: `Title ${id}`,
    state,
    shelved: false,
    automationId: null,
    reason: { threadId: targetThreadId, kind: "question", text: "Waiting" },
    recap: null,
    archiveReady: false,
    optionalQuestion: null,
    pendingResults: 0,
    view: "inbox",
    card: null,
    waiting: null,
    running: null,
    runs: null,
    incident: null,
    sortAt,
    latch: `latch_${id}`,
  };
}

describe("needs-you triage helpers", () => {
  it("parses and builds the triage query parameter cleanly", () => {
    const path = buildNeedsYouTriagePath({
      projectId: "proj_1",
      threadId: "thr_abc",
    });

    expect(path).toBe("/projects/proj_1/threads/thr_abc?triage=needs-you");
    expect(isNeedsYouTriageSearch("?triage=needs-you")).toBe(true);
    expect(isNeedsYouTriageSearch("?tab=recent&triage=needs-you")).toBe(true);
    expect(isNeedsYouTriageSearch("?triage=other")).toBe(false);
    expect(isNeedsYouTriageSearch("")).toBe(false);
  });

  it("filters to triageable needs-you and working-ask entries, sorts newest first, and deduplicates target threads", () => {
    const workingAsk: InboxEntry = {
      ...makeEntry("thr_working_ask", "working", 400),
      card: {
        kind: "question",
        causes: [],
        primary: { kind: "answer" },
        actions: ["archive", "wait", "reply", "shelf"],
        questionIds: ["q_opt"],
        questionMode: "optional",
        questionFrom: null,
        snoozedQuestionUntil: null,
        stillOnYou: null,
        notAssessed: null,
        failure: null,
        since: 400,
      },
    };

    const queue = selectNeedsYouTriageQueue([
      makeEntry("thr_old", "needs-you", 100),
      makeEntry("thr_blocked", "blocked", 600),
      makeEntry("thr_failed", "failed", 500),
      workingAsk,
      makeEntry("thr_new", "needs-you", 300),
      makeEntry("thr_dup_parent", "needs-you", 200, "thr_new"),
    ]);

    expect(queue.map((item) => item.threadId)).toEqual([
      "thr_working_ask",
      "thr_new",
      "thr_old",
    ]);
  });
});
