import {
  linkQuestions,
  questionOrigin,
  updateLinkedRevision,
} from "./question-links.js";
import { checkWorkAttempt } from "../threads/work-assignments.js";
import {
  workerQuestionAccess,
  visibleQuestion,
  questionId,
  type QuestionAuthority,
} from "./bot-worker-questions.js";
import { and, eq, inArray } from "drizzle-orm";
import {
  createQueuedThreadMessageInTransaction,
  type DbQueryConnection,
  isPrivateBotThread,
  getQueuedThreadMessage,
  getThread,
  listThreadQuestions,
  listThreadCallbacks,
  threadQuestions,
  toThreadQuestion,
} from "@omnyo/db";
import {
  INBOX_FOR_TEXT_MAX,
  threadQuestionInputSchema,
  threadQuestionAnswerSchema,
  threadQuestionAnsweredBySchema,
  type ChatRequestHandle,
  type ChatRequestResponse,
  type Thread,
  type ThreadAttentionResult,
  type ThreadQuestionAnswer,
  type ThreadQuestionAnsweredBy,
  type ThreadQuestion,
} from "@omnyo/domain";
import type {
  AttentionCommand,
  ChatRequestCommand,
} from "@omnyo/server-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import { interactiveOnlyProviderError } from "../threads/interactive-only-provider.js";
import { buildExecutionOptions } from "../threads/thread-commands.js";
import { sendQueuedMessageNow } from "../threads/queued-messages.js";
import { acknowledgeOwnerMessage, writeReceipt } from "../inbox/engine.js";
import { getWait, updateWait } from "../inbox/store.js";
import {
  dispatchWake,
  refreshExplicitWaits,
  registerWait,
} from "../inbox/waits.js";
import {
  attachChatRequest,
  createChatRequest,
  inboundChatRequests,
  requireChatSource,
  storeChatReply,
} from "../inbox/chat-requests.js";
import { canYield } from "../inbox/yield-boundary.js";
import { acceptThreadSendRequest } from "../threads/thread-send-request.js";
import {
  assertValidObsoleteWhenKeys,
  hasMetObsoleteWhenKey,
  notifyThreadAttentionChanged,
} from "./question-obsolescence.js";
import { queueChildThreadQuestion } from "../threads/child-thread-notifications.js";
import { resolveQuestionOwnerThread } from "../threads/thread-parent.js";
import { messageSourceNotice } from "../threads/message-source.js";
import type { InboxActor } from "../inbox/actor.js";

export { notifyThreadAttentionChanged };

function conflict(message: string): never {
  throw new ApiError(409, "invalid_request", message);
}

function ownerOnly(message: string): never {
  throw new ApiError(403, "owner_only", message);
}

interface QuestionDelegation {
  ruleId: string;
  reason: string;
}

function answeringIdentity(
  actor: InboxActor,
  delegation: QuestionDelegation | undefined,
): ThreadQuestionAnsweredBy {
  if (actor.kind !== "plugin" && delegation !== undefined)
    throw new ApiError(
      400,
      "invalid_request",
      "Only a plugin answering under a delegation rule supplies delegation",
    );

  if (actor.kind === "plugin" && delegation === undefined)
    throw new ApiError(
      400,
      "invalid_request",
      "A plugin answer must name the delegation rule and reason",
    );

  const parsed = threadQuestionAnsweredBySchema.safeParse(
    actor.kind === "plugin"
      ? {
          kind: "plugin",
          pluginId: actor.pluginId,
          ruleId: delegation?.ruleId,
          reason: delegation?.reason,
        }
      : actor.kind === "automation"
        ? { kind: "automation", automationId: actor.automationId }
        : actor,
  );

  if (!parsed.success)
    throw new ApiError(400, "invalid_request", "Unrecognized answering caller");

  return parsed.data;
}

export function threadAttentionSnapshot(
  deps: Pick<AppDeps, "db" | "hub" | "workerQuestions">,
  ownerUserId?: string,
  privateAccess = false,
) {
  const visible = ({ threadId }: { threadId: string }) => {
    const binding = deps.workerQuestions?.binding(threadId);

    return binding
      ? privateAccess && binding.current
      : privateAccess || !isPrivateBotThread(deps.db, threadId);
  };

  return {
    questions: listThreadQuestions(
      deps.db,
      undefined,
      false,
      ownerUserId,
    ).filter(
      (q) =>
        visible(q) && visibleQuestion(deps.workerQuestions, q.threadId, q.id),
    ),
    callbacks: listThreadCallbacks(deps.db, undefined, ownerUserId).filter(
      visible,
    ),
  };
}

export async function executeChatRequest(
  deps: AppDeps,
  caller: Thread,
  command: ChatRequestCommand,
): Promise<ChatRequestResponse> {
  const threadId = caller.id;

  if (command.action === "inbound")
    return inboundChatRequests(deps.db, threadId);

  if (command.action === "reply") {
    const stored = deps.db.transaction(
      (tx) => storeChatReply(tx, threadId, command),
      { behavior: "immediate" },
    );

    if (stored) await refreshExplicitWaits(deps, command.threadId);

    return { kind: "stored" };
  }

  if (!canYield(deps.db, caller.providerId))
    conflict("This provider cannot create a chat request.");

  const source = requireChatSource(deps.db, threadId, command.sourceThreadId);

  if (deps.workerQuestions?.binding(source.id))
    throw new ApiError(404, "invalid_request", "Chat request unavailable.");

  if (deps.providerRegistry.isInteractiveOnly(source.providerId))
    throw interactiveOnlyProviderError(deps, source.providerId);

  if (command.action === "attach") {
    const handle = deps.db.transaction(
      (tx) => attachChatRequest(tx, threadId, command),
      { behavior: "immediate" },
    );

    return { kind: "requested", handle };
  }

  let handle: ChatRequestHandle | undefined;

  await acceptThreadSendRequest(deps, {
    thread: source,
    actor: { kind: "thread", threadId },
    payload: {
      input: [{ type: "text", text: command.text, mentions: [] }],
      senderThreadId: threadId,
      mode: "auto",
    },
    beforeRequestAppend: (tx, producerRequestId) => {
      handle = createChatRequest(tx, {
        threadId,
        sourceThreadId: source.id,
        producerRequestId,
      });
    },
  });

  if (!handle) conflict("The chat request was not admitted.");

  return { kind: "requested", handle };
}

async function prepareQuestions(
  deps: AppDeps,
  threadId: string,
  questions: Extract<AttentionCommand, { action: "open" }>["questions"],
) {
  const inputs = questions.map((question) =>
    threadQuestionInputSchema.parse(question),
  );

  for (const input of inputs) {
    assertValidObsoleteWhenKeys(deps.db, input.obsoleteWhen);
  }

  const preRetired = await Promise.all(
    inputs.map((input) =>
      hasMetObsoleteWhenKey(deps, { threadId, keys: input.obsoleteWhen }),
    ),
  );

  return { inputs, preRetired };
}

export async function executeAttentionCommand(
  deps: AppDeps,
  threadId: string,
  command: AttentionCommand,
  actor: InboxActor,
  authority?: QuestionAuthority,
  checkLink?: (db: DbQueryConnection) => void,
): Promise<ThreadAttentionResult> {
  const thread = getThread(deps.db, threadId);

  if (!thread || thread.deletedAt !== null)
    throw new ApiError(404, "invalid_request", "Chat not found");

  const worker = workerQuestionAccess(
    deps.workerQuestions,
    threadId,
    command,
    actor,
    authority,
  );

  const resolvedQuestionViews = (questions: readonly ThreadQuestion[]) => {
    if (!worker?.owner.confirmDelivery) return [...questions];
    const ids = new Set(questions.map((q) => q.id));

    return listThreadQuestions(deps.db, threadId, true).filter((q) =>
      ids.has(q.id),
    );
  };

  const protectedThread = isPrivateBotThread(deps.db, threadId);

  const checkOwner = () => {
    if (
      protectedThread &&
      (actor.kind !== "owner" ||
        authority?.kind !== "interactive" ||
        !authority.verified())
    )
      ownerOnly("Confirm with the owner in Omnyo.");
  };

  if (protectedThread) {
    const origin =
      authority?.kind === "native" &&
      authority.invokingThreadId === threadId &&
      actor.kind === "thread" &&
      actor.threadId === threadId;

    if (
      command.action === "answer" ||
      command.action === "answers" ||
      command.action === "skip" ||
      !origin
    )
      checkOwner();

    if (
      (command.action === "open" &&
        command.questions.some((q) => q.delegable)) ||
      (command.action === "update" && command.question.delegable)
    )
      ownerOnly("Private questions cannot be delegated.");
  }

  if (thread.archivedAt !== null)
    conflict("Questions and callbacks belong to a visible, unarchived chat");

  if (command.action === "open") {
    const ownerThread =
      worker || protectedThread
        ? null
        : resolveQuestionOwnerThread(deps, thread);

    if (ownerThread !== null) {
      const { inputs, preRetired } = await prepareQuestions(
        deps,
        threadId,
        command.questions,
      );

      const questions = inputs.filter((_, index) => !preRetired[index]);

      if (
        questions.length > 0 &&
        !(await queueChildThreadQuestion(deps, {
          childThread: thread,
          parentThreadId: ownerThread.id,
          questions,
        }))
      )
        conflict(
          "The chat this one reports to is no longer available; ask the question again",
        );

      return {
        questions: [],
        callbacks: listThreadCallbacks(deps.db, threadId),
        cleared: false,
        callbackMarker: null,
        routedToThreadId: questions.length > 0 ? ownerThread.id : null,
      };
    }

    if (!worker && !protectedThread && thread.launchedByThreadId !== null) {
      conflict(
        "The parent chat is unavailable. Report the blocker in your final response and end the turn without asking the owner.",
      );
    }
  }

  if (thread.visibility === "hidden")
    conflict("Questions and callbacks belong to a visible, unarchived chat");
  let cleared = false;
  let callbackMarker: string | null = null;
  let changedQuestions = listThreadQuestions(deps.db, threadId);
  let delivery: ThreadQuestion | null = null;

  if (command.action === "open") {
    const source =
      !worker &&
      !protectedThread &&
      actor.kind === "thread" &&
      actor.threadId === threadId
        ? questionOrigin(deps.db, threadId)
        : null;

    const { inputs, preRetired } = await prepareQuestions(
      deps,
      threadId,
      command.questions,
    );

    changedQuestions = deps.db.transaction(
      (tx) => {
        worker?.check();

        const open = tx
          .select()
          .from(threadQuestions)
          .where(
            and(
              eq(threadQuestions.threadId, threadId),
              eq(threadQuestions.state, "open"),
            ),
          )
          .all();

        const newOpenCount = preRetired.filter((retired) => !retired).length;

        if (open.length + newOpenCount > 20)
          conflict("At most 20 questions may be open in a chat");

        const keys = new Set(
          open.flatMap((row) => (row.key === null ? [] : [row.key])),
        );

        inputs.forEach((input, index) => {
          if (preRetired[index]) return;

          if (input.key !== null && keys.has(input.key))
            conflict(`Question key ${input.key} is already open`);

          if (input.key !== null) keys.add(input.key);
        });

        const now = Date.now();

        const required = inputs.find(
          (question, index) =>
            !preRetired[index] && question.mode === "required",
        );

        if (required !== undefined)
          writeReceipt(tx, {
            threadId,
            cause: "question",
            summary: required.prompt,
            outcomeRef: null,
            waitId: null,
            coveredInputIds: [],
            now,
          });

        const inserted = inputs.map((question, index) =>
          toThreadQuestion(
            tx
              .insert(threadQuestions)
              .values({
                id: questionId(threadId, worker?.fence),
                workBinding: checkWorkAttempt(deps.db, threadId, tx),
                threadId,
                revision: 1,
                question: JSON.stringify(question),
                mode: question.mode,
                key: question.key,
                state: preRetired[index] ? "withdrawn" : "open",
                answer: null,
                queuedMessageId: null,
                createdAt: now,
                updatedAt: now,
              })
              .returning()
              .get(),
          ),
        );

        if (source) {
          const current = questionOrigin(tx, threadId);

          if (
            current?.requestId === source.requestId &&
            current.sourceThreadId === source.sourceThreadId
          )
            linkQuestions(
              tx,
              threadId,
              source,
              inserted
                .filter((q) => q.state === "open")
                .map((q) => ({
                  kind: "native",
                  questionId: q.id,
                  revision: q.revision,
                })),
            );
        }

        return inserted;
      },
      { behavior: "immediate" },
    );
  } else if (command.action === "wait") {
    const targetThread = getThread(deps.db, threadId);

    if (
      targetThread !== null &&
      deps.providerRegistry.isInteractiveOnly(targetThread.providerId)
    ) {
      throw interactiveOnlyProviderError(
        deps,
        targetThread.providerId,
        "cannot register callback waits",
      );
    }

    const now = Date.now();

    const registered = registerWait(
      deps.db,
      {
        threadId,
        key: `callback:${command.sourceThreadId}`,
        forText: command.reason.slice(0, INBOX_FOR_TEXT_MAX),
        chats: [command.sourceThreadId],
        events: [],
        check: null,
        report: null,
        readiness: "all",
        by: null,
        resume: null,
        after: null,
      },
      { kind: "thread", threadId },
      now,
    );

    callbackMarker = registered.wait.marker;

    if (registered.readyNow)
      await dispatchWake(deps, {
        waitId: registered.wait.id,
        phase: "resume",
        now,
      });
  } else if (command.action === "clear") {
    cleared = deps.db.transaction(
      (tx) => {
        const wait = getWait(tx, command.id);

        if (!wait || wait.threadId !== threadId) return false;

        if (wait.explicitPhase !== null || wait.migrationLink !== null)
          conflict("Cancel an explicit wait using its current generation.");

        if (wait.status === "closed") return false;

        const now = Date.now();
        updateWait(
          tx,
          wait.id,
          {
            status: "closed",
            closedReason: "agent-cancel",
            closedAt: now,
          },
          now,
        );

        return true;
      },
      { behavior: "immediate" },
    );
  } else if (command.action === "answer" || command.action === "answers") {
    const resolution = await resolveQuestions(
      deps,
      thread,
      command.action === "answer"
        ? [
            {
              id: command.id,
              revision: command.revision,
              answer: command.answer,
            },
          ]
        : command.answers,
      answeringIdentity(actor, command.delegation),
      (tx) => {
        checkOwner();
        worker?.check();
        checkLink?.(tx);
      },
      worker,
    );

    if (resolution.retried) {
      if (!checkLink && resolution.delivery !== null)
        await dispatchQuestionAnswer(deps, resolution.delivery, worker);

      return {
        questions: resolvedQuestionViews(resolution.questions),
        callbacks: listThreadCallbacks(deps.db, threadId),
        cleared: false,
        callbackMarker: null,
        routedToThreadId: null,
      };
    }

    changedQuestions = resolution.questions;
    delivery = resolution.delivery;
  } else {
    const existing = deps.db
      .select()
      .from(threadQuestions)
      .where(
        and(
          eq(threadQuestions.id, command.id),
          eq(threadQuestions.threadId, threadId),
        ),
      )
      .get();

    if (!existing)
      throw new ApiError(404, "invalid_request", "Question not found");
    const current = toThreadQuestion(existing);

    if (current.revision !== command.revision)
      conflict(
        "The question changed; review the current question before answering",
      );

    if (current.state !== "open")
      conflict(`The question is already ${current.state}`);

    if (worker?.owner.confirmDelivery && current.queuedMessageId)
      conflict("The worker has an answer awaiting confirmation.");

    if (
      command.action === "update" &&
      !current.question.delegable &&
      command.question.delegable &&
      actor.kind !== "owner" &&
      !(actor.kind === "thread" && actor.threadId === threadId)
    )
      ownerOnly(
        "Only the owner or the asking chat can mark a question delegable",
      );

    if (
      command.action !== "update" &&
      actor.kind === "plugin" &&
      !current.question.delegable
    )
      ownerOnly("Only the owner can resolve a question not marked delegable");

    if (
      command.action === "update" &&
      command.question.key !== null &&
      deps.db
        .select()
        .from(threadQuestions)
        .where(
          and(
            eq(threadQuestions.threadId, threadId),
            eq(threadQuestions.state, "open"),
            eq(threadQuestions.key, command.question.key),
          ),
        )
        .all()
        .some((row) => row.id !== current.id)
    )
      conflict(`Question key ${command.question.key} is already open`);

    let alreadyObsolete = false;

    if (command.action === "update") {
      assertValidObsoleteWhenKeys(deps.db, command.question.obsoleteWhen);
      alreadyObsolete = await hasMetObsoleteWhenKey(deps, {
        threadId,
        keys: command.question.obsoleteWhen,
      });
    }

    worker?.check();

    const identity = and(
      eq(threadQuestions.id, current.id),
      eq(threadQuestions.revision, command.revision),
      eq(threadQuestions.state, "open"),
    );

    const updated = deps.db.transaction(
      (tx) => {
        checkWorkAttempt(deps.db, threadId, tx, [current.id]);

        const row =
          command.action === "update"
            ? tx
                .update(threadQuestions)
                .set({
                  question: JSON.stringify(command.question),
                  key: command.question.key,
                  mode: command.question.mode,
                  ...(alreadyObsolete ? { state: "withdrawn" } : {}),
                  revision: current.revision + 1,
                  updatedAt: Date.now(),
                })
                .where(identity)
                .returning()
                .get()
            : tx
                .update(threadQuestions)
                .set({
                  state: command.action === "skip" ? "skipped" : "withdrawn",
                  updatedAt: Date.now(),
                })
                .where(identity)
                .returning()
                .get();

        if (row?.state === "open")
          updateLinkedRevision(tx, threadId, row.id, row.revision);

        return row;
      },
      { behavior: "immediate" },
    );

    if (!updated) conflict("Question changed during submission");
    changedQuestions = [toThreadQuestion(updated)];
  }

  notifyThreadAttentionChanged(deps, threadId);
  worker?.owner.changed?.(threadId);

  if (delivery !== null) {
    const accepted = delivery;

    if (actor.kind === "owner")
      deps.db.transaction(
        (tx) =>
          acknowledgeOwnerMessage(tx, {
            threadId: accepted.threadId,
            now: Date.now(),
          }),
        { behavior: "immediate" },
      );

    await dispatchQuestionAnswer(deps, accepted, worker);

    if (worker?.owner.confirmDelivery)
      notifyThreadAttentionChanged(deps, threadId);
  }

  return {
    questions: resolvedQuestionViews(changedQuestions).filter((q) =>
      visibleQuestion(deps.workerQuestions, threadId, q.id),
    ),
    callbacks: listThreadCallbacks(deps.db, threadId),
    cleared,
    callbackMarker,
    routedToThreadId: null,
  };
}

interface QuestionResolution {
  id: string;
  revision: number;
  answer: ThreadQuestionAnswer | null;
}

function matchesResolution(
  question: ThreadQuestion,
  resolution: QuestionResolution,
): boolean {
  if (question.revision !== resolution.revision) return false;

  return resolution.answer === null
    ? question.state === "skipped"
    : (question.state === "answered" ||
        (question.state === "open" && question.queuedMessageId !== null)) &&
        JSON.stringify(question.answer) === JSON.stringify(resolution.answer);
}

function validateQuestionAnswer(
  question: ThreadQuestion,
  answer: ThreadQuestionAnswer,
): void {
  const known = new Set(
    question.question.options.map((option) => option.value),
  );

  if (
    new Set(answer.selected).size !== answer.selected.length ||
    answer.selected.some((value) => !known.has(value))
  )
    conflict("Choose valid distinct options");

  if (!question.question.multiSelect && answer.selected.length > 1)
    conflict("Choose one option");

  if (answer.freeText !== undefined && !question.question.allowFreeText)
    conflict("This question accepts choices only");

  if (answer.selected.length === 0 && answer.freeText === undefined)
    conflict("Supply an answer");
}

function firstDelivery(
  questions: readonly ThreadQuestion[],
): ThreadQuestion | null {
  return (
    questions.find(
      (question) =>
        (question.state === "answered" || question.state === "open") &&
        question.queuedMessageId !== null,
    ) ?? null
  );
}

async function resolveQuestions(
  deps: AppDeps,
  thread: { id: string; status: string },
  entries: readonly QuestionResolution[],
  answeredBy: ThreadQuestionAnsweredBy,
  recheck: (db: DbQueryConnection) => void,
  worker: ReturnType<typeof workerQuestionAccess>,
): Promise<{
  questions: ThreadQuestion[];
  delivery: ThreadQuestion | null;
  retried: boolean;
}> {
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    conflict("Answer each question once");

  const resolutions = entries.map((entry) => ({
    id: entry.id,
    revision: entry.revision,
    answer:
      entry.answer === null
        ? null
        : threadQuestionAnswerSchema.parse(entry.answer),
  }));

  const read = (db: Pick<AppDeps["db"], "select">) => {
    const rows = new Map(
      db
        .select()
        .from(threadQuestions)
        .where(
          and(
            eq(threadQuestions.threadId, thread.id),
            inArray(
              threadQuestions.id,
              resolutions.map((resolution) => resolution.id),
            ),
          ),
        )
        .all()
        .map((row) => [row.id, toThreadQuestion(row)] as const),
    );

    return resolutions.map((resolution) => ({
      resolution,
      question: rows.get(resolution.id) ?? null,
    }));
  };

  const current = read(deps.db).map(({ resolution, question }) => {
    if (question === null)
      throw new ApiError(404, "invalid_request", "Question not found");

    if (question.revision !== resolution.revision)
      conflict(
        "The question changed; review the current question before answering",
      );

    return { resolution, question };
  });

  if (
    answeredBy.kind !== "owner" &&
    current.some(({ question }) => !question.question.delegable)
  )
    ownerOnly("Only the owner can answer a question not marked delegable");

  if (
    current.every(({ question, resolution }) =>
      matchesResolution(question, resolution),
    )
  ) {
    const questions = current.map(({ question }) => question);

    return deps.db.transaction(
      (tx) => {
        recheck(tx);
        checkWorkAttempt(
          deps.db,
          thread.id,
          tx,
          resolutions.map((r) => r.id),
        );

        return { questions, delivery: firstDelivery(questions), retried: true };
      },
      { behavior: "immediate" },
    );
  }

  for (const { question, resolution } of current) {
    if (question.state !== "open")
      conflict(`The question is already ${question.state}`);

    if (worker?.owner.confirmDelivery && question.queuedMessageId)
      conflict("The worker has an answer awaiting confirmation.");

    if (resolution.answer !== null)
      validateQuestionAnswer(question, resolution.answer);
  }

  const protectedReply = isPrivateBotThread(deps.db, thread.id);

  const hasAnswer = current.some(
    ({ resolution }) => resolution.answer !== null,
  );

  const execution =
    !protectedReply && !worker && hasAnswer
      ? await buildExecutionOptions(deps, {}, { threadId: thread.id })
      : null;

  const text = questionAnswerMessage(current, answeredBy);

  const questions = deps.db.transaction(
    (tx) => {
      recheck(tx);

      if (protectedReply !== isPrivateBotThread(tx, thread.id))
        conflict("Private destination changed.");
      checkWorkAttempt(
        deps.db,
        thread.id,
        tx,
        resolutions.map((r) => r.id),
      );
      const latest = read(tx);
      const settled: ThreadQuestion[] = [];

      for (const { question, resolution } of latest)
        if (question !== null && matchesResolution(question, resolution))
          settled.push(question);

      if (settled.length === latest.length) return settled;

      if (
        latest.some(
          ({ question, resolution }) =>
            question === null ||
            question.state !== "open" ||
            question.revision !== resolution.revision,
        )
      )
        conflict("Question changed during submission; reload and retry");

      const queue =
        worker && hasAnswer
          ? worker.owner.enqueue(tx, {
              threadId: thread.id,
              fence: worker.fence,
              text,
              questions: resolutions.map(({ id, revision }) => ({
                id,
                revision,
              })),
            })
          : execution === null
            ? null
            : createQueuedThreadMessageInTransaction(tx, {
                threadId: thread.id,
                content: [{ type: "text", text, mentions: [] }],
                model: execution.model,
                reasoningLevel: execution.reasoningLevel,
                permissionMode: execution.permissionMode,
                serviceTier: execution.serviceTier,
                waitingOn:
                  thread.status === "stopping"
                    ? { kind: "stopping" }
                    : { kind: "thread-busy" },
                sendAt: null,
                payload: { kind: "inline" },
                systemNotice:
                  answeredBy.kind === "plugin"
                    ? messageSourceNotice(
                        { kind: "plugin", pluginId: answeredBy.pluginId },
                        null,
                      )
                    : null,
              });

      if (worker && hasAnswer && (!queue?.id || queue.threadId !== thread.id))
        conflict("Worker answer destination changed.");
      const now = Date.now();

      return resolutions.map(({ id, answer }) =>
        toThreadQuestion(
          tx
            .update(threadQuestions)
            .set(
              answer === null
                ? { state: "skipped", updatedAt: now }
                : {
                    state: worker?.owner.confirmDelivery ? "open" : "answered",
                    answer: JSON.stringify(answer),
                    queuedMessageId: queue?.id ?? null,
                    answeredBy: JSON.stringify(answeredBy),
                    updatedAt: now,
                  },
            )
            .where(eq(threadQuestions.id, id))
            .returning()
            .get(),
        ),
      );
    },
    { behavior: "immediate" },
  );

  if (execution !== null || (worker && hasAnswer))
    deps.hub.notifyThread(
      thread.id,
      ["queue-changed"],
      audienceForThread(deps.db, thread.id),
    );

  return { questions, delivery: firstDelivery(questions), retried: false };
}

async function dispatchQuestionAnswer(
  deps: AppDeps,
  question: ThreadQuestion,
  worker: ReturnType<typeof workerQuestionAccess>,
): Promise<void> {
  const queuedMessageId = question.queuedMessageId;

  if (!queuedMessageId) return;
  checkWorkAttempt(deps.db, question.threadId, deps.db, [question.id]);

  if (worker) {
    worker.check();
    const queued = getQueuedThreadMessage(deps.db, queuedMessageId);

    if (!queued || (queued.claimedAt !== null && !worker.owner.confirmDelivery))
      return;

    if (queued.threadId !== question.threadId)
      conflict("Worker answer destination changed.");

    return worker.owner.dispatch(
      question.threadId,
      queuedMessageId,
      worker.fence,
    );
  }

  if (isPrivateBotThread(deps.db, question.threadId)) return;

  if (getQueuedThreadMessage(deps.db, queuedMessageId) === null) return;

  try {
    await sendQueuedMessageNow(deps, {
      mode: "auto",
      queuedMessageId,
      threadId: question.threadId,
      overrideFailures: question.answeredBy?.kind === "owner",
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;

    if (error.body.code === "queued_message_still_waiting") return;
    const remaining = getQueuedThreadMessage(deps.db, queuedMessageId);

    if (
      error.body.code === "invalid_request" &&
      (((error.status === 404 || error.status === 409) && remaining === null) ||
        (error.status === 409 &&
          remaining !== null &&
          remaining.claimedAt !== null))
    )
      return;

    throw error;
  }
}

function questionAnswerMessage(
  resolutions: readonly {
    question: ThreadQuestion;
    resolution: { answer: ThreadQuestionAnswer | null };
  }[],
  answeredBy: ThreadQuestionAnsweredBy,
): string {
  return [
    ...resolutions.map(({ question, resolution: { answer } }) => {
      if (answer === null)
        return [
          `Question skipped: ${question.question.prompt}`,
          `Question ID: ${question.id}.`,
        ].join("\n");

      const labels = question.question.options
        .filter((option) => answer.selected.includes(option.value))
        .map((option) => option.label);

      return [
        `Question answered: ${question.question.prompt}`,
        labels.length > 0 ? `Choice: ${labels.join(", ")}` : "",
        answer.freeText ?? "",
        `Question ID: ${question.id}.`,
      ]
        .filter(Boolean)
        .join("\n");
    }),
    answeredBy.kind === "plugin"
      ? `Answered on the owner's behalf by the ${answeredBy.pluginId} plugin under its rule ${answeredBy.ruleId} (${answeredBy.reason}). This covers only this reversible choice and does not authorize any effect that needs the owner's approval.`
      : "",
    "Continue the current task from its existing progress.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
