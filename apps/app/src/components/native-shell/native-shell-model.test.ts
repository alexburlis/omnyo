import { describe, expect, it } from "vitest";
import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { inboxTriage } from "@/components/sidebar/railAttention";
import { railAttentionFixtureThreads } from "@/components/sidebar/rail-attention.fixture";
import { inboxSections, summarizeChats } from "./native-shell-model";

describe("native shell inbox", () => {
  it("lists the same chats the Inbox triage counts", () => {
    const triage = inboxTriage(railAttentionFixtureThreads);

    const counts = Object.fromEntries(
      inboxSections(railAttentionFixtureThreads).map((section) => [
        section.kind,
        section.roots.length,
      ]),
    );

    expect(counts).toEqual({
      needs: triage.needs,
      failed: triage.failed,
      unread: triage.unread,
    });
  });

  it("orders sections needs you, failed, unread and leaves out empty ones", () => {
    expect(
      inboxSections(railAttentionFixtureThreads).map(
        (section) => section.title,
      ),
    ).toEqual(["Needs you", "Failed", "Unread"]);
    expect(inboxSections([])).toEqual([]);
  });

  it("puts the chat that most recently asked for attention first", () => {
    for (const section of inboxSections(railAttentionFixtureThreads)) {
      const times = section.roots.map((root) => root.thread.latestAttentionAt);

      expect(times).toEqual([...times].sort((left, right) => right - left));
    }
  });
});

describe("native shell chat summary", () => {
  const needsYouWithRunningWork = makeThreadListEntry({
    id: "thr_rich",
    work: makeThreadWorkSummary({
      primary: {
        label: "needs-you",
        reason: { code: "fixture", text: "Waiting on a question." },
      },
      requiredInput: [{ id: "q1", label: "Pick one", kind: "question" }],
      activity: [
        {
          id: "a1",
          kind: "agent",
          label: "Background agent",
          phase: "running",
          actor: { kind: "agent", id: null, label: "Agent" },
        },
      ],
    }),
  });

  it("counts a needs-you chat with running work once, as needing you", () => {
    const done = makeThreadListEntry({
      id: "thr_done",
      work: makeThreadWorkSummary({
        primary: { label: "open", reason: { code: "fixture", text: "Done." } },
      }),
    });

    expect(summarizeChats([needsYouWithRunningWork, done])).toEqual({
      needs: 1,
      running: 0,
    });
  });

  it("counts visible active chats by their primary work status", () => {
    const running = makeThreadListEntry({
      id: "thr_running",
      work: makeThreadWorkSummary({
        primary: {
          label: "working",
          reason: { code: "fixture", text: "Working." },
        },
      }),
    });

    expect(summarizeChats([needsYouWithRunningWork, running])).toEqual({
      needs: 1,
      running: 1,
    });
  });

  it("leaves out hidden, shelved and archived chats", () => {
    const base = needsYouWithRunningWork;

    expect(
      summarizeChats([
        { ...base, id: "a", visibility: "hidden" },
        { ...base, id: "b", archivedAt: 5 },
        { ...base, id: "c", shelvedAt: 5 },
      ]),
    ).toEqual({ needs: 0, running: 0 });
  });
});
