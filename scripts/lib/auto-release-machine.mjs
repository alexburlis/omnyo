export const AUTO_RELEASE_CHANNELS = Object.freeze([
  "public-hot",
  "omnyo-landing",
  "omnyo-demo",
  "omnyo-relay",
]);

export const DEFAULT_DEBOUNCE_MS = 60_000;

export const DEFAULT_POLL_MS = 15_000;

export const DEFAULT_CI_APPEAR_GRACE_MS = 180_000;

export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

export const DEFAULT_PREEMPT_RETRY_DELAY_MS = 60_000;

export const DEFAULT_MAX_PREEMPT_RETRIES = 6;

export const HISTORY_LIMIT = 25;

export function createInitialModel({
  lastHandledSha = null,
  lastRelayAssetsSha = null,
} = {}) {
  return {
    schema: 1,
    phase: { kind: "idle" },
    observedMainSha: lastHandledSha,
    lastHandledSha,
    lastFailedSha: null,
    lastFailureReason: null,
    lastRelayAssetsSha,
    consecutiveFailures: 0,
    preemptRetries: 0,
    pausedByOwner: false,
    pausedReason: null,
    history: [],
  };
}

function appendHistory(history, entry) {
  const next = [...history, entry];

  return next.length > HISTORY_LIMIT
    ? next.slice(next.length - HISTORY_LIMIT)
    : next;
}

function startDebouncing(model, sha, nowMs, debounceMs, extra = {}) {
  return {
    ...model,
    ...extra,
    observedMainSha: sha,
    phase: {
      kind: "debouncing",
      targetSha: sha,
      firstSeenAtMs: nowMs,
      lastChangedAtMs: nowMs,
      deadlineMs: nowMs + debounceMs,
    },
  };
}

export function reduceAutoRelease(model, event, config = {}) {
  const debounceMs = config.debounceMs ?? DEFAULT_DEBOUNCE_MS;

  const maxConsecutiveFailures =
    config.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;

  switch (event.type) {
    case "main_observed": {
      const { sha, nowMs } = event;
      const base = { ...model, observedMainSha: sha };

      if (model.pausedByOwner || model.phase.kind === "paused") {
        return { model: base, effects: [] };
      }

      switch (model.phase.kind) {
        case "idle": {
          if (sha === model.lastHandledSha || sha === model.lastFailedSha) {
            return { model: base, effects: [] };
          }

          return {
            model: startDebouncing(base, sha, nowMs, debounceMs, {
              preemptRetries: 0,
            }),
            effects: [],
          };
        }

        case "debouncing": {
          if (sha !== model.phase.targetSha) {
            return {
              model: {
                ...base,
                preemptRetries: 0,
                phase: {
                  kind: "debouncing",
                  targetSha: sha,
                  firstSeenAtMs: model.phase.firstSeenAtMs,
                  lastChangedAtMs: nowMs,
                  deadlineMs: nowMs + debounceMs,
                },
              },
              effects: [],
            };
          }

          if (nowMs >= model.phase.deadlineMs) {
            return {
              model: {
                ...base,
                phase: {
                  kind: "waiting_ci",
                  targetSha: sha,
                  startedAtMs: nowMs,
                  lastStatus: "checking",
                },
              },
              effects: [{ type: "check_ci", sha }],
            };
          }

          return { model: base, effects: [] };
        }

        case "waiting_ci": {
          if (sha !== model.phase.targetSha) {
            return {
              model: startDebouncing(base, sha, nowMs, debounceMs, {
                preemptRetries: 0,
              }),
              effects: [],
            };
          }

          return { model: base, effects: [{ type: "check_ci", sha }] };
        }

        case "preparing": {
          if (sha !== model.phase.targetSha) {
            const supersededSha = model.phase.targetSha;

            return {
              model: startDebouncing(base, sha, nowMs, debounceMs, {
                preemptRetries: 0,
                history: appendHistory(model.history, {
                  sha: supersededSha,
                  outcome: "superseded_preparing",
                  supersededBySha: sha,
                  startedAtMs: model.phase.startedAtMs,
                  finishedAtMs: nowMs,
                }),
              }),
              effects: [
                {
                  type: "abort_prepare",
                  sha: supersededSha,
                  supersededBySha: sha,
                },
                {
                  type: "cleanup_run",
                  sha: supersededSha,
                  reason: "superseded",
                },
              ],
            };
          }

          return { model: base, effects: [] };
        }

        case "publishing": {
          if (
            sha !== model.phase.targetSha &&
            model.phase.supersededBySha !== sha
          ) {
            return {
              model: {
                ...base,
                phase: { ...model.phase, supersededBySha: sha },
              },
              effects: [],
            };
          }

          return { model: base, effects: [] };
        }

        default: {
          return { model: base, effects: [] };
        }
      }
    }

    case "ci_checked": {
      if (
        model.phase.kind !== "waiting_ci" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      if (event.status === "pending") {
        return {
          model: {
            ...model,
            phase: { ...model.phase, lastStatus: event.reason ?? "pending" },
          },
          effects: [],
        };
      }

      if (event.status === "green") {
        return {
          model: {
            ...model,
            phase: {
              kind: "preparing",
              targetSha: event.sha,
              startedAtMs: event.nowMs,
              step: "planning",
            },
          },
          effects: [{ type: "start_prepare", sha: event.sha }],
        };
      }

      return {
        model: {
          ...model,
          lastFailedSha: event.sha,
          lastFailureReason: event.reason ?? "CI failed",
          phase: { kind: "idle" },
          history: appendHistory(model.history, {
            sha: event.sha,
            outcome: "ci_failed",
            reason: event.reason ?? "CI failed",
            startedAtMs: model.phase.startedAtMs,
            finishedAtMs: event.nowMs,
          }),
        },
        effects: [],
      };
    }

    case "prepare_noop": {
      if (
        model.phase.kind !== "preparing" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      return {
        model: {
          ...model,
          lastHandledSha: event.sha,
          lastFailedSha: null,
          lastFailureReason: null,
          consecutiveFailures: 0,
          preemptRetries: 0,
          phase: { kind: "idle" },
          history: appendHistory(model.history, {
            sha: event.sha,
            outcome: "noop",
            reason: event.reason ?? "no changed auto-release channels",
            startedAtMs: model.phase.startedAtMs,
            finishedAtMs: event.nowMs,
          }),
        },
        effects: [{ type: "cleanup_run", sha: event.sha, reason: "noop" }],
      };
    }

    case "prepare_succeeded": {
      if (
        model.phase.kind !== "preparing" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      if (!Array.isArray(event.channels) || event.channels.length === 0) {
        return reduceAutoRelease(
          model,
          {
            type: "prepare_noop",
            sha: event.sha,
            reason: "no changed auto-release channels",
            nowMs: event.nowMs,
          },
          config,
        );
      }

      const [first, ...rest] = event.channels;

      return {
        model: {
          ...model,
          phase: {
            kind: "publishing",
            targetSha: event.sha,
            startedAtMs: event.nowMs,
            activeChannel: first,
            completedChannels: [],
            pendingChannels: rest,
            supersededBySha: null,
          },
        },
        effects: [
          { type: "start_publish_channel", sha: event.sha, channel: first },
        ],
      };
    }

    case "prepare_preempted": {
      if (
        model.phase.kind !== "preparing" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      const reason = event.reason ?? "prepare preempted";

      if (model.pausedByOwner) {
        return {
          model: {
            ...model,
            preemptRetries: 0,
            phase: {
              kind: "paused",
              reason: model.pausedReason ?? "Paused by owner",
              pausedAtMs: event.nowMs,
              failedSha: null,
            },
            history: appendHistory(model.history, {
              sha: event.sha,
              outcome: "paused_preparing",
              reason,
              startedAtMs: model.phase.startedAtMs,
              finishedAtMs: event.nowMs,
            }),
          },
          effects: [{ type: "cleanup_run", sha: event.sha, reason: "paused" }],
        };
      }

      const nextRetries = (model.preemptRetries ?? 0) + 1;

      const maxPreemptRetries =
        config.maxPreemptRetries ?? DEFAULT_MAX_PREEMPT_RETRIES;

      const retryDelayMs =
        config.preemptRetryDelayMs ??
        config.debounceMs ??
        DEFAULT_PREEMPT_RETRY_DELAY_MS;

      if (nextRetries > maxPreemptRetries) {
        return reduceAutoRelease(
          { ...model, preemptRetries: 0 },
          {
            type: "prepare_failed",
            sha: event.sha,
            reason: `Preempted ${nextRetries} times without completing: ${reason}`,
            nowMs: event.nowMs,
          },
          config,
        );
      }

      return {
        model: startDebouncing(model, event.sha, event.nowMs, retryDelayMs, {
          preemptRetries: nextRetries,
          history: appendHistory(model.history, {
            sha: event.sha,
            outcome: "prepare_preempted",
            attempt: nextRetries,
            reason,
            startedAtMs: model.phase.startedAtMs,
            finishedAtMs: event.nowMs,
          }),
        }),
        effects: [
          { type: "cleanup_run", sha: event.sha, reason: "prepare_preempted" },
        ],
      };
    }

    case "prepare_failed": {
      if (
        model.phase.kind !== "preparing" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      const consecutiveFailures = model.consecutiveFailures + 1;
      const reason = event.reason ?? "prepare failed";
      const tripped = consecutiveFailures >= maxConsecutiveFailures;

      return {
        model: {
          ...model,
          consecutiveFailures,
          preemptRetries: 0,
          lastFailedSha: event.sha,
          lastFailureReason: reason,
          phase: tripped
            ? {
                kind: "paused",
                reason: `Paused after ${consecutiveFailures} consecutive failures: ${reason}`,
                pausedAtMs: event.nowMs,
                failedSha: event.sha,
              }
            : { kind: "idle" },
          history: appendHistory(model.history, {
            sha: event.sha,
            outcome: "prepare_failed",
            reason,
            startedAtMs: model.phase.startedAtMs,
            finishedAtMs: event.nowMs,
          }),
        },
        effects: [
          { type: "cleanup_run", sha: event.sha, reason: "prepare_failed" },
        ],
      };
    }

    case "publish_channel_succeeded": {
      if (
        model.phase.kind !== "publishing" ||
        model.phase.targetSha !== event.sha ||
        model.phase.activeChannel !== event.channel
      ) {
        return { model, effects: [] };
      }

      const completed = [...model.phase.completedChannels, event.channel];

      const lastRelayAssetsSha = event.relayAssetsUploaded
        ? event.sha
        : model.lastRelayAssetsSha;

      if (model.pausedByOwner) {
        return {
          model: {
            ...model,
            lastRelayAssetsSha,
            phase: {
              kind: "paused",
              reason: model.pausedReason ?? "Paused by owner",
              pausedAtMs: event.nowMs,
              failedSha: null,
            },
            history: appendHistory(model.history, {
              sha: event.sha,
              outcome: "paused_after_channel",
              channels: completed,
              startedAtMs: model.phase.startedAtMs,
              finishedAtMs: event.nowMs,
            }),
          },
          effects: [{ type: "cleanup_run", sha: event.sha, reason: "paused" }],
        };
      }

      if (model.phase.supersededBySha) {
        const nextSha = model.phase.supersededBySha;

        return {
          model: startDebouncing(
            {
              ...model,
              lastRelayAssetsSha,
              preemptRetries: 0,
              history: appendHistory(model.history, {
                sha: event.sha,
                outcome: "superseded_publishing",
                channels: completed,
                supersededBySha: nextSha,
                startedAtMs: model.phase.startedAtMs,
                finishedAtMs: event.nowMs,
              }),
            },
            nextSha,
            event.nowMs,
            debounceMs,
          ),
          effects: [
            { type: "cleanup_run", sha: event.sha, reason: "superseded" },
          ],
        };
      }

      if (model.phase.pendingChannels.length > 0) {
        const [nextChannel, ...rest] = model.phase.pendingChannels;

        return {
          model: {
            ...model,
            lastRelayAssetsSha,
            phase: {
              ...model.phase,
              activeChannel: nextChannel,
              completedChannels: completed,
              pendingChannels: rest,
            },
          },
          effects: [
            {
              type: "start_publish_channel",
              sha: event.sha,
              channel: nextChannel,
            },
          ],
        };
      }

      return {
        model: {
          ...model,
          lastHandledSha: event.sha,
          lastRelayAssetsSha,
          lastFailedSha: null,
          lastFailureReason: null,
          consecutiveFailures: 0,
          preemptRetries: 0,
          phase: { kind: "idle" },
          history: appendHistory(model.history, {
            sha: event.sha,
            outcome: "published",
            channels: completed,
            startedAtMs: model.phase.startedAtMs,
            finishedAtMs: event.nowMs,
          }),
        },
        effects: [{ type: "cleanup_run", sha: event.sha, reason: "published" }],
      };
    }

    case "publish_channel_failed": {
      if (
        model.phase.kind !== "publishing" ||
        model.phase.targetSha !== event.sha
      ) {
        return { model, effects: [] };
      }

      const consecutiveFailures = model.consecutiveFailures + 1;
      const reason = event.reason ?? "publish failed";
      const tripped = consecutiveFailures >= maxConsecutiveFailures;

      const history = appendHistory(model.history, {
        sha: event.sha,
        outcome: "publish_failed",
        channels: model.phase.completedChannels,
        failedChannel: event.channel,
        reason,
        startedAtMs: model.phase.startedAtMs,
        finishedAtMs: event.nowMs,
      });

      const effects = [
        { type: "cleanup_run", sha: event.sha, reason: "publish_failed" },
      ];

      if (tripped || model.pausedByOwner) {
        return {
          model: {
            ...model,
            consecutiveFailures,
            preemptRetries: 0,
            lastFailedSha: event.sha,
            lastFailureReason: reason,
            history,
            phase: {
              kind: "paused",
              reason: tripped
                ? `Paused after ${consecutiveFailures} consecutive failures: ${reason}`
                : (model.pausedReason ?? "Paused by owner"),
              pausedAtMs: event.nowMs,
              failedSha: event.sha,
            },
          },
          effects,
        };
      }

      if (model.phase.supersededBySha) {
        return {
          model: startDebouncing(
            {
              ...model,
              consecutiveFailures,
              preemptRetries: 0,
              lastFailedSha: event.sha,
              lastFailureReason: reason,
              history,
            },
            model.phase.supersededBySha,
            event.nowMs,
            debounceMs,
          ),
          effects,
        };
      }

      return {
        model: {
          ...model,
          consecutiveFailures,
          preemptRetries: 0,
          lastFailedSha: event.sha,
          lastFailureReason: reason,
          history,
          phase: { kind: "idle" },
        },
        effects,
      };
    }

    case "pause": {
      const reason = event.reason ?? "Paused by owner";

      if (model.phase.kind === "preparing") {
        return {
          model: {
            ...model,
            pausedByOwner: true,
            pausedReason: reason,
            phase: {
              kind: "paused",
              reason,
              pausedAtMs: event.nowMs,
              failedSha: null,
            },
            history: appendHistory(model.history, {
              sha: model.phase.targetSha,
              outcome: "paused_preparing",
              reason,
              startedAtMs: model.phase.startedAtMs,
              finishedAtMs: event.nowMs,
            }),
          },
          effects: [
            {
              type: "abort_prepare",
              sha: model.phase.targetSha,
              supersededBySha: null,
            },
            {
              type: "cleanup_run",
              sha: model.phase.targetSha,
              reason: "paused",
            },
          ],
        };
      }

      if (model.phase.kind === "publishing") {
        return {
          model: {
            ...model,
            pausedByOwner: true,
            pausedReason: reason,
          },
          effects: [],
        };
      }

      return {
        model: {
          ...model,
          pausedByOwner: true,
          pausedReason: reason,
          phase: {
            kind: "paused",
            reason,
            pausedAtMs: event.nowMs,
            failedSha:
              model.phase.kind === "paused" ? model.phase.failedSha : null,
          },
        },
        effects: [],
      };
    }

    case "resume": {
      return {
        model: {
          ...model,
          pausedByOwner: false,
          pausedReason: null,
          consecutiveFailures: 0,
          preemptRetries: 0,
          lastFailedSha: null,
          lastFailureReason: null,
          phase: model.phase.kind === "paused" ? { kind: "idle" } : model.phase,
        },
        effects: [],
      };
    }

    default: {
      return { model, effects: [] };
    }
  }
}
