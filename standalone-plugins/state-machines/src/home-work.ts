import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { summarizeThreadEvents } from "./actions/omnyo-adapter.js";
import type { Invocation } from "./data/records.js";
import type { StateMachineService } from "./service.js";
import { extractContextSubject, formatStepThreadTitle } from "./subject.js";

const syncEveryMs = 60_000;

const signalLeaseMs = 5 * 60_000;

const leaseRefreshThresholdMs = 3 * 60_000;

const missingThreadTtlMs = 24 * 60 * 60_000;

const failureDetailLimit = 1_500;

type HomeWorkSdk = Pick<PluginApi["sdk"], "threads" | "experimental_inbox">;

type HomeWorkLog = Pick<PluginApi["log"], "warn">;

type RunnerState =
  | { kind: "stopped" }
  | {
      kind: "running";
      interval: ReturnType<typeof setInterval>;
      debounce: ReturnType<typeof setTimeout> | null;
    };

type PublishWorkSignals = Extract<
  Parameters<PluginApi["sdk"]["threads"]["experimental_publishWork"]>[0]["contribution"],
  { kind: "signals" }
>["signals"];

interface PublishedSnapshot {
  digest: string;
  publishedAt: number;
}

const publishErrorSchema = z
  .object({
    status: z.number().optional(),
    message: z.string().optional(),
    body: z.object({ status: z.number().optional(), message: z.string().optional() }).optional(),
  })
  .loose();

const publishErrorStatusSchema = publishErrorSchema.transform(
  (parsed) => parsed.status ?? parsed.body?.status ?? null,
);

function isUnsupportedSignalsSchemaFailure(status: number | null, message: string): boolean {
  if (status === 400) return true;

  return /unrecognized_keys|handledChildThreadIds|notices|invalid_request/i.test(message);
}

/** Suggests the most direct next step for a skipped state-machine invocation failure. */
export function skippedStepNextAction(reason: string): string {
  if (/hardware key|re-authenticate|cyberPolicy|unauthorized|authentication|session/i.test(reason))
    return "Re-authenticate the provider session with your hardware key, then retry the failed step or dismiss.";

  if (/rate limit|quota|capacity|overloaded/i.test(reason))
    return "Wait for provider capacity to recover, then retry the failed step or dismiss.";

  return "Inspect the failed step chat for details, then retry it or dismiss this warning.";
}

/**
 * Publishes live State Machines home-thread work signals (`waits`, `handledChildThreadIds`,
 * and `notices`) so handled skipped steps never falsely fail the home coordinator thread while
 * keeping exact failure context and 1-click Dismiss/Retry controls visible.
 */
export class HomeWorkSync {
  private readonly published = new Map<string, PublishedSnapshot>();
  private readonly missingThreads = new Map<string, number>();
  private runner: RunnerState = { kind: "stopped" };
  private inFlight: Promise<void> | null = null;
  private rerunRequested = false;

  constructor(
    private readonly sdk: HomeWorkSdk,
    private readonly log: HomeWorkLog,
    private readonly service: StateMachineService,
    private readonly clock: () => number = Date.now,
  ) {}

  async run(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;

    const interval = setInterval(() => void this.sync(), syncEveryMs);
    this.runner = { kind: "running", interval, debounce: null };
    void this.sync();

    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });

    if (this.runner.kind === "running") {
      clearInterval(this.runner.interval);

      if (this.runner.debounce !== null) clearTimeout(this.runner.debounce);
    }

    this.runner = { kind: "stopped" };
  }

  schedule(): void {
    if (this.runner.kind !== "running" || this.runner.debounce !== null) return;

    const debounce = setTimeout(() => {
      if (this.runner.kind === "running") {
        this.runner = { ...this.runner, debounce: null };
        void this.sync();
      }
    }, 250);

    this.runner = { ...this.runner, debounce };
  }

  async sync(): Promise<void> {
    if (this.inFlight !== null) {
      this.rerunRequested = true;

      return this.inFlight;
    }

    const work = this.runSyncLoop().finally(() => {
      this.inFlight = null;
    });

    this.inFlight = work;

    return work;
  }

  private async runSyncLoop(): Promise<void> {
    do {
      this.rerunRequested = false;
      await this.syncOnce();
    } while (this.rerunRequested);
  }

  private async resolveFailureReason(invocation: Invocation): Promise<string | null> {
    const existing = invocation.failureReason?.trim();

    if (existing) return existing;

    if (!invocation.threadId) return null;

    let reason: string | null = null;

    try {
      const response = await this.sdk.experimental_inbox.failures({
        threadId: invocation.threadId,
      });

      const match = response.failures.find((entry) => entry.reason.trim().length > 0);
      reason = match?.reason.trim() ?? null;
    } catch {
      reason = null;
    }

    if (!reason) {
      try {
        const events = await this.sdk.threads.events.list({
          threadId: invocation.threadId,
          types: ["provider/error", "system/error", "turn/completed"],
          order: "desc",
          limit: "5",
        });

        reason = summarizeThreadEvents(events).reason;
      } catch {
        reason = null;
      }
    }

    if (reason) this.service.cacheInvocationFailureReason(invocation.invocationId, reason);

    return reason;
  }

  /** Clears missing-thread tombstones for a specific home thread or all threads. */
  resetMissingThreads(homeThreadId?: string): void {
    if (homeThreadId === undefined) this.missingThreads.clear();
    else this.missingThreads.delete(homeThreadId);
  }

  private tombstoneMissingThread(homeThreadId: string, now: number): void {
    this.missingThreads.set(homeThreadId, now + missingThreadTtlMs);
    this.published.delete(homeThreadId);
    this.log.warn(
      `Home thread ${homeThreadId} returned HTTP 404; pausing home work publishing for 24h.`,
    );
  }

  private async syncOnce(): Promise<void> {
    const homes = this.service.listHomeInstances();
    const now = this.clock();

    const activeHomeThreadIds = new Set(
      homes
        .map(({ instance }) => instance.homeThreadId)
        .filter((value): value is string => Boolean(value)),
    );

    for (const [threadId, skipUntilMs] of this.missingThreads) {
      if (!activeHomeThreadIds.has(threadId) || now >= skipUntilMs) {
        this.missingThreads.delete(threadId);
      }
    }

    for (const { instance, machineName, summary } of homes) {
      const homeThreadId = instance.homeThreadId;

      if (!homeThreadId) continue;

      if (now < (this.missingThreads.get(homeThreadId) ?? 0)) continue;

      const skipped = this.service.listSkippedInvocations(instance.instanceId);

      if (
        instance.lifecycle !== "running" &&
        instance.lifecycle !== "paused" &&
        instance.lifecycle !== "stopping" &&
        skipped.length === 0 &&
        !this.published.has(homeThreadId)
      ) {
        continue;
      }

      const handledChildThreadIds = [
        ...new Set(
          skipped.map((inv) => inv.threadId).filter((value): value is string => value !== null),
        ),
      ];

      const undismissed = skipped.filter((inv) => inv.dismissedAt === null);

      const notices: NonNullable<PublishWorkSignals["notices"]> = [];

      for (const invocation of undismissed) {
        if (!invocation.threadId) continue;

        const reason = await this.resolveFailureReason(invocation);

        const text = (
          reason ?? `Step ended (${invocation.status}) and was skipped by state machine recovery.`
        ).slice(0, failureDetailLimit);

        const subject = extractContextSubject(invocation.context);
        const title = `${formatStepThreadTitle(invocation.state.title, subject, invocation.attempt)} skipped`;

        notices.push({
          id: `sm-skip:${invocation.invocationId}`,
          severity: "warning",
          code: "step-skipped",
          title: title.slice(0, 300),
          text,
          sourceId: invocation.threadId,
          next: skippedStepNextAction(text),
          action: {
            pluginId: "state-machines",
            kind: "dismiss-skipped",
            refId: `${instance.instanceId}:${invocation.invocationId}`,
          },
        });
      }

      const waits: PublishWorkSignals["waits"] =
        instance.lifecycle === "running" && instance.phase === "waiting"
          ? [
              {
                id: instance.entryId,
                reason: summary,
                actor: {
                  kind: "external",
                  id: instance.instanceId,
                  label: machineName,
                },
              },
            ]
          : [];

      const digest = JSON.stringify({ waits, handledChildThreadIds, notices });
      const prior = this.published.get(homeThreadId);

      if (prior && prior.digest === digest && now - prior.publishedAt < leaseRefreshThresholdMs) {
        continue;
      }

      const baseSignals: PublishWorkSignals = {
        complete: true,
        validUntil: now + signalLeaseMs,
        activity: [],
        waits,
        failures: [],
        postponement: null,
      };

      const fullSignals: PublishWorkSignals = { ...baseSignals };

      if (handledChildThreadIds.length > 0)
        fullSignals.handledChildThreadIds = handledChildThreadIds;

      if (notices.length > 0) fullSignals.notices = notices;

      try {
        await this.sdk.threads.experimental_publishWork({
          threadId: homeThreadId,
          pluginId: "state-machines",
          contribution: { kind: "signals", signals: fullSignals },
        });
        this.published.set(homeThreadId, { digest, publishedAt: now });
        this.missingThreads.delete(homeThreadId);
      } catch (error) {
        const parsedStatus = publishErrorStatusSchema.safeParse(error);
        const status = parsedStatus.success ? parsedStatus.data : null;
        const message = error instanceof Error ? error.message : String(error);

        if (status === 404) {
          this.tombstoneMissingThread(homeThreadId, now);
          continue;
        }

        if (
          isUnsupportedSignalsSchemaFailure(status, message) &&
          (handledChildThreadIds.length > 0 || notices.length > 0)
        ) {
          try {
            await this.sdk.threads.experimental_publishWork({
              threadId: homeThreadId,
              pluginId: "state-machines",
              contribution: { kind: "signals", signals: baseSignals },
            });
            this.published.set(homeThreadId, { digest, publishedAt: now });
            this.missingThreads.delete(homeThreadId);
            continue;
          } catch (fallbackError) {
            const fallbackStatus = publishErrorStatusSchema.safeParse(fallbackError);

            if (fallbackStatus.success && fallbackStatus.data === 404) {
              this.tombstoneMissingThread(homeThreadId, now);
              continue;
            }

            this.log.warn(
              `State machine home work publish fallback failed for ${homeThreadId}: ${String(fallbackError)}`,
            );
            continue;
          }
        }

        this.log.warn(
          `State machine home work publish failed for ${homeThreadId}: ${String(error)}`,
        );
      }
    }
  }
}
