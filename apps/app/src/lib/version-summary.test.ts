import { describe, expect, it } from "vitest";
import type {
  SystemAppUpdateStatus,
  SystemVersionResponse,
} from "@omnyo/server-contract";
import {
  buildVersionSummary,
  type VersionSummaryInput,
} from "./version-summary";

const SERVER_COMMIT = "f7c21e829149461380d7152191af476af7c0f4d5";

const OTHER_COMMIT = "5b5e06daf1e81711cabb2b9f512c1638e23bd476";

function appUpdate(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: null,
    blocked: null,
    current: { commit: SERVER_COMMIT, version: "1.0.286" },
    installsWhenIdle: false,
    lastResult: null,
    newTurnsPausedForUpdate: false,
    runningThreadCount: 0,
    support: { kind: "supported", mode: "private" },
    ...overrides,
  };
}

function input(overrides: Partial<VersionSummaryInput> = {}) {
  return buildVersionSummary({
    systemVersion: undefined,
    appUpdate: appUpdate(),
    statusFailed: false,
    interfaceCommit: SERVER_COMMIT,
    desktopInfo: null,
    nativeShell: null,
    ...overrides,
  });
}

describe("buildVersionSummary", () => {
  it("reports up to date with server and interface builds", () => {
    const summary = input();

    expect(summary.headline).toBe("Up to date");
    expect(summary.rows).toEqual([
      { label: "Server", value: "1.0.286 · f7c21e8" },
      { label: "Interface", value: "f7c21e8" },
    ]);
  });

  it("flags an interface published separately from the server release", () => {
    expect(input({ interfaceCommit: OTHER_COMMIT }).health.kind).toBe(
      "interface-differs",
    );
  });

  it("shows a blocked update with its reason ahead of other differences", () => {
    const summary = input({
      interfaceCommit: OTHER_COMMIT,
      appUpdate: appUpdate({
        blocked: {
          reason: "update-unreadable",
          message: "Publish a fresh runtime.",
        },
      }),
    });

    expect(summary.headline).toBe("Updates blocked");
    expect(summary.detail).toBe("Publish a fresh runtime.");
  });

  it("shows an available update", () => {
    const summary = input({
      appUpdate: appUpdate({
        available: {
          channel: "private",
          commit: null,
          commitCount: null,
          subjects: [],
          version: "1.0.294",
        },
      }),
    });

    expect(summary.headline).toBe("Update available · 1.0.294");
  });

  it("falls back to the version endpoint and says when both reads failed", () => {
    const systemVersion: SystemVersionResponse = {
      currentCommit: null,
      installKind: "npm",
      currentVersion: "1.0.286",
      latestVersion: null,
      source: "private",
      updateAvailable: false,
      isDevelopment: false,
      upgradeCommand: "",
    };

    expect(input({ appUpdate: undefined, systemVersion }).rows[0]).toEqual({
      label: "Server",
      value: "1.0.286",
    });
    expect(input({ appUpdate: undefined, statusFailed: true }).headline).toBe(
      "Server version unavailable",
    );
  });

  it("lists the iPhone app version with its build number", () => {
    const summary = input({
      nativeShell: { platform: "ios", appVersion: "1.4.0", appBuild: "212" },
    });

    expect(summary.rows.at(-1)).toEqual({
      label: "iPhone app",
      value: "1.4.0 (212)",
    });
  });
});
