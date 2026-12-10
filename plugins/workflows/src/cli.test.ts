import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "./server.js";

describe("workflows CLI argument validation", () => {
  let harness: ReturnType<typeof createFakePluginHost>["harness"];

  beforeEach(async () => {
    const host = createFakePluginHost({
      pluginId: "workflows",
      agentSkillIds: ["workflows"],
    });

    harness = host.harness;
    await plugin(host.api);
  });

  afterEach(async () => {
    await harness.dispose();
  });

  it.each([
    {
      argv: ["run", "--script", "source", "extra"],
      error: "unexpected argument 'extra'",
    },
    {
      argv: ["validate"],
      error: "missing required options: one of --script, --file, --name",
    },
    {
      argv: ["validate", "--script", "one", "--file", "two"],
      error: "--script and --file cannot be combined",
    },
    {
      argv: ["status", "run-1", "run-2"],
      error: "unexpected argument 'run-2'",
    },
    {
      argv: ["status", "run-1", "--limit", "2"],
      error: "unknown option '--limit'",
    },
    {
      argv: ["history", "run-1", "--cursor", "-1"],
      error:
        "invalid value '-1' for --cursor. Expected an integer between 0 and 9007199254740991",
    },
    {
      argv: ["history", "run-1", "--limit", "101"],
      error:
        "invalid value '101' for --limit. Expected an integer between 1 and 100",
    },
    {
      argv: ["history", "run-1", "--limit", "1e2"],
      error:
        "invalid value '1e2' for --limit. Expected an integer between 1 and 100",
    },
    {
      argv: ["list", "--limit", "51"],
      error:
        "invalid value '51' for --limit. Expected an integer between 1 and 50",
    },
    {
      argv: ["list", "extra"],
      error: "unexpected argument 'extra'",
    },
    {
      argv: ["stop"],
      error: "missing required arguments: <run-id>",
    },
  ])("rejects malformed invocation $argv", async ({ argv, error }) => {
    const result = await harness.runCli(argv);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.split("\n")[0]).toContain(error);
    expect(result.stdout).toBe("");
  });

  it("reports a failure as a JSON envelope when the invocation carries --json", async () => {
    const result = await harness.runCli(["status", "run-1", "--json"]);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      ok: false,
      error: {
        code: "command_failed",
        message: "This command must run inside an Omnyo project thread",
      },
    });
    expect(result.stderr).toBe(
      "This command must run inside an Omnyo project thread\n",
    );
  });

  it.each([["--help"], ["help"], ["history", "--help"]])(
    "documents %s without running a command",
    async (...argv) => {
      const result = await harness.runCli(argv);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("omnyo workflows history");
      expect(result.stderr).toBe("");
    },
  );

  it("keeps one author tool and the shared Claude workflow language", async () => {
    expect(harness.registrations.agentTools.map((tool) => tool.name)).toEqual([
      "omnyo_workflow_run",
      "omnyo_workflow_result",
      "omnyo_workflow_report_problem",
    ]);
    expect(
      harness.registrations.cli?.commands.map((command) => command.name),
    ).toEqual(["run", "validate", "status", "history", "list", "stop"]);

    const run = harness.registrations.agentTools.find(
      (tool) => tool.name === "omnyo_workflow_run",
    );

    expect(run?.description).toBe(
      "Execute a workflow script that orchestrates multiple subagents deterministically. Workflows run in the background — this tool returns immediately with a run ID and a `previewDirective`. After a successful call, emit that directive exactly once on its own line (not in a code fence) so Omnyo renders live progress in chat. A completion notification is sent to the origin thread. Use `omnyo workflows status <run-id>` for a compact summary. For detailed history, redirect a bounded JSONL page from `omnyo workflows history <run-id> --cursor <call-index> --limit <1-100>` into `$OMNYO_THREAD_STORAGE`, then inspect the file with normal filesystem tools.",
    );
    expect(run?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        script: {
          description:
            "Self-contained workflow script. Must begin with `export const meta = { name, description, phases }` (pure literal, no computed values) followed by the script body using agent()/parallel()/pipeline()/phase().",
        },
        args: {
          description:
            "Optional input value exposed to the script as the global `args`, verbatim. Pass arrays/objects as actual JSON values, NOT as a JSON-encoded string — a stringified list breaks `args.filter`/`args.map` in the script. Use for parameterized named workflows (e.g. a research question).",
        },
      },
    });

    const result = harness.registrations.agentTools.find(
      (tool) => tool.name === "omnyo_workflow_result",
    );

    expect(result?.description).toBe(
      'Return your final response in the requested structured format by calling this tool once at the end of your response with {"value": ...}.',
    );

    const reportProblem = harness.registrations.agentTools.find(
      (tool) => tool.name === "omnyo_workflow_report_problem",
    );

    expect(reportProblem?.description).toContain("never include secret values");

    const author = await harness.resolveAgentConfiguration(
      makePluginAgentConfigurationContext(),
    );

    expect(author.tools.map((tool) => tool.name)).toEqual([
      "omnyo_workflow_run",
    ]);
    expect(author.skills).toEqual(["workflows"]);

    const firstReport = await harness.callAgentTool(
      "omnyo_workflow_report_problem",
      {
        category: "environment",
        summary: "Missing build fixture",
        detail: "Expected fixture directory was not present.",
      },
      { threadId: "child-1" },
    );

    const secondReport = await harness.callAgentTool(
      "omnyo_workflow_report_problem",
      {
        category: "environment",
        summary: "missing build fixture",
        detail: "Duplicate report on same issue.",
      },
      { threadId: "child-1" },
    );

    const readReportJson = (
      result: Awaited<ReturnType<typeof harness.callAgentTool>>,
    ) => {
      if (typeof result === "string") return JSON.parse(result);
      const first = result.content[0];

      return JSON.parse(first?.type === "text" ? first.text : "{}");
    };

    expect(readReportJson(firstReport)).toMatchObject({
      recorded: true,
      deduplicated: false,
    });
    expect(readReportJson(secondReport)).toMatchObject({
      recorded: true,
      deduplicated: true,
    });
  });
});

describe("workflows agent-tool boundary schemas", () => {
  it.each([
    ["omnyo_workflow_run", { script: "return null", extra: true }],
    ["omnyo_workflow_result", { value: null, extra: true }],
    [
      "omnyo_workflow_report_problem",
      {
        category: "tool",
        summary: "Broken tool",
        detail: "Silent empty response",
        extra: true,
      },
    ],
  ])("rejects extra fields for %s", async (tool, input) => {
    const { api, harness } = createFakePluginHost({
      pluginId: "workflows",
      agentSkillIds: ["workflows"],
    });

    await plugin(api);
    await expect(harness.callAgentTool(tool, input)).rejects.toThrow(
      `tool "${tool}" arguments are invalid`,
    );
    await harness.dispose();
  });
});

describe("workflows CLI boundary options", () => {
  it.each([
    [["--help"], 0],
    [["status"], 1],
    [["run"], 1],
    [["unknown-command"], 1],
  ])("handles workflows CLI %j with exit code %i", async (argv, exitCode) => {
    const { api, harness } = createFakePluginHost({
      pluginId: "workflows",
      agentSkillIds: ["workflows"],
    });

    await plugin(api);

    const plain = await harness.runCli(argv);
    const json = await harness.runCli([...argv, "--json"]);

    expect(plain.exitCode).toBe(exitCode);
    expect(json.exitCode).toBe(exitCode);

    if (exitCode === 0) {
      expect(plain.stdout).toContain("workflow");
    } else {
      expect(plain.stderr.trim().length).toBeGreaterThan(0);
    }

    await harness.dispose();
  });
});
