// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PendingInteraction, ThreadQuestion } from "@omnyo/domain";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it } from "vitest";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import {
  commandRow,
  conversationRow,
  questionRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  findCurrentTurnPreDecisionAssistantId,
  markProseDecisionCollapsed,
  resetCollapsedDecisionProseForTests,
  selectCollapsedDecisionProseIds,
} from "./decision-duplicate-prose";

const THREAD_ID = "thr_dup_prose";

function makeQuestionInteraction(createdAt: number): PendingInteraction {
  return {
    id: "pi_q1",
    threadId: THREAD_ID,
    turnId: "turn_1",
    providerId: "claude-code",
    providerThreadId: "prov_1",
    providerRequestId: "req_1",
    status: "pending",
    statusReason: null,
    createdAt,
    resolvedAt: null,
    resolution: null,
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "q1",
          shortLabel: "Choice",
          prompt: "Which strategy?",
          options: [{ value: "a", label: "A", description: "Option A" }],
          allowFreeText: true,
          multiSelect: false,
        },
      ],
    },
  };
}

function makeNativeQuestion(
  mode: "required" | "optional",
  createdAt: number,
): ThreadQuestion {
  return {
    id: "nq_1",
    threadId: THREAD_ID,
    revision: 1,
    state: "open",
    answer: null,
    queuedMessageId: null,
    answeredBy: null,
    createdAt,
    updatedAt: createdAt,
    question: {
      key: null,
      prompt: "Proceed with rollout?",
      context: null,
      shortLabel: "Rollout",
      mode,
      multiSelect: false,
      allowFreeText: true,
      additiveNotes: true,
      delegable: false,
      options: [],
    },
  };
}

afterEach(() => {
  cleanup();
  resetCollapsedDecisionProseForTests();
});

describe("selectCollapsedDecisionProseIds", () => {
  it("collapses assistant prose directly preceding a historical question or approval work row", () => {
    const rows = [
      conversationRow({
        id: "user_1",
        role: "user",
        createdAt: 100,
        text: "Refactor the header",
      }),
      conversationRow({
        id: "asst_pre_q",
        role: "assistant",
        createdAt: 200,
        text: "Here are two options: Option A and Option B.",
      }),
      questionRow({
        id: "work_q1",
        createdAt: 250,
      }),
      conversationRow({
        id: "asst_after_q",
        role: "assistant",
        createdAt: 300,
        text: "Done! I implemented Option A.",
      }),
      conversationRow({
        id: "user_2",
        role: "user",
        createdAt: 400,
        text: "Now push the branch",
      }),
      conversationRow({
        id: "asst_pre_cmd",
        role: "assistant",
        createdAt: 450,
        text: "About to run git push to origin.",
      }),
      commandRow({
        id: "work_cmd",
        createdAt: 500,
        command: "git push origin feat",
        approvalStatus: "waiting_for_approval",
      }),
      conversationRow({
        id: "asst_before_normal_cmd",
        role: "assistant",
        createdAt: 550,
        text: "Running local tests now.",
      }),
      commandRow({
        id: "work_normal_cmd",
        createdAt: 600,
        command: "pnpm test",
        approvalStatus: null,
      }),
    ];

    const collapsed = selectCollapsedDecisionProseIds({ rows });

    expect(collapsed.get("asst_pre_q")).toBe("question");
    expect(collapsed.get("asst_pre_cmd")).toBe("approval");
    expect(collapsed.has("asst_after_q")).toBe(false);
    expect(collapsed.has("asst_before_normal_cmd")).toBe(false);
  });

  it("collapses pre-ask prose for active blocking decisions and required native questions only", () => {
    const rows = [
      conversationRow({
        id: "user_1",
        role: "user",
        createdAt: 100,
        text: "Check options",
      }),
      conversationRow({
        id: "asst_pre",
        role: "assistant",
        createdAt: 200,
        text: "Let me explain both approaches before asking.",
      }),
    ];

    const activeQuestion = selectCollapsedDecisionProseIds({
      rows,
      pendingInteractions: [makeQuestionInteraction(250)],
    });

    expect(activeQuestion.get("asst_pre")).toBe("question");

    const optionalNative = selectCollapsedDecisionProseIds({
      rows,
      nativeQuestions: [makeNativeQuestion("optional", 250)],
    });

    expect(optionalNative.has("asst_pre")).toBe(false);

    const requiredNative = selectCollapsedDecisionProseIds({
      rows,
      nativeQuestions: [makeNativeQuestion("required", 250)],
    });

    expect(requiredNative.get("asst_pre")).toBe("question");
  });

  it("never collapses assistant prose from an earlier turn before the latest user message", () => {
    const rows = [
      conversationRow({
        id: "asst_old",
        role: "assistant",
        createdAt: 100,
        text: "Previous completed turn answer.",
      }),
      conversationRow({
        id: "user_2",
        role: "user",
        createdAt: 200,
        text: "Start a new step",
      }),
    ];

    expect(findCurrentTurnPreDecisionAssistantId(rows, 300)).toBeNull();
    expect(
      selectCollapsedDecisionProseIds({
        rows,
        pendingInteractions: [makeQuestionInteraction(300)],
      }).size,
    ).toBe(0);
  });
});

describe("ThreadTimelineRows duplicate decision prose collapse", () => {
  it("permanently collapses duplicate pre-ask prose with Show raw and Hide raw toggles", () => {
    const rows = [
      conversationRow({
        id: "user_1",
        threadId: THREAD_ID,
        role: "user",
        seq: 1,
        createdAt: 100,
        text: "Which layout should we pick?",
      }),
      conversationRow({
        id: "asst_dup",
        threadId: THREAD_ID,
        role: "assistant",
        seq: 2,
        createdAt: 200,
        text: "UNIQUE_DUPLICATE_PRE_ASK_BODY_TEXT explaining option A and B in full detail.",
      }),
      questionRow({
        id: "work_q1",
        threadId: THREAD_ID,
        seq: 3,
        createdAt: 250,
      }),
    ];

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TooltipProvider>
            <ThreadTimelineRows
              threadId={THREAD_ID}
              timelineRows={rows}
              workspaceRootPath="/repo"
            />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const collapsedNode = document.querySelector<HTMLElement>(
      '[data-collapsed-decision-prose="asst_dup"]',
    );

    expect(collapsedNode?.dataset.collapsedDecisionProseState).toBe(
      "collapsed",
    );
    expect(screen.getByText("Pre-ask context shown in decision")).toBeTruthy();
    expect(collapsedNode?.textContent).toContain(
      "UNIQUE_DUPLICATE_PRE_ASK_BODY_TEXT",
    );

    fireEvent.click(screen.getByRole("button", { name: "Show raw" }));

    expect(
      document.querySelector<HTMLElement>(
        '[data-collapsed-decision-prose="asst_dup"]',
      )?.dataset.collapsedDecisionProseState,
    ).toBe("expanded");
    expect(
      screen.getByText(/UNIQUE_DUPLICATE_PRE_ASK_BODY_TEXT/u),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide raw" }));

    expect(
      document.querySelector<HTMLElement>(
        '[data-collapsed-decision-prose="asst_dup"]',
      )?.dataset.collapsedDecisionProseState,
    ).toBe("collapsed");
  });

  it("auto-expands collapsed prose when navigated via message link search target", () => {
    markProseDecisionCollapsed(THREAD_ID, "asst_absorbed", "prose_ask");

    const rows = [
      conversationRow({
        id: "asst_absorbed",
        threadId: THREAD_ID,
        role: "assistant",
        seq: 4,
        sourceSeqStart: 4,
        sourceSeqEnd: 4,
        createdAt: 200,
        text: "ABSORBED_SEARCHABLE_MESSAGE_CONTENT",
      }),
    ];

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter
          initialEntries={[`/projects/p1/threads/${THREAD_ID}#msg=4`]}
        >
          <TooltipProvider>
            <ThreadTimelineRows
              threadId={THREAD_ID}
              timelineRows={rows}
              workspaceRootPath="/repo"
            />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      document.querySelector<HTMLElement>(
        '[data-collapsed-decision-prose="asst_absorbed"]',
      )?.dataset.collapsedDecisionProseState,
    ).toBe("expanded");
    expect(
      screen.getByText(/ABSORBED_SEARCHABLE_MESSAGE_CONTENT/u),
    ).toBeTruthy();
  });
});
