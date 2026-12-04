import { describe, expect, it, vi } from "vitest";
import {
  setupCommandOutputTestEnvironment,
  collectLogLines,
  collectLogPayloads,
  runCommand,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerStatusCommand } from "../../commands/status.js";

describe("omnyo status command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerStatusCommand(program, () => "http://server");

  it("omnyo status prints project/thread context", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    vi.stubEnv("OMNYO_THREAD_ID", "thread-1");

    await runCommand(["status"], register);

    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines).toContain("Project: proj-1");
    expect(lines).toContain("Thread: thread-1");
  });

  it("omnyo status prints environment without fetching hosts", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    vi.stubEnv("OMNYO_THREAD_ID", "thread-1");

    const getProject = vi.fn(async () => ({
      id: "proj-1",
      name: "Alpha",
    }));

    const getThread = vi.fn(async () =>
      fixtures.makeThread({
        id: "thread-1",
        projectId: "proj-1",
        providerId: "codex",
        environmentId: "env-1",
      }),
    );

    const getEnvironment = vi.fn(async () =>
      fixtures.makeEnvironment({
        id: "env-1",
        projectId: "proj-1",
        hostId: "host-remote",
      }),
    );

    stubServerApi({
      "v1.projects.:id.$get": getProject,
      "v1.threads.:id.$get": getThread,
      "v1.environments.:id.$get": getEnvironment,
    });

    await runCommand(["status"], register);

    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "  Environment: Working locally (env-1)",
    );
  });

  it("omnyo status keeps fallback output and ignores plugin failures when every request fails", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    vi.stubEnv("OMNYO_THREAD_ID", "thread-1");
    vi.mocked(fetch).mockRejectedValue(new TypeError("fetch failed"));

    const unreachable = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    const pluginsError = vi.fn(async () => {
      throw new Error("plugins should not surface when server is unreachable");
    });

    stubServerApi({
      "v1.plugins.$get": pluginsError,
      "v1.projects.:id.$get": unreachable,
      "v1.threads.:id.$get": unreachable,
    });

    await runCommand(["status"], register);

    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "Project: proj-1",
      "",
      "Thread: thread-1",
    ]);
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it.each([
    {
      flag: "pinned",
      stamp: { pinnedAt: 1_700_000_000_000 },
      label: "Pinned:",
    },
    {
      flag: "shelved",
      stamp: { shelvedAt: 1_700_000_000_000 },
      label: "Shelved:",
    },
  ])(
    "omnyo status prints $flag state for $flag thread context",
    async ({ flag, stamp, label }) => {
      vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
      vi.stubEnv("OMNYO_THREAD_ID", `thread-${flag}-1`);

      const getProject = vi.fn(async () => ({
        id: "proj-1",
        name: "Alpha",
      }));

      const getThread = vi.fn(async () =>
        fixtures.makeThread({
          id: `thread-${flag}-1`,
          projectId: "proj-1",
          providerId: "codex",
          ...stamp,
        }),
      );

      stubServerApi({
        "v1.projects.:id.$get": getProject,
        "v1.threads.:id.$get": getThread,
      });

      await runCommand(["status"], register);

      const lines = collectLogLines(vi.mocked(console.log));
      expect(lines.some((line) => line.includes(label))).toBe(true);
    },
  );
});

function stubServer(plugins: Array<{ id: string; status: string }>): void {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);

    const body = url.endsWith("/api/v1/system/config")
      ? { dataDir: "/data/omnyo" }
      : {
          plugins: plugins.map(({ id, status }) => ({
            id,
            status,
            statusDetail: null,
            source: `path:/plugins/${id}`,
            rootDir: `/plugins/${id}`,
            version: "1.0.0",
            provenance: "direct",
            publisherLabel: null,
            isOrphanedBuiltin: false,
            sourceDisplay: `path · /plugins/${id}`,
            updateState: {},
            enabled: true,
            description: null,
            name: null,
            icon: null,
            iconUrl: null,
            handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
            services: [],
            schedules: [],
            cliCommand: null,
            hasSettings: false,
            app: { hasApp: false, bundle: null },
            logoUrl: null,
            logoDarkUrl: null,
          })),
        };

    return new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("omnyo status plugin attention", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerStatusCommand(
      program,
      () => "http://server",
      () => ({ serverUrl: "http://server" }),
    );

  it("names enabled plugins that are not running (#1915)", async () => {
    stubServer([
      { id: "notify", status: "incompatible" },
      { id: "ok", status: "running" },
    ]);

    await runCommand(["status"], register);

    expect(collectLogPayloads(vi.mocked(console.log)).join("\n")).toContain(
      "1 plugin not running (notify: incompatible). Run omnyo plugin list.",
    );
  });

  it("prints no plugin line when every plugin runs", async () => {
    stubServer([{ id: "ok", status: "running" }]);

    await runCommand(["status"], register);

    expect(collectLogPayloads(vi.mocked(console.log)).join("\n")).not.toContain(
      "not running",
    );
  });
});
