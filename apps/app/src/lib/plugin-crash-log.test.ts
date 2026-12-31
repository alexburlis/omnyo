// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import {
  clearPluginCrashes,
  CRASH_MAX_AGE_MS,
  pluginCrashScope,
  pluginCrashHistory,
  readPluginCrashes,
  recordPluginCrash,
} from "./plugin-crash-log";

const host = "log-host";

const scope = pluginCrashScope(DEFAULT_SOLO_TEAM_ME, host)!;

function clientForHost(primaryHostId: string | null = host) {
  const client = new QueryClient();
  client.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
  client.setQueryData(systemConfigQueryKey(), { primaryHostId });

  return client;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.removeItem(scope);
});

describe("local plugin crash diagnostics", () => {
  it("does not write with a missing or invalidated identity", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    const client = clientForHost();
    await client.invalidateQueries({ queryKey: teamMeQueryKey() });

    for (const owner of [
      undefined,
      new QueryClient(),
      clientForHost(null),
      client,
    ]) {
      recordPluginCrash(owner, "demo", "threadList", new Error());
    }

    expect(set).not.toHaveBeenCalled();
  });

  it("keeps the newest 20 records and expires week-old records", () => {
    vi.useFakeTimers();
    const client = clientForHost();

    for (let i = 0; i < 23; i++) {
      recordPluginCrash(
        client,
        "demo-" + i,
        "unexpected-secret",
        new Error("private"),
      );
    }

    const rows = readPluginCrashes(scope);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toMatchObject({ pluginId: "demo-22", area: "Other" });
    expect(rows.at(-1)?.pluginId).toBe("demo-3");
    expect(localStorage.getItem(scope)).not.toMatch(/secret|private/u);
    vi.setSystemTime(Date.now() + CRASH_MAX_AGE_MS);
    expect(readPluginCrashes(scope)).toEqual([]);
  });

  it("catches writes during mount and expires rows without polling", () => {
    vi.useFakeTimers();
    const history = pluginCrashHistory(scope, "demo");
    expect(history.getSnapshot()).toEqual([]);
    recordPluginCrash(clientForHost(), "demo", "navPanel", new Error());
    const refresh = vi.fn();
    const unsubscribe = history.subscribe(refresh);
    const current = history.getSnapshot();
    expect(current).toHaveLength(1);
    expect(history.getSnapshot()).toBe(current);
    vi.advanceTimersByTime(CRASH_MAX_AGE_MS);
    expect(history.getSnapshot()).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("filters untrusted storage on reload before display or copy", () => {
    const row = {
      at: Date.now(),
      pluginId: "demo",
      area: "Panel",
      kind: "Error",
    };

    localStorage.setItem(
      scope,
      JSON.stringify([
        { ...row, message: "secret", stack: "private" },
        { ...row, kind: "private" },
        { ...row, area: "private" },
        { ...row, errorId: "private" },
        { ...row, at: Date.now() + 60_000 },
      ]),
    );
    expect(readPluginCrashes(scope)).toEqual([row]);

    for (const raw of ["{", "null", " ".repeat(8192) + JSON.stringify([row])]) {
      localStorage.setItem(scope, raw);
      expect(readPluginCrashes(scope)).toEqual([]);
    }
  });

  it("keeps bounded, clearable in-memory details when storage is denied", () => {
    const client = clientForHost("denied");
    const deniedScope = pluginCrashScope(DEFAULT_SOLO_TEAM_ME, "denied")!;
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Unavailable", "SecurityError");
    });
    recordPluginCrash(client, "demo", "composerAction", new RangeError());
    expect(readPluginCrashes(deniedScope)).toEqual([
      expect.objectContaining({ area: "Composer", kind: "RangeError" }),
    ]);
    expect(readPluginCrashes(scope)).toEqual([]);
    clearPluginCrashes(deniedScope, "demo");
    expect(readPluginCrashes(deniedScope)).toEqual([]);
  });
});
