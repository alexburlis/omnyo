import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { describe, expect, it } from "vitest";
import { viewsFromSnapshot, type ServerView } from "../components/inbox-views";
import {
  cardPresentation,
  currentWorkPresentation,
  serverStatus,
} from "../components/presentation";
import { archiveReadiness } from "../components/readiness";

const reported = {
  status: "done" as const,
  stale: false,
  headline: "Card is live",
  blocker: "Sam unblocks it",
  next: "The agent checks the device",
};

function view(change: Partial<ServerView>): ServerView {
  return {
    view: "inbox",
    state: "finished",
    reason: { kind: "recap", text: "Result verified", threadId: "lead" },
    recap: null,
    archiveReady: false,
    stale: false,
    card: "result",
    primary: "ok",
    ...change,
  };
}

type Work = NonNullable<PluginSidebarThread["experimental_work"]>;

function work(label: Work["primary"]["label"]): Work {
  return {
    revision: "work-1",
    basis: "basis-1",
    primary: { label, reason: { code: "test", text: "Waiting for another chat" } },
    activity: [],
    requiredInput: [],
    optionalInput: [],
    failures: [],
    waits: [],
    nextActors: [],
    assessment: {
      availability: "missing",
      reason: "No completion assessment has been prepared.",
      sourceSeq: null,
      suggestion: "unavailable",
      noSuggestionReason: null,
      waitingOn: null,
      ask: null,
      recap: null,
    },
    postponement: null,
    archive: { eligible: false, recommended: false, reason: "The chat is not finished." },
  };
}

describe("the Glance chip renders the server view", () => {
  it("maps each server state to one chip regardless of legacy view or work label", () => {
    const cases = [
      ["needs-you", "needs-you"],
      ["failed", "failed"],
      ["finished", "open"],
      ["working", "working"],
      ["waiting", "waiting"],
      ["resting", "open"],
      ["archive", "done"],
    ] as const;

    for (const [state, expected] of cases) expect(serverStatus(view({ state }))).toBe(expected);
    expect(
      cardPresentation(reported, undefined, work("waiting"), view({ state: "needs-you" })).status,
    ).toBe("needs-you");
    expect(
      cardPresentation(reported, undefined, work("needs-you"), view({ state: "working" })).status,
    ).toBe("working");
  });

  it("keeps the previous next step with its result when the server reports new work", () => {
    expect(cardPresentation(reported, undefined, null, view({ state: "working" }))).toEqual({
      status: "working",
      headline: "Result verified",
      blocker: null,
      next: null,
      lastReported: { headline: reported.headline, next: reported.next },
    });
  });

  it("keeps the reported next step when the server still shows the same work", () => {
    const current = { ...reported, status: "working" as const };

    const active = view({
      state: "working",
      reason: { kind: "recap", text: "The agent is working.", threadId: "lead" },
    });

    expect(cardPresentation(current, undefined, null, active)).toEqual({
      status: "working",
      headline: current.headline,
      blocker: null,
      next: current.next,
      lastReported: null,
    });
  });

  it.each(["runs", "incident"] as const)(
    "keeps %s group status separate from each chat, including the latest",
    (group) => {
      const member = (threadId: string) => ({
        threadId,
        title: threadId,
        primary: { kind: "resume", targetThreadId: threadId, targetTitle: null } as const,
        causes: [],
        since: 1,
        latch: threadId,
      });

      const entry = {
        threadId: "lead",
        projectId: "omnyo",
        title: "lead",
        shelved: false,
        automationId: null,
        state: "finished" as const,
        reason: { kind: "recap" as const, text: "Other chat needs review", threadId: "other" },
        recap: "Other chat recap",
        archiveReady: false,
        optionalQuestion: null,
        pendingResults: 0,
        view: "inbox" as const,
        card: null,
        waiting: null,
        running: null,
        runs: group === "runs" ? [member("lead"), member("other")] : null,
        incident:
          group === "incident"
            ? {
                key: "k",
                label: "codex usage limit",
                resetAt: null,
                members: [member("lead"), member("other")],
              }
            : null,
        sortAt: 1,
        latch: "l",
      };

      const snapshot: Parameters<typeof viewsFromSnapshot>[0] = {
        revision: "r",
        generatedAt: 1,
        inbox: [entry],
        waiting: [{ ...entry, threadId: "waits", view: "waiting", runs: null, incident: null }],
        running: [],
        shelf: [],
        counts: {
          inbox: 1,
          needsYou: 0,
          questions: 0,
          running: 0,
          waiting: 1,
          onYou: [],
          nextBackAt: null,
        },
        lastMove: null,
      };

      const views = viewsFromSnapshot(snapshot);
      const stale = viewsFromSnapshot(snapshot, true);

      const promoted = viewsFromSnapshot({
        ...snapshot,
        inbox: [{ ...entry, archiveReady: true }],
      });

      const ready = work("ready-to-archive");
      ready.primary.reason.text = "This result was verified";
      const pending = work("open");
      pending.primary.reason = { code: "assessed-open", text: "This result needs a check" };

      for (const id of ["lead", "other"]) {
        const current = views.get(id) ?? null;
        const previous = promoted.get(id) ?? null;
        expect(archiveReadiness("ready", ready, current)).toBe("ready");
        expect(currentWorkPresentation(ready, current).headline).toBe(ready.primary.reason.text);
        expect(archiveReadiness("ready", pending, previous)).toBe("not-ready");
        expect(cardPresentation(reported, undefined, pending, previous)).toMatchObject({
          status: "open",
          headline: pending.primary.reason.text,
        });
        expect(archiveReadiness("ready", null, previous)).toBe("not-ready");
        expect(cardPresentation(reported, undefined, null, previous).status).toBe("unassessed");
        expect(archiveReadiness("ready", ready, stale.get(id) ?? null)).toBe("not-ready");
        expect(current?.recap).toBeNull();
      }

      expect(views.get("waits")?.view).toBe("waiting");
    },
  );
});

it("keeps the failure reason when the reported card says done", () => {
  expect(
    cardPresentation(
      reported,
      undefined,
      work("open"),
      view({
        state: "failed",
        reason: { kind: "failure", text: "The operation failed", threadId: "lead" },
      }),
    ),
  ).toMatchObject({ status: "failed", headline: "The operation failed" });
});

it.each([
  ["assessed-open", "open"],
  ["assessment-stale", "unassessed"],
  ["assessment-missing", "unassessed"],
  ["unverified-work", "unassessed"],
])("shows the current %s reason over a saved done card without an Inbox row", (code, status) => {
  const current = work("open");
  current.primary.reason = { code, text: "The result needs review" };
  const expected = { status, headline: current.primary.reason.text };
  expect(currentWorkPresentation(current, null)).toMatchObject(expected);
  expect(cardPresentation(reported, undefined, current)).toMatchObject(expected);
  expect(archiveReadiness("ready", current, null)).toBe("not-ready");
});

it("keeps a short follow-up question distinct from a status label", () => {
  const current = work("open");
  current.primary.reason = { code: "assessed-ask", text: "Open?" };
  expect(cardPresentation(reported, undefined, current)).toMatchObject({
    status: "open",
    headline: "Open?",
    lastReported: { headline: reported.headline },
  });
});

it("does not promote a stale result or a previous next step for a bare open status", () => {
  const current = work("open");
  current.primary.reason = { code: "assessed-open", text: "Open (reported by the agent)" };
  expect(cardPresentation(reported, undefined, current)).toMatchObject({
    status: "open",
    headline: reported.headline,
    next: null,
    lastReported: null,
  });
  const stale = cardPresentation({ ...reported, stale: true }, undefined, current);
  expect(stale.headline).toBe("Nothing is running in this chat");
  expect(stale.lastReported).toEqual({ headline: reported.headline, next: reported.next });
});

it("vetoes an old Tidy mark when the snapshot is stale or now open", () => {
  const ready = work("ready-to-archive");
  expect(archiveReadiness("ready", ready, view({ archiveReady: true }))).toBe("ready");
  expect(archiveReadiness("ready", ready, view({ archiveReady: true, stale: true }))).toBe(
    "not-ready",
  );
  expect(archiveReadiness("ready", ready, view({}))).toBe("not-ready");
  expect(archiveReadiness("ready", work("waiting"), view({ archiveReady: true }))).toBe(
    "not-ready",
  );
});

it("prefers the current reason over a saved done headline and strips agent-report boilerplate", () => {
  expect(
    cardPresentation(
      reported,
      undefined,
      work("ready-to-archive"),
      view({
        state: "finished",
        reason: {
          kind: "recap",
          text: "Long inbox recap (reported by the agent)",
          threadId: "lead",
        },
      }),
    ),
  ).toMatchObject({ status: "open", headline: "Long inbox recap" });

  expect(
    cardPresentation(
      { ...reported, stale: true },
      undefined,
      work("ready-to-archive"),
      view({
        state: "finished",
        reason: {
          kind: "recap",
          text: "Result verified (reported by the agent)",
          threadId: "lead",
        },
      }),
    ),
  ).toMatchObject({ status: "open", headline: "Result verified" });
});
