import { describe, expect, it } from "vitest";
import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import {
  formatAppUpdateRevision,
  formatAppUpdateTarget,
  promptableServerUpdate,
  runningThreadsWarning,
  serverUpdatePromptTitle,
  omnyoUpdateNowState,
  appUpdateProgressLabel,
  updateNowDescription,
} from "./app-update-presentation";

describe("app update presentation", () => {
  it("offers an explicit update during an indefinite wait for idle", () => {
    const status: SystemAppUpdateStatus = {
      activity: { phase: "idle" },
      available: {
        activation: "idle-only",
        channel: "private",
        commit: null,
        commitCount: null,
        subjects: [],
        version: "0.46.244+private.1",
      },
      blocked: null,
      current: { commit: null, version: "0.46.243+private.1" },
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 2,
      support: { kind: "supported", mode: "private" },
    };

    expect(omnyoUpdateNowState(status)).toBe("offer");
    expect(updateNowDescription(status)).toBe(
      "2 chats pause now and resume automatically after restart.",
    );

    const pending: SystemAppUpdateStatus = {
      ...status,
      installsWhenIdle: true,
      activity: {
        phase: "preparing",
        code: null,
        output: [],
        startedAt: "2026-11-03T12:00:00Z",
        step: "Waiting for idle",
        targetVersion: "0.46.244+private.1",
      },
    };

    expect(appUpdateProgressLabel(pending)).toBe("Waiting for idle");
    expect(
      appUpdateProgressLabel({
        ...pending,
        activity: {
          ...pending.activity,
          phase: "preparing",
          step: "Draining for restart",
          code: null,
          output: [],
          startedAt: "2026-11-03T12:00:00Z",
          targetVersion: "0.46.244+private.1",
        },
      }),
    ).toBe("Draining for restart");
    expect(omnyoUpdateNowState(pending)).toBe("offer");
    expect(omnyoUpdateNowState({ ...pending, installsWhenIdle: false })).toBe(
      "updating",
    );
  });
  it("labels source revisions with a short commit", () => {
    expect(
      formatAppUpdateRevision({ commit: "abcdef1234567", version: "1.0.0" }),
    ).toBe("abcdef1");
    expect(
      formatAppUpdateTarget({
        channel: "main",
        commit: "abcdef1234567",
        commitCount: 1,
        subjects: [],
        version: "1.0.0",
      }),
    ).toBe("abcdef1 (+1 commit)");
  });

  it("warns in the singular and plural", () => {
    expect(runningThreadsWarning(1)).toBe(
      "1 thread is running. Updating restarts Omnyo and interrupts it.",
    );
    expect(runningThreadsWarning(3)).toBe(
      "3 threads are running. Updating restarts Omnyo and interrupts them.",
    );
  });

  it("formats server update prompt titles", () => {
    expect(serverUpdatePromptTitle("0.46.244")).toBe(
      "Server 0.46.244 available",
    );
  });

  it("gates promptableServerUpdate on actionable idle unblocked status without pause, pending result, or current failure", () => {
    const base: SystemAppUpdateStatus = {
      activity: { phase: "idle" },
      available: {
        activation: "idle-only",
        channel: "public",
        commit: null,
        commitCount: null,
        subjects: [],
        version: "0.46.244",
      },
      blocked: null,
      current: { commit: null, version: "0.46.243" },
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "public" },
    };

    expect(promptableServerUpdate(base)).toEqual(base.available);
    expect(promptableServerUpdate(undefined)).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        support: { kind: "unsupported", reason: "desktop" },
      }),
    ).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        support: { kind: "supported", mode: "source" },
      }),
    ).toBeNull();
    expect(promptableServerUpdate({ ...base, available: null })).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        blocked: { reason: "update-unreadable", message: "Unreadable" },
      }),
    ).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        activity: {
          phase: "draining",
          startedAt: "2026-12-28T10:00:00.000Z",
          stopsRunningChatsAt: "2026-12-28T10:05:00.000Z",
          targetVersion: "0.46.244",
        },
      }),
    ).toBeNull();
    expect(
      promptableServerUpdate({ ...base, newTurnsPausedForUpdate: true }),
    ).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        lastResult: {
          acknowledged: false,
          finishedAt: "2026-12-28T10:00:00.000Z",
          from: { commit: null, version: "0.46.242" },
          id: "res-1",
          logTail: [],
          message: null,
          outcome: "updated",
          phase: null,
          to: { commit: null, version: "0.46.243" },
        },
      }),
    ).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        lastResult: {
          acknowledged: true,
          finishedAt: "2026-12-28T10:00:00.000Z",
          from: { commit: null, version: "0.46.243" },
          id: "res-2",
          logTail: [],
          message: "boom",
          outcome: "failed",
          phase: "install",
          to: { commit: null, version: "0.46.244" },
        },
      }),
    ).toBeNull();
    expect(
      promptableServerUpdate({
        ...base,
        lastResult: {
          acknowledged: true,
          finishedAt: "2026-12-28T10:00:00.000Z",
          from: { commit: null, version: "0.46.242" },
          id: "res-3",
          logTail: [],
          message: "old failure",
          outcome: "failed",
          phase: "install",
          to: { commit: null, version: "0.46.243" },
        },
      }),
    ).toEqual(base.available);
  });
});
