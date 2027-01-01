import {
  PERSONAL_PROJECT_ID,
  buildInboxSnapshot,
  projectInboxFamily,
  type InboxEntry,
  type InboxQuestionFacts,
  type InboxWaitFacts,
} from "@omnyo/domain";
import { settingsQuestions } from "./decision-examples";
import type { Chat, Flow } from "./inbox";
import { isApproval, isProposal } from "./request-examples";

export function workspaceId(chat: Pick<Chat, "id">) {
  return `thr_workspace_${chat.id}`;
}

export function projectId(name: string) {
  return name === "No project"
    ? PERSONAL_PROJECT_ID
    : `proj_${name.toLowerCase().replace(/\W+/g, "_")}`;
}

export function activityAt(chat: Chat, start: number) {
  const age = Number.parseInt(chat.time, 10) || 0;

  const minutes = chat.time.endsWith("h")
    ? age * 60
    : chat.time.endsWith("d")
      ? age * 1440
      : age;

  return start - minutes * 60_000 + (chat.flow?.messages.length ?? 0);
}

function waitFor(flow: Flow, threadId: string): InboxWaitFacts {
  return {
    id: "wait_" + threadId,
    threadId,
    kind: flow.request === "manual" ? "report" : "event",
    status: "live",
    forText: flow.summary,
    createdBy: "owner",
    ownerAccepted: true,
    deadline: null,
    nextCheckAt: null,
    checkCount: 0,
    reminderAt: null,
    readiness: "all",
    conditions: [],
    proposalKind: null,
    proposalReceiptId: null,
    questionId: null,
    behindTitle: null,
  };
}

function snapshotEntry(chat: Chat, flow: Flow, start: number): InboxEntry {
  const threadId = workspaceId(chat);
  const at = activityAt(chat, start);
  const { phase, request, summary } = flow;
  const failed = phase === "Failed";
  const required = phase === "Needs you";
  const shelved = !!flow.shelf && !required && !failed;
  const working = phase === "Working" && !shelved;
  const optional = working && request === "optional";

  const cause =
    request === "returned"
      ? "late-result"
      : isProposal(request)
        ? "proposal"
        : null;

  const delegated =
    request === "blocked" && flow.target !== undefined
      ? {
          label: "blocked",
          text: summary,
          threadId: workspaceId({ id: flow.target }),
        }
      : undefined;

  const questions: InboxQuestionFacts[] = [];

  function addQuestion(id: string, label: string) {
    questions.push({
      id,
      revision: 1,
      label,
      permission: request === "permission" || isApproval(request),
      snoozedUntil: null,
    });
  }

  if (optional) addQuestion("screenshots", summary);
  else if (required && !delegated && !cause) {
    if (request === "choices") {
      for (const question of settingsQuestions)
        addQuestion(question.id, question.prompt);
    } else {
      if (flow.nextQuestion) addQuestion("first_" + threadId, summary);
      addQuestion("question_" + threadId, flow.nextQuestion ?? summary);
    }
  }

  return projectInboxFamily({
    rootId: threadId,
    projectId: projectId(chat.project),
    title: chat.title,
    createdAt: at,
    archivedAt: null,
    shelvedAt: shelved ? at : null,
    automationId: flow.bot ? "automation_" + threadId : null,
    chats: [
      {
        threadId,
        title: chat.title,
        isRoot: true,
        delegated,
        running: working,
        working,
        runningLabel: working ? summary : null,
        runningProgress: null,
        waitingLabel: null,
        queuedOwnerWork: !!chat.queue?.length,
        checkingWaitId: null,
        requiredQuestions: required ? questions : [],
        optionalQuestions: optional ? questions : [],
        failure: failed
          ? {
              id: "failure_" + threadId,
              state: "actionable",
              reason: summary,
              retryAt: null,
              decisionDeadline: null,
              attempt: null,
              maxAttempts: null,
              canResume: false,
              outwardEffectRan: request === "failure",
              queuedCount: chat.queue?.length ?? 0,
              scheduledCount: request === "failure" ? 1 : 0,
              incident: null,
            }
          : null,
        hostEpisode: null,
        coverageGap: null,
      },
    ],
    // SAFETY: Model proposal receipts without a pending wait that the app can approve.
    receipts: cause
      ? [
          {
            id: "receipt_" + threadId,
            seq: 1,
            threadId,
            fromTitle: null,
            cause,
            summary,
            waitId: cause === "late-result" ? "wait_" + threadId : null,
            createdAt: at,
          },
        ]
      : [],
    waits: phase === "Waiting" && !shelved ? [waitFor(flow, threadId)] : [],
    waiters: [],
    assessment: {
      ask: request === "prose" ? summary : null,
      recap: summary,
      fresh: true,
      availability: "available",
      reason: summary,
      suggestion: request === "prose",
      archiveReady: false,
      archiveEligible: false,
    },
  });
}

export function inboxSnapshot(threads: readonly Chat[], start: number) {
  return buildInboxSnapshot({
    entries: threads.flatMap((chat) =>
      chat.flow && !chat.archived
        ? [snapshotEntry(chat, chat.flow, start)]
        : [],
    ),
    now: start,
    revision: "workspace",
    lastMove: null,
  });
}
