import {
  getThread,
  listThreadCallbacks,
  listThreadQuestions,
  threadQuestions,
  toThreadQuestion,
  type DbQueryConnection,
} from "@omnyo/db";
import {
  INBOX_TERMINAL_EXIT_EVENT_PREFIX,
  splitEventKey,
  type ThreadQuestion,
} from "@omnyo/domain";
import { and, eq } from "drizzle-orm";
import semverCoerce from "semver/functions/coerce.js";
import semverGte from "semver/functions/gte.js";
import { ApiError } from "../../errors.js";
import type { AppDeps, WorkSessionDeps } from "../../types.js";
import { notifyBotSuggestions } from "../plugins/bot-source-registry.js";
import { audienceForThread } from "../../ws/audience.js";
import { isCommitContainedInHead } from "../inbox/commit-ancestry.js";
import {
  eventKeyNeedsApproval,
  validateEventKey,
} from "../inbox/event-sources.js";

const COORDINATOR_VERSION_PREFIX = "coordinator-version:";

const COORDINATOR_COMMIT_PREFIX = "coordinator-commit:";

const WEB_COMMIT_PREFIX = "web-commit:";

export function notifyThreadAttentionChanged(
  deps: Pick<AppDeps, "db" | "hub">,
  threadId: string,
): void {
  deps.hub.notifyThread(
    threadId,
    ["interactions-changed"],
    audienceForThread(deps.db, threadId),
    {
      attentionItems: {
        questions: listThreadQuestions(deps.db, threadId),
        callbacks: listThreadCallbacks(deps.db, threadId),
      },
    },
  );

  if (getThread(deps.db, threadId)?.ownerUserId === "local-owner")
    notifyBotSuggestions(deps.hub);
}

export function assertValidObsoleteWhenKeys(
  db: DbQueryConnection,
  keys: readonly string[] | undefined,
): void {
  if (keys === undefined || keys.length === 0) return;

  for (const key of keys) {
    validateEventKey(db, key);

    if (key.startsWith(INBOX_TERMINAL_EXIT_EVENT_PREFIX)) {
      throw new ApiError(
        400,
        "invalid_request",
        "Terminal exits are scoped to command waits on the originating chat.",
      );
    }

    if (eventKeyNeedsApproval(key)) {
      throw new ApiError(
        400,
        "invalid_request",
        `obsoleteWhen key "${key}" requires owner approval; only approval "none" event keys are allowed.`,
      );
    }
  }
}

export async function isImmediateObsoleteKeyMet(
  deps: Pick<
    WorkSessionDeps,
    | "db"
    | "config"
    | "getRunningCoordinatorCommit"
    | "getLiveWebCommit"
    | "checkCommitAncestor"
  >,
  args: { threadId: string; key: string },
): Promise<boolean> {
  if (args.key.startsWith(COORDINATOR_VERSION_PREFIX)) {
    const running = semverCoerce(deps.config.appVersion);

    const wanted = semverCoerce(
      args.key.slice(COORDINATOR_VERSION_PREFIX.length),
    );

    return running !== null && wanted !== null && semverGte(running, wanted);
  }

  if (args.key.startsWith(COORDINATOR_COMMIT_PREFIX)) {
    const headCommit =
      deps.getRunningCoordinatorCommit?.() ?? deps.config.appCommit ?? null;

    return isCommitContainedInHead(deps, {
      threadId: args.threadId,
      targetCommit: args.key.slice(COORDINATOR_COMMIT_PREFIX.length),
      headCommit,
    });
  }

  if (args.key.startsWith(WEB_COMMIT_PREFIX)) {
    const headCommit = (await deps.getLiveWebCommit?.()) ?? null;

    return isCommitContainedInHead(deps, {
      threadId: args.threadId,
      targetCommit: args.key.slice(WEB_COMMIT_PREFIX.length),
      headCommit,
    });
  }

  return false;
}

export async function hasMetObsoleteWhenKey(
  deps: Pick<
    WorkSessionDeps,
    | "db"
    | "config"
    | "getRunningCoordinatorCommit"
    | "getLiveWebCommit"
    | "checkCommitAncestor"
  >,
  args: { threadId: string; keys: readonly string[] | undefined },
): Promise<boolean> {
  if (args.keys === undefined || args.keys.length === 0) return false;

  for (const key of args.keys) {
    if (await isImmediateObsoleteKeyMet(deps, { threadId: args.threadId, key }))
      return true;
  }

  return false;
}

export function listAutoPollableQuestionObsoleteKeys(
  db: DbQueryConnection,
): Array<{ family: string; target: string; key: string }> {
  const keys = new Set<string>();

  for (const row of db
    .select()
    .from(threadQuestions)
    .where(eq(threadQuestions.state, "open"))
    .all()) {
    const question = toThreadQuestion(row);

    for (const key of question.question.obsoleteWhen ?? []) {
      if (!eventKeyNeedsApproval(key)) keys.add(key);
    }
  }

  return [...keys].flatMap((key) => {
    const parts = splitEventKey(key);

    return parts === null
      ? []
      : [{ family: parts.family, target: parts.target, key }];
  });
}

export async function retireObsoleteQuestionsMatching(
  deps: Pick<AppDeps, "db" | "hub">,
  args: {
    matches: (question: ThreadQuestion) => boolean | Promise<boolean>;
    now: number;
  },
): Promise<string[]> {
  const candidates = deps.db
    .select()
    .from(threadQuestions)
    .where(eq(threadQuestions.state, "open"))
    .all()
    .map((row) => toThreadQuestion(row))
    .filter((question) => (question.question.obsoleteWhen?.length ?? 0) > 0);

  const matched: ThreadQuestion[] = [];

  for (const question of candidates) {
    if (await args.matches(question)) matched.push(question);
  }

  if (matched.length === 0) return [];

  const changedThreads = deps.db.transaction(
    (tx) => {
      const threadsChanged = new Set<string>();

      for (const question of matched) {
        const updated = tx
          .update(threadQuestions)
          .set({ state: "withdrawn", updatedAt: args.now })
          .where(
            and(
              eq(threadQuestions.id, question.id),
              eq(threadQuestions.revision, question.revision),
              eq(threadQuestions.state, "open"),
            ),
          )
          .returning({ threadId: threadQuestions.threadId })
          .get();

        if (updated !== undefined) threadsChanged.add(updated.threadId);
      }

      return [...threadsChanged];
    },
    { behavior: "immediate" },
  );

  for (const threadId of changedThreads) {
    notifyThreadAttentionChanged(deps, threadId);
  }

  return changedThreads;
}

export async function retireObsoleteQuestionsByEventKey(
  deps: Pick<AppDeps, "db" | "hub">,
  args: { key: string; now: number },
): Promise<string[]> {
  return retireObsoleteQuestionsMatching(deps, {
    matches: (question) =>
      question.question.obsoleteWhen?.includes(args.key) ?? false,
    now: args.now,
  });
}
