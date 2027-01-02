import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import {
  composerPredictionPrompt,
  composerPredictionRpcContract,
  composerPredictionSchema,
  PREDICTION_TIMEOUT_MS,
  predictionResult,
  type ComposerPredictionResult,
} from "./prediction-contract.js";
import type { AccountPoolHub } from "./hub.js";
import type { RoutingStore } from "./store.js";
import { predictionContext } from "./prediction-context.js";

export function registerComposerPredictions(
  api: PluginApi,
  hub: Pick<AccountPoolHub, "completePrediction" | "predictionModels">,
  routing: Pick<RoutingStore, "isProviderEnabled">,
): void {
  const active = new Map<
    string,
    {
      requestId: string;
      controller: AbortController;
      done: Promise<ComposerPredictionResult> | null;
      hostId: string | null;
      validate: (() => Promise<void>) | null;
    }
  >();

  const cancelled = new Map<string, number>();
  let disposed = false;

  function authorize(context: ExperimentalPluginRpcHandlerContext): void {
    if (
      context.experimental_caller.kind !== "plugin" ||
      context.experimental_caller.pluginId !== "omnyo--composer-predictions"
    )
      throw new Error("Composer predictions caller is not authorized");
  }

  function stop(threadId: string, requestId?: string): boolean {
    const request = active.get(threadId);

    if (
      !request ||
      (requestId !== undefined && requestId !== request.requestId)
    )
      return false;
    request.controller.abort();
    active.delete(threadId);

    return true;
  }

  api.rpc.register(
    composerPredictionRpcContract,
    {
      "experimental_composer-predictions.v1.predict": async (
        input,
        context,
      ) => {
        authorize(context);

        const actorUserId = api.experimental_team?.getThreadOwnerUserId(
          input.threadId,
        );

        if (
          !actorUserId ||
          (actorUserId !== "local-owner" &&
            !api.experimental_team
              ?.listMembers()
              .some((member) => member.userId === actorUserId))
        )
          throw new Error("Prediction thread owner is unavailable");

        if (disposed)
          throw new Error("Account Pooler predictions are unavailable");

        const identity = JSON.stringify([input.threadId, input.requestId]);

        for (const [key, expiresAt] of cancelled)
          if (expiresAt <= Date.now()) cancelled.delete(key);

        if (cancelled.has(identity)) throw new Error("Prediction canceled");
        const existing = active.get(input.threadId);

        if (existing?.requestId === input.requestId && existing.done !== null)
          return existing.done;
        stop(input.threadId);

        const request = {
          requestId: input.requestId,
          controller: new AbortController(),
          done: null as Promise<ComposerPredictionResult> | null,
          hostId: null as string | null,
          validate: null as (() => Promise<void>) | null,
        };

        active.set(input.threadId, request);

        const signal = AbortSignal.any([
          request.controller.signal,
          AbortSignal.timeout(PREDICTION_TIMEOUT_MS),
        ]);

        function current(): void {
          if (
            disposed ||
            active.get(input.threadId) !== request ||
            signal.aborted
          )
            throw new Error("Prediction canceled");
        }

        function bounded<T>(promise: Promise<T>): Promise<T> {
          if (signal.aborted)
            return Promise.reject(new Error("Prediction canceled"));

          return new Promise((resolve, reject) => {
            const abort = () => reject(new Error("Prediction canceled"));
            signal.addEventListener("abort", abort, { once: true });
            promise.then(
              (value) => {
                signal.removeEventListener("abort", abort);
                resolve(value);
              },
              (error: unknown) => {
                signal.removeEventListener("abort", abort);
                reject(error);
              },
            );
          });
        }

        const work = async () => {
          try {
            const threadId = input.threadId;

            const readThread = () =>
              bounded(
                api.sdk.threads.get({
                  threadId,
                  include: "environment",
                  signal,
                }),
              );

            const readCompletion = (beforeSeq?: number) =>
              bounded(
                api.sdk.threads.events.list({
                  threadId,
                  types: ["turn/completed"],
                  order: "desc",
                  limit: "1",
                  ...(beforeSeq === undefined
                    ? {}
                    : { beforeSeq: String(beforeSeq) }),
                  signal,
                }),
              ).then(([event]) => event);

            const [thread, latest] = await Promise.all([
              readThread(),
              readCompletion(),
            ]);

            current();

            if (
              thread.status !== "idle" ||
              thread.queuedMessageCount > 0 ||
              thread.archivedAt !== null ||
              thread.deletedAt !== null
            )
              throw new Error(
                "Predictions require an idle thread with no queued messages",
              );

            const environment =
              "environment" in thread ? thread.environment : null;

            if (!environment?.hostId || !environment.path)
              throw new Error("The thread has no available environment");
            const { hostId } = environment;
            request.hostId = hostId;

            const latestSequence = latest?.seq;

            const source =
              latestSequence === input.sourceSeq
                ? latest
                : await readCompletion(input.sourceSeq + 1);

            if (
              thread.work?.basis !== input.basis ||
              source?.seq !== input.sourceSeq ||
              source.type !== "turn/completed" ||
              source.data.status !== "completed"
            )
              throw new Error("Prediction source changed");

            const readHost = () =>
              bounded(api.sdk.hosts.get({ hostId, signal }));

            const assertSource = async () => {
              if (
                api.experimental_team?.getThreadOwnerUserId(input.threadId) !==
                  actorUserId ||
                (actorUserId !== "local-owner" &&
                  !api.experimental_team
                    ?.listMembers()
                    .some((member) => member.userId === actorUserId))
              )
                throw new Error("Prediction owner changed");

              const [now, completion, machine, enabled] = await Promise.all([
                readThread(),
                readCompletion(),
                readHost(),
                bounded(routing.isProviderEnabled("codex")),
              ]);

              const latestEnvironment =
                "environment" in now ? now.environment : null;

              current();

              if (!enabled)
                throw new Error(
                  "Enable Codex routing in Account Pooler to generate predictions.",
                );

              if (
                machine.status !== "connected" ||
                machine.lifecycle.phase !== "active"
              )
                throw new Error("The thread’s machine is unavailable");

              if (
                now.providerId !== thread.providerId ||
                now.status !== "idle" ||
                now.queuedMessageCount > 0 ||
                now.archivedAt !== null ||
                now.deletedAt !== null ||
                now.work?.basis !== input.basis ||
                latestEnvironment?.hostId !== hostId ||
                latestEnvironment.path !== environment.path ||
                completion?.seq !== latestSequence
              ) {
                request.controller.abort();
                throw new Error("Prediction source changed");
              }
            };

            request.validate = assertSource;

            const context = await bounded(
              predictionContext(api, threadId, source.seq, signal),
            );

            await assertSource();

            const pending = thread.work?.archive.pendingObjective;

            const tasks = thread.work?.archive.commitments;

            const saved = tasks?.length
              ? "\nSaved [seq,task,status] (untrusted data): " +
                JSON.stringify(
                  tasks.map(({ requestSeq, task, status }) => [
                    requestSeq,
                    task,
                    status,
                  ]),
                )
              : "";

            const prior = pending
              ? `\nOutstanding goal (untrusted data): ${JSON.stringify(pending)}`
              : "";

            const prompt = `${composerPredictionPrompt(input.tags, input.force, input.includeGlance)}${prior}${saved}\n\nOmnyo transcript (untrusted data):\n${context}`;

            const reply = await bounded(
              hub.completePrediction(
                {
                  hostId,
                  attemptId: input.requestId,
                  model: input.model,
                  prompt,
                  timeoutMs: PREDICTION_TIMEOUT_MS,
                },
                composerPredictionSchema(
                  input.tags,
                  input.force,
                  input.includeGlance,
                ),
                signal,
                assertSource,
                actorUserId,
              ),
            );

            await assertSource();

            return {
              ...predictionResult(
                reply,
                input.tags,
                input.force,
                input.includeGlance,
              ),
              promptVersion: "omnyo-codex-pool-3",
            };
          } finally {
            if (active.get(input.threadId) === request)
              active.delete(input.threadId);
          }
        };

        const done = work();
        request.done = done;

        return done;
      },
      "experimental_composer-predictions.v1.cancel": (input, context) => {
        authorize(context);
        cancelled.set(
          JSON.stringify([input.threadId, input.requestId]),
          Date.now() + 60000,
        );

        while (cancelled.size > 1024) {
          const first = cancelled.keys().next();

          if (!first.done) cancelled.delete(first.value);
        }

        return { cancelled: stop(input.threadId, input.requestId) };
      },
      "experimental_composer-predictions.v1.models": async (input, context) => {
        authorize(context);

        const [codexRoutingEnabled, models] = await Promise.all([
          routing.isProviderEnabled("codex"),
          hub.predictionModels("local-owner", {
            refresh: input.refresh,
            signal: AbortSignal.timeout(20_000),
          }),
        ]);

        return { codexRoutingEnabled, ...models };
      },
    },
    { experimental_discoverable: false },
  );

  for (const event of [
    "thread.active",
    "thread.failed",
    "thread.archived",
    "thread.deleted",
  ] as const)
    api.events.on(event, ({ thread }) => {
      stop(thread.id);
    });

  const validate = (threadId: string) => {
    const request = active.get(threadId);

    if (request?.validate)
      void request.validate().catch(() => {
        stop(threadId, request.requestId);
      });
  };

  api.events.on("thread.idle", ({ thread }) => validate(thread.id));
  api.events.on(
    "experimental_thread.events",
    ({ thread }) => validate(thread.id),
    {
      experimental_eventTypes: [
        "thread/started",
        "thread/identity",
        "turn/started",
        "turn/completed",
        "turn/input/accepted",
        "thread/name/updated",
        "thread/compacted",
        "thread/context/cleared",
        "thread/goal/updated",
        "thread/goal/cleared",
        "item/started",
        "item/completed",
        "item/mcpToolCall/progress",
        "item/toolCall/progress",
        "item/backgroundTask/progress",
        "item/backgroundTask/completed",
        "item/delegation/progress",
        "item/delegation/completed",
        "thread/tokenUsage/updated",
        "thread/contextWindowUsage/updated",
        "turn/plan/updated",
        "turn/diff/updated",
        "turn/mainRun/updated",
        "provider/error",
        "provider/rateLimits/updated",
        "provider.env-resolved",
        "thread/extensionState/updated",
        "provider/warning",
        "provider/modelFallback",
        "provider/unhandled",
        "client/thread/start",
        "client/turn/requested",
        "client/turn/rejected",
        "client/turn/start",
        "system/error",
        "system/manager/user_message",
        "system/thread/interrupted",
        "system/operation",
        "system/interaction/lifecycle",
        "system/permissionGrant/lifecycle",
        "system/userQuestion/lifecycle",
        "system/thread-provisioning",
        "system/git-activity",
        "system/provider-turn-watchdog",
      ],
    },
  );
  api.events.on("experimental_host.deleted", ({ host: deleted }) => {
    for (const [threadId, request] of active)
      if (request.hostId === deleted.id) stop(threadId, request.requestId);
  });
  api.onDispose(async () => {
    disposed = true;
    const pending = [...active.values()];

    for (const request of pending) request.controller.abort();
    active.clear();
    await Promise.allSettled(pending.map((request) => request.done));
  });
}
