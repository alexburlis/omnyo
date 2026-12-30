import { checkArchiveScope } from "../../services/threads/archive-scope.js";
import { composerPredictionsId } from "../../services/threads/thread-completion.js";
import {
  getThreadConversationSequences,
  patchThreadPluginMetadata,
  publishThreadWork,
} from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../../errors.js";
import { getRequestPrincipal } from "../../request-context.js";
import { audienceForThread } from "../../ws/audience.js";
import type { AppDeps } from "../../types.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import { buildThreadListEntry } from "../../services/threads/thread-runtime-display.js";
import { archiveThreadAndChildren } from "../../services/threads/thread-archive.js";
import { archiveRootViaInbox } from "../../services/inbox/actions.js";
import {
  getInboxThread,
  isInboxDomainRoot,
} from "../../services/inbox/family.js";

export function registerThreadWorkRoutes(app: Hono, deps: AppDeps): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.threads;

  const read = (threadId: string, ownerUserId?: string) => {
    requirePublicThread(deps.db, threadId, ownerUserId);
    const work = buildThreadListEntry(deps, threadId)?.work;

    if (work === null || work === undefined)
      throw new ApiError(
        503,
        "invalid_request",
        "Chat work evidence is unavailable",
      );

    return work;
  };

  get(routes.work, (context) =>
    context.json(
      read(context.req.param("id"), getRequestPrincipal(context).userId),
    ),
  );
  post(routes.publishWork, (context, input) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const threadId = context.req.param("id");

    const changed = deps.db.transaction(
      () => {
        const current = read(threadId, ownerUserId);

        if (
          input.contribution.kind === "assessment" &&
          input.contribution.assessment.basis !== current.basis
        )
          throw new ApiError(
            409,
            "invalid_request",
            "Chat work changed before the assessment finished",
          );

        const { contribution, pluginId } = input;
        let nextGoal = current.archive.pendingObjective;

        if (pluginId === "tidy" && contribution.kind === "signals") {
          const hold = contribution.signals.postponement;

          if (hold && hold.until === null) {
            if (current.archive.dismissal) return false;

            const inputSeq =
              getThreadConversationSequences(deps.db, [threadId])[threadId]
                ?.lastInput ?? 0;

            hold.archiveDismissal = { count: 1, inputSeq };
            nextGoal ??= current.archive.verifiedObjective;
          }
        }

        let scopeChanged = false;

        if (
          contribution.kind === "assessment" &&
          contribution.assessment.availability === "available" &&
          (pluginId === composerPredictionsId ||
            contribution.assessment.archiveReady)
        ) {
          const assessment = contribution.assessment;
          const previous = current.archive.commitments;

          const { tasks, covered } = checkArchiveScope(
            deps.db,
            threadId,
            assessment,
            previous,
          );

          if (assessment.archiveReady && !covered) {
            assessment.archiveReady = false;
            assessment.reason =
              "Each request needs verified evidence or an explicit cancellation.";
          }

          if (
            tasks.length &&
            JSON.stringify(previous) !== JSON.stringify(tasks)
          ) {
            const saved = patchThreadPluginMetadata(deps.db, {
              threadId,
              pluginId: composerPredictionsId,
              set: { archiveCommitments: tasks },
              remove: [],
            });

            if (!saved.ok)
              throw new ApiError(
                409,
                "invalid_request",
                "Could not retain the requested tasks",
              );
            scopeChanged = true;
          }
        }

        const published = publishThreadWork(deps.db, threadId, input);

        if (
          pluginId === composerPredictionsId &&
          contribution.kind === "assessment"
        ) {
          const assessment = contribution.assessment;
          const objective = assessment.objective;
          const pending = current.archive.pendingObjective;

          const remember =
            !pending &&
            objective &&
            assessment.availability === "available" &&
            (objective.status === "ongoing" ||
              assessment.outcome?.kind === "open");

          if (remember) nextGoal = objective.goal;
          else if (
            pending &&
            assessment.archiveReady &&
            read(threadId, ownerUserId).archive.verifiedObjective === pending
          )
            nextGoal = undefined;
        }

        if (nextGoal !== current.archive.pendingObjective) {
          const saved = patchThreadPluginMetadata(deps.db, {
            threadId,
            pluginId: composerPredictionsId,
            set: nextGoal ? { pendingArchiveObjective: nextGoal } : {},
            remove: nextGoal ? [] : ["pendingArchiveObjective"],
          });

          if (!saved.ok)
            throw new ApiError(
              409,
              "invalid_request",
              "Could not retain the conversation objective",
            );

          return true;
        }

        return published || scopeChanged;
      },
      { behavior: "immediate" },
    );

    if (changed)
      deps.hub.notifyThread(
        threadId,
        ["work-changed"],
        audienceForThread(deps.db, threadId),
      );

    return context.json(read(threadId, ownerUserId));
  });
  post(routes.archiveReady, (context, input) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const threadId = context.req.param("id");

    const thread = requirePublicThread(deps.db, threadId, ownerUserId);

    if (thread.archivedAt !== null)
      return context.json({ ok: true, archivedThreadIds: [threadId] });

    const work = read(threadId, ownerUserId);

    if (work.basis !== input.basis || !work.archive.recommended)
      throw new ApiError(
        409,
        "invalid_request",
        "This chat is no longer ready to archive",
      );

    const root = getInboxThread(deps.db, threadId);

    const archivedThreadIds =
      root !== null && isInboxDomainRoot(root)
        ? archiveRootViaInbox(deps, {
            rootId: threadId,
            displayed: "all",
            stopRunning: false,
            now: Date.now(),
          }).archivedThreadIds
        : archiveThreadAndChildren(deps, {
            parentThread: thread,
            stopRunning: false,
          });

    return context.json({ ok: true, archivedThreadIds });
  });
}
