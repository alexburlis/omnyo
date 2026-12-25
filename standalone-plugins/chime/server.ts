import { createHash, randomUUID } from "node:crypto";
import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  EVENT_KINDS,
  NOTIFICATION_CHANNEL,
  SOUND_IDS,
  chooseStormNotification,
  normalizeConfig,
  type ChimeConfig,
  type ChimeNotification,
  type EventKind,
} from "./domain";
import {
  classifyIdleEvent,
  classifyPendingInteraction,
  interactionPromptSignature,
} from "./classify";
import { ClientPresence } from "./client-presence";
import { isServerPlaybackAvailable, playServerSound, readSoundAsset } from "./server-audio";
import { StormBuffer } from "./storm-buffer";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type PluginLifecycleState = { kind: "running" } | { kind: "disposed" };

type VerifyingState = "none" | "in_flight" | "in_flight_recheck";

type CompletionState =
  | { kind: "idle" }
  | { kind: "classifying_idle"; generation: number }
  | { kind: "awaiting_verification"; generation: number; verifying: VerifyingState };

type InteractionScanState =
  | { kind: "idle" }
  | { kind: "scanning"; generation: number }
  | { kind: "scanning_rescan_queued"; generation: number };

interface ThreadState {
  generation: number;
  completion: CompletionState;
  interactionScan: InteractionScanState;
  seenInteractions: Set<string>;
  activePromptSignatures: Map<string, Set<string>>;
  lastPublishedTurnSeq: number | undefined;
}

const decisionThreadsSchema = z.object({
  threads: z.array(z.object({ threadId: z.string(), count: z.number() })),
});

const QUESTION_FRESH_MS = 60_000;

const eventKindSchema = z.enum(EVENT_KINDS);

const soundIdSchema = z.enum(SOUND_IDS);

const configSchema = z.object({
  enabled: z.boolean(),
  volume: z.number().min(0).max(1),
  deliveryMode: z.enum(["client", "server"]),
  muteVisibleThread: z.boolean(),
  mutedProjectIds: z.array(z.string()),
  eventEnabled: z.record(eventKindSchema, z.boolean()),
  eventSounds: z.record(eventKindSchema, soundIdSchema),
});

export const rpcContract = defineRpcContract({
  nativeSound: {
    input: z.object({ kind: eventKindSchema, projectId: z.string() }),
    output: z.object({ sound: soundIdSchema.nullable() }),
  },
  getConfig: {
    input: z.null(),
    output: z.object({
      config: configSchema,
      projects: z.array(z.object({ id: z.string(), name: z.string() })),
      serverPlaybackAvailable: z.boolean(),
    }),
  },
  updateConfig: {
    input: configSchema,
    output: z.object({ config: configSchema }),
  },
  previewServer: {
    input: z.object({ soundId: soundIdSchema }),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
});

async function loadConfig(api: PluginApi): Promise<ChimeConfig> {
  return normalizeConfig(await api.storage.kv.get<Partial<ChimeConfig>>("config"));
}

export default async function plugin(api: PluginApi) {
  let lifecycle: PluginLifecycleState = { kind: "running" };
  const threadStates = new Map<string, ThreadState>();
  const clientPresence = new ClientPresence();
  const serverPlaybackAvailable = isServerPlaybackAvailable();
  const soundVersions = Object.fromEntries(
    SOUND_IDS.map((soundId) => [
      soundId,
      createHash("sha256").update(readSoundAsset(soundId)).digest("hex").slice(0, 16),
    ]),
  );

  function getThreadState(threadId: string): ThreadState {
    const existing = threadStates.get(threadId);

    if (existing) return existing;

    const initial: ThreadState = {
      generation: 0,
      completion: { kind: "idle" },
      interactionScan: { kind: "idle" },
      seenInteractions: new Set<string>(),
      activePromptSignatures: new Map<string, Set<string>>(),
      lastPublishedTurnSeq: undefined,
    };
    threadStates.set(threadId, initial);

    return initial;
  }

  function recordActivePromptSignature(
    threadState: ThreadState,
    signature: string,
    interactionId: string,
  ): boolean {
    const existingIds = threadState.activePromptSignatures.get(signature);

    if (existingIds) {
      existingIds.add(interactionId);

      return false;
    }

    threadState.activePromptSignatures.set(signature, new Set([interactionId]));

    return true;
  }

  function isDisposed(): boolean {
    return lifecycle.kind === "disposed";
  }

  function isThreadGenerationCurrent(threadId: string, generation: number): boolean {
    if (isDisposed()) return false;

    return getThreadState(threadId).generation === generation;
  }

  function hasQueuedInteractionRescan(threadId: string): boolean {
    return getThreadState(threadId).interactionScan.kind === "scanning_rescan_queued";
  }

  const serverStorm = new StormBuffer<{ notification: ChimeNotification; config: ChimeConfig }>(
    1_000,
    (entries) => {
      const chosen = chooseStormNotification(entries.map(({ notification }) => notification));

      return chosen ? (entries.find(({ notification }) => notification === chosen) ?? null) : null;
    },
    ({ notification, config }) =>
      void (async () => {
        if (lifecycle.kind === "disposed") return;

        const generationAtFlush = getThreadState(notification.threadId).generation;

        if (notification.kind === "completed" && !(await isCompletionCurrent(notification))) return;

        if (!isThreadGenerationCurrent(notification.threadId, generationAtFlush)) return;

        await playServerSound(config.eventSounds[notification.kind], config.volume);
      })().catch((error) => {
        if (lifecycle.kind === "disposed") return;

        api.log.warn(
          `server playback failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }),
  );

function isChildThread(thread: {
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
}): boolean {
  return (
    thread.parentThreadId !== null || thread.lifecycleOwnerThreadId !== null
  );
}

  async function publishChimeNotification(
    kind: EventKind,
    thread: {
      id: string;
      projectId: string;
      visibility: "visible" | "hidden";
      parentThreadId: string | null;
      lifecycleOwnerThreadId: string | null;
    },
    interactionId?: string,
    turnSeq?: number,
    expectedGeneration?: number,
  ): Promise<void> {
    if (lifecycle.kind === "disposed") return;

    if (thread.visibility === "hidden" || isChildThread(thread)) return;

    if (
      expectedGeneration !== undefined &&
      !isThreadGenerationCurrent(thread.id, expectedGeneration)
    ) {
      return;
    }

    const config = await loadConfig(api);

    if (isDisposed()) return;

    if (
      expectedGeneration !== undefined &&
      !isThreadGenerationCurrent(thread.id, expectedGeneration)
    ) {
      return;
    }

    if (
      !config.enabled ||
      !config.eventEnabled[kind] ||
      config.mutedProjectIds.includes(thread.projectId)
    ) {
      return;
    }

    const threadState = getThreadState(thread.id);

    if (kind === "completed" && turnSeq !== undefined) {
      if (threadState.lastPublishedTurnSeq === turnSeq) return;

      threadState.lastPublishedTurnSeq = turnSeq;
    }

    const notification: ChimeNotification = {
      id: randomUUID(),
      kind,
      threadId: thread.id,
      projectId: thread.projectId,
      ...(interactionId === undefined ? {} : { interactionId }),
      ...(turnSeq === undefined ? {} : { turnSeq }),
      timestamp: Date.now(),
    };

    if (config.deliveryMode === "client") {
      api.realtime.publish(NOTIFICATION_CHANNEL, { notification, config, soundVersions });
    } else if (serverPlaybackAvailable) {
      if (config.muteVisibleThread && clientPresence.isVisible(thread.id)) return;

      serverStorm.push({ notification, config });
    }
  }

  function latestTurnEvents(threadId: string) {
    return api.sdk.threads.events.list({
      threadId,
      limit: "1",
      order: "desc",
      types: ["turn/started", "turn/completed", "system/thread/interrupted"],
    });
  }

  async function sidebarAllowsCompletion(threadId: string): Promise<boolean> {
    const sidebar = await api.sdk.projects.sidebarBootstrap();

    const row = [
      ...sidebar.personalProject.threads,
      ...sidebar.projects.flatMap((project) => project.threads),
    ].find((thread) => thread.id === threadId);

    if (
      !row ||
      row.status !== "idle" ||
      row.runtime.displayStatus !== "idle" ||
      row.queuedWork !== "none" ||
      row.hasPendingInteraction ||
      row.latestAttentionAt <= (row.lastReadAt ?? 0) ||
      Object.values(row.activity).some((count) => count !== 0)
    ) {
      return false;
    }

    const attention = await api.sdk.experimental_attention.history({ threadId });

    if (
      attention.callbacks.length > 0 ||
      attention.questions.some((question) => question.state === "open")
    ) {
      return false;
    }

    const { plugins } = await api.sdk.plugins.list();

    const decisions = plugins.find(
      (candidate) => candidate.id === "decisions" && candidate.enabled,
    );

    if (!decisions) return true;

    if (decisions.status !== "running") return false;

    const index = await api.sdk.plugins.callRpc({
      pluginId: "decisions",
      method: "open_index",
      input: null,
      outputSchema: decisionThreadsSchema,
    });

    return !index.threads.some((thread) => thread.threadId === threadId && thread.count > 0);
  }

  async function completionTurn(threadId: string): Promise<number | null> {
    const current = await api.sdk.threads.get({ threadId });

    if (
      current.visibility === "hidden" ||
      current.archivedAt !== null ||
      current.deletedAt !== null ||
      current.status !== "idle" ||
      current.runtime.displayStatus !== "idle" ||
      current.queuedMessageCount > 0 ||
      current.activeBackgroundAgentCount > 0
    ) {
      return null;
    }

    const [events, goals, interactions] = await Promise.all([
      latestTurnEvents(threadId),
      api.sdk.threads.events.list({
        threadId,
        limit: "1",
        order: "desc",
        types: ["thread/goal/updated", "thread/goal/cleared"],
      }),
      api.sdk.threads.interactions.list({ threadId }),
    ]);

    if (classifyIdleEvent(events) !== "completed") return null;

    const goal = goals[0];

    if (goal?.type === "thread/goal/updated" && goal.data.status !== "complete") return null;

    if (interactions.some((interaction) => classifyPendingInteraction(interaction) !== null)) {
      return null;
    }

    if (!(await sidebarAllowsCompletion(threadId))) return null;

    return [...events].sort((left, right) => right.seq - left.seq)[0]?.seq ?? null;
  }

  async function isCompletionCurrent(notification: ChimeNotification): Promise<boolean> {
    return (
      notification.turnSeq !== undefined &&
      (await completionTurn(notification.threadId)) === notification.turnSeq
    );
  }

  async function runInteractionScan(threadId: string, generation: number): Promise<void> {
    try {
      while (isThreadGenerationCurrent(threadId, generation)) {
        const threadState = getThreadState(threadId);
        threadState.interactionScan = { kind: "scanning", generation };

        const [interactions, thread, attention] = await Promise.all([
          api.sdk.threads.interactions.list({ threadId }),
          api.sdk.threads.get({ threadId }),
          api.sdk.experimental_attention.history({ threadId }),
        ]);

        if (!isThreadGenerationCurrent(threadId, generation)) return;

        const previouslySeen = new Set(threadState.seenInteractions);
        const pendingIds = new Set<string>();
        const pendingSignatures = new Map<string, Set<string>>();

        for (const interaction of interactions) {
          const kind = classifyPendingInteraction(interaction);

          if (!kind) continue;

          pendingIds.add(interaction.id);
          const signature = interactionPromptSignature(kind, interaction);
          const signatureIds = pendingSignatures.get(signature) ?? new Set<string>();
          signatureIds.add(interaction.id);
          pendingSignatures.set(signature, signatureIds);

          if (!previouslySeen.has(interaction.id) && !threadState.seenInteractions.has(interaction.id)) {
            threadState.seenInteractions.add(interaction.id);

            if (recordActivePromptSignature(threadState, signature, interaction.id)) {
              await publishChimeNotification(kind, thread, interaction.id, undefined, generation);

              if (!isThreadGenerationCurrent(threadId, generation)) return;
            }
          }
        }

        for (const question of attention.questions) {
          const id = `question:${question.id}`;

          if (question.state !== "open" || pendingIds.has(id)) continue;

          pendingIds.add(id);

          if (
            !previouslySeen.has(id) &&
            !threadState.seenInteractions.has(id) &&
            Date.now() - question.createdAt <= QUESTION_FRESH_MS
          ) {
            threadState.seenInteractions.add(id);
            await publishChimeNotification("question", thread, id, undefined, generation);

            if (!isThreadGenerationCurrent(threadId, generation)) return;
          }
        }

        if (!isThreadGenerationCurrent(threadId, generation)) return;

        for (const id of threadState.seenInteractions) {
          if (!previouslySeen.has(id)) pendingIds.add(id);
        }
        threadState.seenInteractions = pendingIds;

        const nextActiveSignatures = new Map<string, Set<string>>();

        for (const [signature, ids] of threadState.activePromptSignatures) {
          const retainedIds = new Set<string>();

          for (const id of ids) {
            if (pendingIds.has(id)) retainedIds.add(id);
          }

          if (retainedIds.size > 0) nextActiveSignatures.set(signature, retainedIds);
        }

        for (const [signature, ids] of pendingSignatures) {
          const merged = nextActiveSignatures.get(signature) ?? new Set<string>();

          for (const id of ids) merged.add(id);

          nextActiveSignatures.set(signature, merged);
        }

        threadState.activePromptSignatures = nextActiveSignatures;

        if (!hasQueuedInteractionRescan(threadId)) return;
      }
    } finally {
      if (isThreadGenerationCurrent(threadId, generation)) {
        const threadState = getThreadState(threadId);
        threadState.interactionScan = { kind: "idle" };
      }
    }
  }

  function requestInteractionScan(threadId: string): void {
    if (lifecycle.kind === "disposed") return;

    const threadState = getThreadState(threadId);

    switch (threadState.interactionScan.kind) {
      case "idle":
        threadState.interactionScan = { kind: "scanning", generation: threadState.generation };
        void runInteractionScan(threadId, threadState.generation).catch((error) => {
          if (lifecycle.kind === "running") {
            api.log.warn(
              `interaction scan failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        });

        return;
      case "scanning":
        threadState.interactionScan = {
          kind: "scanning_rescan_queued",
          generation: threadState.generation,
        };

        return;
      case "scanning_rescan_queued":
        return;
      default:
        return assertNever(threadState.interactionScan);
    }
  }

  function settleVerification(
    threadId: string,
    generation: number,
    outcome: "published" | "pending" | "failed",
  ): boolean {
    if (!isThreadGenerationCurrent(threadId, generation)) return false;

    const threadState = getThreadState(threadId);
    const completion = threadState.completion;

    if (completion.kind !== "awaiting_verification" || completion.generation !== generation) {
      return false;
    }

    if (outcome === "published") {
      threadState.completion = { kind: "idle" };

      return false;
    }

    if (outcome === "failed") {
      threadState.completion = { kind: "awaiting_verification", generation, verifying: "none" };

      return false;
    }

    switch (completion.verifying) {
      case "in_flight_recheck":
        threadState.completion = {
          kind: "awaiting_verification",
          generation,
          verifying: "in_flight",
        };

        return true;
      case "in_flight":
      case "none":
        threadState.completion = { kind: "awaiting_verification", generation, verifying: "none" };

        return false;
      default:
        return assertNever(completion.verifying);
    }
  }

  async function runVerificationLoop(threadId: string, generation: number): Promise<void> {
    while (true) {
      if (!isThreadGenerationCurrent(threadId, generation)) return;

      let outcome: "published" | "pending" | "failed" = "pending";

      try {
        const turnSeq = await completionTurn(threadId);

        if (!isThreadGenerationCurrent(threadId, generation)) return;

        if (turnSeq !== null) {
          const currentThread = await api.sdk.threads.get({ threadId });

          if (!isThreadGenerationCurrent(threadId, generation)) return;

          await publishChimeNotification(
            "completed",
            currentThread,
            undefined,
            turnSeq,
            generation,
          );

          if (!isThreadGenerationCurrent(threadId, generation)) return;

          outcome = "published";
        }
      } catch (error) {
        if (!isThreadGenerationCurrent(threadId, generation)) return;

        api.log.warn(
          `completion verification failed; no sound: ${error instanceof Error ? error.message : String(error)}`,
        );
        outcome = "failed";
      }

      const shouldContinue = settleVerification(threadId, generation, outcome);

      if (!shouldContinue) return;
    }
  }

  function recheckCompletion(threadId: string): void {
    if (lifecycle.kind === "disposed") return;

    const threadState = getThreadState(threadId);

    switch (threadState.completion.kind) {
      case "idle":
      case "classifying_idle":
        return;
      case "awaiting_verification":
        switch (threadState.completion.verifying) {
          case "none": {
            const generation = threadState.completion.generation;
            threadState.completion = {
              kind: "awaiting_verification",
              generation,
              verifying: "in_flight",
            };
            void runVerificationLoop(threadId, generation);

            return;
          }
          case "in_flight":
            threadState.completion = {
              kind: "awaiting_verification",
              generation: threadState.completion.generation,
              verifying: "in_flight_recheck",
            };

            return;
          case "in_flight_recheck":
            return;
          default:
            return assertNever(threadState.completion.verifying);
        }
      default:
        return assertNever(threadState.completion);
    }
  }

  function resetThreadOnInvalidation(threadId: string, clearHistory: boolean): number | null {
    if (lifecycle.kind === "disposed") return null;

    const threadState = getThreadState(threadId);
    threadState.generation += 1;
    threadState.completion = { kind: "idle" };
    threadState.interactionScan = { kind: "idle" };

    if (clearHistory) {
      threadState.seenInteractions.clear();
      threadState.activePromptSignatures.clear();
      threadState.lastPublishedTurnSeq = undefined;
    }

    return threadState.generation;
  }

  api.events.on("thread.active", ({ thread }) => {
    if (isChildThread(thread)) return;

    const generation = resetThreadOnInvalidation(thread.id, false);

    if (generation === null) return;

    return publishChimeNotification("started", thread, undefined, undefined, generation);
  });

  api.events.on("thread.idle", async ({ thread }) => {
    if (lifecycle.kind === "disposed") return;

    if (thread.visibility === "hidden" || isChildThread(thread)) return;

    const threadState = getThreadState(thread.id);

    switch (threadState.completion.kind) {
      case "idle": {
        const generation = threadState.generation;
        threadState.completion = { kind: "classifying_idle", generation };

        try {
          const events = await latestTurnEvents(thread.id);

          if (!isThreadGenerationCurrent(thread.id, generation)) return;

          if (threadState.completion.kind !== "classifying_idle") return;

          const kind = classifyIdleEvent(events);

          if (kind === "cancelled") {
            threadState.completion = { kind: "idle" };
            await publishChimeNotification(kind, thread, undefined, undefined, generation);

            return;
          }

          if (kind === "completed") {
            threadState.completion = {
              kind: "awaiting_verification",
              generation,
              verifying: "in_flight",
            };
            await runVerificationLoop(thread.id, generation);

            return;
          }

          threadState.completion = { kind: "idle" };
        } catch (error) {
          if (!isThreadGenerationCurrent(thread.id, generation)) return;

          if (threadState.completion.kind === "classifying_idle") {
            threadState.completion = { kind: "idle" };
          }

          api.log.warn(
            `completion verification failed; no sound: ${error instanceof Error ? error.message : String(error)}`,
          );
        }

        return;
      }
      case "classifying_idle":
        return;
      case "awaiting_verification":
        recheckCompletion(thread.id);

        return;
      default:
        return assertNever(threadState.completion);
    }
  });

  api.events.on("thread.failed", ({ thread }) => {
    if (lifecycle.kind === "disposed" || isChildThread(thread)) return;

    const generation = getThreadState(thread.id).generation;

    return publishChimeNotification("failed", thread, undefined, undefined, generation);
  });

  api.events.on("interaction.pending", ({ thread, interaction }) => {
    if (lifecycle.kind === "disposed" || isChildThread(thread)) return;

    const kind = classifyPendingInteraction(interaction);

    if (!kind) return;

    const threadState = getThreadState(thread.id);

    if (threadState.seenInteractions.has(interaction.id)) return;

    threadState.seenInteractions.add(interaction.id);
    const signature = interactionPromptSignature(kind, interaction);

    if (!recordActivePromptSignature(threadState, signature, interaction.id)) {
      return;
    }

    return publishChimeNotification(
      kind,
      thread,
      interaction.id,
      undefined,
      threadState.generation,
    );
  });

  api.events.on("thread.archived", ({ thread }) => {
    resetThreadOnInvalidation(thread.id, true);
  });

  api.events.on("thread.deleted", ({ thread }) => {
    resetThreadOnInvalidation(thread.id, true);
  });

  const unsubscribe = api.sdk.subscribe({
    event: "thread:changed",
    callback: (event) => {
      if (lifecycle.kind === "disposed" || !event.id) return;

      if (
        event.metadata?.backgroundActivityChanged ||
        event.changes.some((change) =>
          ["status-changed", "queue-changed", "interactions-changed", "events-appended"].includes(
            change,
          ),
        )
      ) {
        recheckCompletion(event.id);
      }

      if (!event.changes.includes("interactions-changed")) return;

      requestInteractionScan(event.id);
    },
  });

  api.onDispose(unsubscribe);
  api.onDispose(() => {
    lifecycle = { kind: "disposed" };
    serverStorm.dispose();
    threadStates.clear();
  });

  api.rpc.register(rpcContract, {
    async nativeSound({ kind, projectId }) {
      const config = await loadConfig(api);
      const audible =
        config.enabled &&
        config.deliveryMode === "client" &&
        config.volume > 0 &&
        config.eventEnabled[kind] &&
        !config.mutedProjectIds.includes(projectId);
      return { sound: audible ? config.eventSounds[kind] : null };
    },
    async getConfig() {
      const projects = await api.sdk.projects.list({ includePersonal: true });

      return {
        config: await loadConfig(api),
        projects: projects.map(({ id, name }) => ({ id, name })),
        serverPlaybackAvailable,
      };
    },
    async updateConfig(input) {
      const config = normalizeConfig(input);
      await api.storage.kv.set("config", config);

      return { config };
    },
    async previewServer({ soundId }) {
      if (!serverPlaybackAvailable) {
        return { ok: false, error: "Server playback requires macOS and /usr/bin/afplay." };
      }

      const config = await loadConfig(api);

      try {
        await playServerSound(soundId, config.volume);

        return { ok: true, error: null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  });

  api.http.route("GET", "/completion", async (context) => {
    const threadId = context.req.query("threadId");
    const turnSeqText = context.req.query("turnSeq") ?? "";

    if (!threadId || !/^\d+$/.test(turnSeqText)) return context.json({ play: false }, 400);

    const turnSeq = Number(turnSeqText);

    if (!Number.isSafeInteger(turnSeq)) return context.json({ play: false }, 400);

    return context.json({ play: (await completionTurn(threadId)) === turnSeq });
  });

  api.http.route("GET", "/presence", (context) => {
    const clientId = context.req.query("client");

    if (clientId) clientPresence.update(clientId, context.req.query("visibleThread") || null);

    return new Response(null, { status: 204 });
  });

  for (const soundId of SOUND_IDS) {
    api.http.route(
      "GET",
      `/sound-${soundId}`,
      () =>
        new Response(new Uint8Array(readSoundAsset(soundId)), {
          headers: {
            "content-type": "audio/wav",
            "cache-control": "public, max-age=31536000, immutable",
          },
        }),
    );
  }

  api.log.info(`loaded; server playback ${serverPlaybackAvailable ? "available" : "unavailable"}`);
}
