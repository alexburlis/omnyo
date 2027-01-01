import {
  createUniqueQueuedThreadMessageInTransaction,
  getPendingInteraction,
  getThread,
} from "@omnyo/db";
import type {
  PromptInput,
  PromptMentionResource,
  PromptTextMention,
  SystemMessageKind,
  Thread,
  SystemMessageSubject,
} from "@omnyo/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";
import { buildExecutionOptions } from "./thread-commands.js";
import { attemptQueuedMessageNow } from "./queued-message-dispatch.js";
import { emitPluginMessageQueued } from "../plugins/plugin-thread-events.js";
import { recordParentQuestion } from "./parent-question.js";
import { resolveQuestionOwnerThread } from "./thread-parent.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";

export interface ParentSystemMessageTaxonomy {
  systemMessageKind: SystemMessageKind;
  systemMessageSubject: SystemMessageSubject | null;
}

interface QueueParentSystemMessageArgs extends ParentSystemMessageTaxonomy {
  childQuestion?: { threadId: string; required: boolean };
  pendingChildInteraction?: { id: string; threadId: string };
  input: PromptInput[];
  parentThreadId: string;
}

export interface ParentSystemRenderedMention {
  resource: PromptMentionResource;
  serializedText: string;
}

export interface ParentSystemThreadMentionSource {
  id: string;
  projectId: string;
  title: string | null;
}

interface ParentSystemTextSegment {
  kind: "text";
  text: string;
}

interface ParentSystemMentionSegment {
  kind: "mention";
  mention: ParentSystemRenderedMention;
}

export type ParentSystemInputSegment =
  | ParentSystemTextSegment
  | ParentSystemMentionSegment;

interface BuildParentSystemInputFromSegmentsArgs {
  segments: readonly ParentSystemInputSegment[];
}

interface BuildParentSystemInputFromTemplateSlotArgs {
  renderedText: string;
  segments: readonly ParentSystemInputSegment[];
  slot: string;
}

interface BuildParentSystemThreadMentionArgs {
  thread: ParentSystemThreadMentionSource;
}

interface RenderedParentSystemSlotParts {
  prefix: string;
  suffix: string;
}

function splitRenderedParentSystemSlot(
  args: BuildParentSystemInputFromTemplateSlotArgs,
): RenderedParentSystemSlotParts {
  const start = args.renderedText.indexOf(args.slot);

  if (start === -1) {
    throw new Error("Parent system template slot was not found in message");
  }

  const next = args.renderedText.indexOf(args.slot, start + args.slot.length);

  if (next !== -1) {
    throw new Error("Parent system template slot must be unique in message");
  }

  return {
    prefix: args.renderedText.slice(0, start),
    suffix: args.renderedText.slice(start + args.slot.length),
  };
}

function buildParentSystemInputFromSegments(
  args: BuildParentSystemInputFromSegmentsArgs,
): PromptInput[] {
  let text = "";
  const mentions: PromptTextMention[] = [];

  for (const segment of args.segments) {
    if (segment.kind === "text") {
      text += segment.text;
      continue;
    }

    if (segment.mention.serializedText.length === 0) {
      throw new Error("Parent system mention text must not be empty");
    }

    const start = text.length;
    text += segment.mention.serializedText;
    mentions.push({
      start,
      end: text.length,
      resource: segment.mention.resource,
    });
  }

  return [{ type: "text", text, mentions }];
}

export function buildParentSystemInputFromTemplateSlot(
  args: BuildParentSystemInputFromTemplateSlotArgs,
): PromptInput[] {
  const parts = splitRenderedParentSystemSlot(args);

  return buildParentSystemInputFromSegments({
    segments: [
      { kind: "text", text: parts.prefix },
      ...args.segments,
      { kind: "text", text: parts.suffix },
    ],
  });
}

export function parentSystemThreadLabel(thread: {
  id: string;
  title: string | null;
}): string {
  return thread.title?.trim() || thread.id;
}

export function buildParentSystemThreadMention(
  args: BuildParentSystemThreadMentionArgs,
): ParentSystemRenderedMention {
  return {
    serializedText: `@thread:${args.thread.id}`,
    resource: {
      kind: "thread",
      label: parentSystemThreadLabel(args.thread),
      projectId: args.thread.projectId,
      threadId: args.thread.id,
    },
  };
}

export async function queueParentSystemMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<boolean> {
  const waitingChildId = args.childQuestion?.required
    ? args.childQuestion.threadId
    : undefined;

  const initialParent = getThread(deps.db, args.parentThreadId);

  if (
    !isWritableThread(initialParent) ||
    deps.providerRegistry.isInteractiveOnly(initialParent.providerId)
  ) {
    return false;
  }

  const execution = await buildExecutionOptions(
    deps,
    {},
    { threadId: args.parentThreadId },
  );

  const queued = deps.db.transaction(
    (tx) => {
      const parentThread = getThread(tx, args.parentThreadId);

      if (
        !isWritableThread(parentThread) ||
        deps.providerRegistry.isInteractiveOnly(parentThread.providerId)
      ) {
        return null;
      }

      if (args.childQuestion) {
        const child = getThread(tx, args.childQuestion.threadId);

        if (
          !isWritableThread(child) ||
          resolveQuestionOwnerThread({ db: tx }, child)?.id !== parentThread.id
        )
          return null;
      }

      if (args.pendingChildInteraction) {
        const interaction = getPendingInteraction(
          tx,
          args.pendingChildInteraction.id,
        );

        if (
          !interaction ||
          interaction.threadId !== args.pendingChildInteraction.threadId ||
          interaction.status !== "pending" ||
          (interaction.expiresAt !== null &&
            interaction.expiresAt <= Date.now())
        )
          return null;
      }

      const message = createUniqueQueuedThreadMessageInTransaction(tx, {
        threadId: args.parentThreadId,
        content: args.input,
        senderThreadId: null,
        origin: null,
        originPluginId: null,
        model: execution.model,
        reasoningLevel: execution.reasoningLevel,
        permissionMode: execution.permissionMode,
        serviceTier: execution.serviceTier,
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: {
          kind: args.systemMessageKind,
          subject: args.systemMessageSubject,
        },
        deliveryMode: "steer",
      });

      if (waitingChildId !== undefined && message.created)
        recordParentQuestion(tx, waitingChildId, args.parentThreadId);

      return message;
    },
    { behavior: "immediate" },
  );

  if (queued === null) return false;
  const { row, created } = queued;

  if (created) {
    if (waitingChildId !== undefined)
      deps.hub.notifyThread(
        waitingChildId,
        ["interactions-changed"],
        audienceForThread(deps.db, waitingChildId),
      );
    emitPluginMessageQueued(toThreadQueuedMessage(row));
    deps.hub.notifyThread(
      args.parentThreadId,
      ["queue-changed"],
      audienceForThread(deps.db, args.parentThreadId),
    );
  }

  await attemptQueuedMessageNow(deps, row);

  return true;
}

function isWritableThread(thread: Thread | null): thread is Thread {
  return (
    thread !== null && thread.archivedAt === null && thread.deletedAt === null
  );
}
