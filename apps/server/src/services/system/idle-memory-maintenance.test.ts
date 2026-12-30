import { describe, expect, it, vi } from "vitest";
import {
  clearThreadContextCatalogs,
  deriveThreadContextCatalog,
  getThreadContextCatalog,
  invalidateThreadContextCatalogs,
  setThreadContextCatalog,
} from "../threads/context-catalog.js";
import { SkillTreeRegistry } from "../skills/injected-skills.js";
import {
  DEEP_IDLE_MEMORY_SHRINK_MS,
  SOFT_MEMORY_SHRINK_MS,
  createIdleMemoryMaintenance,
} from "./idle-memory-maintenance.js";

describe("createIdleMemoryMaintenance", () => {
  it("runs PRAGMA shrink_memory once per deep-idle window when no threads are running", () => {
    let clock = 1_000_000;
    let runningThreads = 0;
    const pragma = vi.fn();
    const shrinkPluginDatabases = vi.fn(() => 2);

    const maintenance = createIdleMemoryMaintenance({
      db: { $client: { open: true, pragma } },
      countRunningThreads: () => runningThreads,
      shrinkPluginDatabases,
      now: () => clock,
      softShrinkMs: Number.POSITIVE_INFINITY,
    });

    clock += DEEP_IDLE_MEMORY_SHRINK_MS - 1;
    expect(maintenance.maybeRun()).toBe(false);
    expect(pragma).not.toHaveBeenCalled();

    runningThreads = 1;
    clock += 10_000;
    expect(maintenance.maybeRun()).toBe(false);
    expect(pragma).not.toHaveBeenCalled();

    runningThreads = 0;
    clock += DEEP_IDLE_MEMORY_SHRINK_MS - 1;
    expect(maintenance.maybeRun()).toBe(false);

    clock += 1;
    expect(maintenance.maybeRun()).toBe(true);
    expect(pragma).toHaveBeenCalledTimes(1);
    expect(pragma).toHaveBeenCalledWith("shrink_memory");
    expect(shrinkPluginDatabases).toHaveBeenCalledTimes(1);

    clock += DEEP_IDLE_MEMORY_SHRINK_MS * 2;
    expect(maintenance.maybeRun()).toBe(false);
    expect(pragma).toHaveBeenCalledTimes(1);

    maintenance.markActivity();
    expect(maintenance.maybeRun()).toBe(false);

    clock += DEEP_IDLE_MEMORY_SHRINK_MS;
    expect(maintenance.maybeRun()).toBe(true);
    expect(pragma).toHaveBeenCalledTimes(2);
    expect(shrinkPluginDatabases).toHaveBeenCalledTimes(2);
  });

  it("skips app db pragma when closed and tolerates shrink errors", () => {
    let clock = 0;
    const pragma = vi.fn();

    const shrinkPluginDatabases = vi.fn(() => {
      throw new Error("plugin db error");
    });

    const maintenance = createIdleMemoryMaintenance({
      db: { $client: { open: false, pragma } },
      countRunningThreads: () => 0,
      shrinkPluginDatabases,
      now: () => clock,
      idleMs: 1_000,
    });

    clock = 1_000;
    expect(maintenance.maybeRun()).toBe(true);
    expect(pragma).not.toHaveBeenCalled();
    expect(shrinkPluginDatabases).toHaveBeenCalledTimes(1);
  });

  it("runs periodic soft shrink for plugin DBs without shrinking app.db while threads stay active", () => {
    let clock = 10_000;
    let runningThreads = 2;
    const pragma = vi.fn();
    const shrinkPluginDatabases = vi.fn(() => 1);

    const maintenance = createIdleMemoryMaintenance({
      db: { $client: { open: true, pragma } },
      countRunningThreads: () => runningThreads,
      shrinkPluginDatabases,
      now: () => clock,
    });

    expect(SOFT_MEMORY_SHRINK_MS).toBe(2 * 60_000);
    clock += SOFT_MEMORY_SHRINK_MS - 1;
    expect(maintenance.maybeRun()).toBe(false);
    expect(pragma).not.toHaveBeenCalled();

    clock += 1;
    expect(maintenance.runStep()).toEqual({
      kind: "soft-shrink",
      shrunkPluginDatabases: 1,
    });
    expect(pragma).not.toHaveBeenCalled();
    expect(shrinkPluginDatabases).toHaveBeenCalledTimes(1);

    clock += 30_000;
    expect(maintenance.maybeRun()).toBe(false);
    expect(pragma).not.toHaveBeenCalled();

    runningThreads = 0;
    clock += SOFT_MEMORY_SHRINK_MS - 30_000;
    expect(maintenance.maybeRun()).toBe(true);
    expect(pragma).toHaveBeenCalledTimes(1);
    expect(pragma).toHaveBeenCalledWith("shrink_memory");
    expect(shrinkPluginDatabases).toHaveBeenCalledTimes(2);
  });

  it("guards concurrent runStepAsync calls and iterates listPluginDatabases", async () => {
    let clock = 10_000;
    const pragma = vi.fn();
    const pluginPragmaA = vi.fn();
    const pluginPragmaB = vi.fn();

    const listPluginDatabases = vi.fn(() => [
      { open: true, pragma: pluginPragmaA },
      { open: false, pragma: pluginPragmaB },
    ]);

    const shrinkPluginDatabases = vi.fn(() => 0);

    const maintenance = createIdleMemoryMaintenance({
      db: { $client: { open: true, pragma } },
      countRunningThreads: () => 0,
      listPluginDatabases,
      shrinkPluginDatabases,
      now: () => clock,
      idleMs: 1_000,
    });

    clock += 1_000;

    const [first, second] = await Promise.all([
      maintenance.runStepAsync(),
      maintenance.runStepAsync(),
    ]);

    expect(first).toEqual({
      kind: "deep-idle-shrink",
      shrunkPluginDatabases: 1,
    });
    expect(second).toEqual({ kind: "none" });
    expect(listPluginDatabases).toHaveBeenCalledTimes(1);
    expect(shrinkPluginDatabases).not.toHaveBeenCalled();
    expect(pragma).toHaveBeenCalledTimes(1);
    expect(pluginPragmaA).toHaveBeenCalledWith("shrink_memory");
    expect(pluginPragmaB).not.toHaveBeenCalled();
  });

  it("trims invalidated and idle thread context catalogs alongside shrink_memory", () => {
    clearThreadContextCatalogs();
    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      const start = 1_800_000_000_000;
      vi.setSystemTime(start);

      const makeCatalog = (threadId: string) =>
        deriveThreadContextCatalog({
          sessionId: null,
          threadId,
          environmentId: "env-1",
          workspacePath: "/synthetic/ws",
          providerId: "codex",
          model: "test",
          actorUserId: "local-owner",
          discoveryStrategy: "native-tool-search",
          supportsNativeUserQuestion: false,
          questionOwnerThreadId: null,
          interactiveOnly: false,
          explicitWaits: false,
          coreWaitInstructions: "",
          selectedTools: [],
          staticInstructions: [],
          dynamicInstructions: [],
          skillCatalogEntries: [],
          skillTreeRegistry: new SkillTreeRegistry(),
          dataDirAgentInstructions: null,
          workspaceAgentInstructions: null,
        });

      setThreadContextCatalog(makeCatalog("thr-stale"));
      setThreadContextCatalog(makeCatalog("thr-invalid"));
      invalidateThreadContextCatalogs("thr-invalid");

      vi.setSystemTime(start + DEEP_IDLE_MEMORY_SHRINK_MS - 1_000);
      setThreadContextCatalog(makeCatalog("thr-fresh"));

      let currentNow = start;

      const maintenance = createIdleMemoryMaintenance({
        db: { $client: { open: true, pragma: vi.fn() } },
        countRunningThreads: () => 0,
        shrinkPluginDatabases: () => 0,
        now: () => currentNow,
      });

      currentNow = start + DEEP_IDLE_MEMORY_SHRINK_MS;

      expect(maintenance.runStep()).toEqual({
        kind: "deep-idle-shrink",
        shrunkPluginDatabases: 0,
      });
      expect(getThreadContextCatalog("thr-stale")).toBeUndefined();
      expect(getThreadContextCatalog("thr-invalid")).toBeUndefined();
      expect(getThreadContextCatalog("thr-fresh")).toBeDefined();
    } finally {
      clearThreadContextCatalogs();
      vi.useRealTimers();
    }
  });
});
