import { describe, expect, it, vi } from "vitest";
import * as domain from "@omnyo/domain";
import {
  setupCommandOutputTestEnvironment,
  runCliCase,
  runCommand,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

function makeThreadListEntry(
  overrides: Parameters<typeof fixtures.makeThread>[0],
): domain.ThreadListEntry {
  return {
    ...fixtures.makeThread(overrides),
    runtime: { displayStatus: "idle" },
    work: null,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
      activeGoalCount: 0,
      activeSubagentCount: 0,
    },
    queuedWork: "none",
    pinSortKey: null,
    shelfSortKey: null,
    hasPendingInteraction: false,
    environmentHostId: null,
    environmentName: null,
    environmentBranchName: null,
    environmentPath: null,
    environmentProviderId: null,
    environmentIsWorktree: null,
    environmentWorkspaceDisplayKind: "other",
  };
}

describe("omnyo thread list command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  it.each([
    {
      name: "supports parent-thread filtering",
      args: [
        "thread",
        "list",
        "--project",
        "proj-1",
        "--parent-thread",
        "thread-manager-1",
      ],
      query: {
        projectId: "proj-1",
        parentThreadId: "thread-manager-1",
        includePluginHome: "true",
        limit: "200",
      },
    },
    {
      name: "narrows to repeated --thread IDs",
      args: [
        "thread",
        "list",
        "--thread",
        "thr_a",
        "--thread",
        "thr_b",
        "--json",
      ],
      query: {
        threadIds: "thr_a,thr_b",
        includePluginHome: "true",
        limit: "200",
      },
    },
    {
      name: "opts into hidden threads explicitly",
      args: ["thread", "list", "--include-hidden"],
      query: {
        includeHidden: "true",
        includePluginHome: "true",
        limit: "200",
      },
    },
    {
      name: "--shelved asks for shelved threads only",
      args: ["thread", "list", "--shelved", "--json"],
      query: {
        shelved: "true",
        includePluginHome: "true",
        limit: "200",
      },
    },
  ])("omnyo thread list $name", async ({ args, query }) => {
    const out = await runCliCase({
      args,
      register,
      api: { "v1.threads.$get": [] },
    });

    expect(out.spies["v1.threads.$get"]).toHaveBeenCalledWith({ query });
  });

  it("omnyo thread list accepts a removed machine ID without looking it up among active machines", async () => {
    const out = await runCliCase({
      args: ["thread", "list", "--machine", "host_removed123", "--json"],
      register,
      api: { "v1.threads.$get": [], "v1.hosts.$get": [] },
    });

    expect(out.spies["v1.threads.$get"]).toHaveBeenCalledWith({
      query: {
        hostId: "host_removed123",
        includePluginHome: "true",
        limit: "200",
      },
    });
    expect(out.spies["v1.hosts.$get"]).not.toHaveBeenCalled();
  });

  it("omnyo thread list pages with --limit and --offset and names the next offset when the page is full", async () => {
    const list = vi.fn(async () =>
      ["thread-a", "thread-b"].map((id) =>
        makeThreadListEntry({
          id,
          projectId: "proj-1",
          providerId: "codex",
          status: "idle",
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
    );

    stubServerApi({
      "v1.threads.$get": list,
      "v1.projects.$get": async () => [{ id: "proj-1", name: "Alpha" }],
    });

    await runCommand(
      ["thread", "list", "--limit", "2", "--offset", "4"],
      register,
    );

    expect(list).toHaveBeenCalledWith({
      query: { includePluginHome: "true", limit: "2", offset: "4" },
    });
    expect(console.error).toHaveBeenCalledWith(
      "(Showing 2 threads from offset 4; more may follow. Use --offset 6 for the next page.)",
    );
  });

  it.each([
    {
      name: "refuses --archived with --shelved",
      args: ["thread", "list", "--archived", "--shelved"],
      error: "Error: Cannot combine --archived with --shelved.",
    },
    {
      name: "rejects invalid parent-thread values",
      args: [
        "thread",
        "list",
        "--project",
        "proj-1",
        "--parent-thread",
        "thread/invalid",
      ],
      error:
        'Error: Invalid ID from --parent-thread: "thread/invalid". IDs must contain only letters, digits, hyphens, and underscores.',
    },
  ])("omnyo thread list $name", async ({ args, error }) => {
    const list = vi.fn(async () => []);
    stubServerApi({ "v1.threads.$get": list });

    await expect(runCommand(args, register)).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(error);
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    {
      flag: "archived",
      stamp: { archivedAt: 1 },
      table:
        "ID                 Title  Project  Status         \n-----------------  -----  -------  ---------------\nthread-archived-1  -      Alpha    Open (archived)",
    },
    {
      flag: "pinned",
      stamp: { pinnedAt: 1 },
      table:
        "ID               Title  Project  Status       \n---------------  -----  -------  -------------\nthread-pinned-1  -      Alpha    Open (pinned)",
    },
    {
      flag: "shelved",
      stamp: { shelvedAt: 1 },
      table:
        "ID                Title  Project  Status        \n----------------  -----  -------  --------------\nthread-shelved-1  -      Alpha    Open (shelved)",
    },
  ])(
    "omnyo thread list renders $flag status in the shared borderless table",
    async ({ flag, stamp, table }) => {
      const out = await runCliCase({
        args: ["thread", "list"],
        register,
        api: {
          "v1.threads.$get": [
            makeThreadListEntry({
              id: `thread-${flag}-1`,
              projectId: "proj-1",
              providerId: "codex",
              status: "idle",
              createdAt: 1,
              updatedAt: 1,
              ...stamp,
            }),
          ],
          "v1.projects.$get": [{ id: "proj-1", name: "Alpha" }],
        },
      });

      expect(out.spies["v1.threads.$get"]).toHaveBeenCalledWith({
        query: { includePluginHome: "true", limit: "200" },
      });
      expect(out.payloads()).toEqual(["", table, ""]);
    },
  );

  it("omnyo thread list hides the personal project label", async () => {
    const out = await runCliCase({
      args: ["thread", "list"],
      register,
      env: { OMNYO_PROJECT_ID: undefined },
      api: {
        "v1.threads.$get": [
          makeThreadListEntry({
            id: "thread-personal-1",
            projectId: domain.PERSONAL_PROJECT_ID,
            providerId: "codex",
            status: "idle",
            createdAt: 1,
            updatedAt: 1,
          }),
        ],
        "v1.projects.$get": [],
      },
    });

    expect(out.spies["v1.threads.$get"]).toHaveBeenCalledWith({
      query: { includePluginHome: "true", limit: "200" },
    });
    expect(out.payloads()).toEqual([
      "",
      "ID                 Title  Project  Status      \n-----------------  -----  -------  ------------\nthread-personal-1  -      -        Open        ",
      "",
    ]);
  });

  it("omnyo thread list prints the thread title, fallback, and project name (#1648)", async () => {
    const out = await runCliCase({
      args: ["thread", "list"],
      register,
      api: {
        "v1.threads.$get": [
          makeThreadListEntry({
            id: "thr_a9niqhjj9c",
            projectId: "proj_bsst4jxfwv",
            providerId: "codex",
            status: "idle",
            title: "Investigate flaky login test",
            titleFallback: "Reply only with ok.",
            createdAt: 1,
            updatedAt: 1,
          }),
          makeThreadListEntry({
            id: "thr_uwfzqywzsz",
            projectId: "proj_bsst4jxfwv",
            providerId: "codex",
            status: "idle",
            title: null,
            titleFallback: "Reply only with ok.\nThis is the second QA thread.",
            createdAt: 1,
            updatedAt: 1,
          }),
          makeThreadListEntry({
            id: "thr_unknownproj",
            projectId: "proj_missing",
            providerId: "codex",
            status: "idle",
            title: "x".repeat(80),
            titleFallback: null,
            createdAt: 1,
            updatedAt: 1,
          }),
        ],
        "v1.projects.$get": [{ id: "proj_bsst4jxfwv", name: "qa" }],
      },
    });

    expect(out.spies["v1.projects.$get"]).toHaveBeenCalledWith({
      query: { includePersonal: "false" },
    });
    const output = out.payloads().join("\n");
    const lines = output.split("\n");
    expect(lines[1]).toMatch(/^ID\s+Title\s+Project\s+Status/);
    expect(output).toContain("Investigate flaky login test");
    expect(output).toContain(
      "Reply only with ok. This is the second QA thread.",
    );
    expect(output).toContain(`${"x".repeat(59)}…`);
    expect(output).not.toContain("x".repeat(60));
    expect(output).toMatch(
      /thr_a9niqhjj9c\s+Investigate flaky login test\s+qa\s+Open/,
    );
    expect(output).toMatch(/thr_unknownproj\s+x+…\s+proj_missing\s+Open/);
  });

  it("omnyo thread list --json does not fetch projects", async () => {
    const out = await runCliCase({
      args: ["thread", "list", "--json"],
      register,
      api: { "v1.threads.$get": [], "v1.projects.$get": [] },
    });

    expect(out.spies["v1.projects.$get"]).not.toHaveBeenCalled();
  });

  it("omnyo thread list does not infer parent-thread from OMNYO_THREAD_ID", async () => {
    const out = await runCliCase({
      args: ["thread", "list"],
      register,
      env: { OMNYO_PROJECT_ID: "proj-env", OMNYO_THREAD_ID: "thread-current" },
      api: { "v1.threads.$get": [] },
    });

    expect(out.spies["v1.threads.$get"]).toHaveBeenCalledWith({
      query: { includePluginHome: "true", limit: "200" },
    });
  });
});
