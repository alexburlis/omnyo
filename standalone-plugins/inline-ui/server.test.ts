import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeEnvironmentResponse,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { z } from "zod";
import { documentedToneAliases, toneNames } from "./block-fields";
import plugin from "./server";
import { validStepStates } from "./steps-model";
import { ALLOWED_ATTRIBUTES, INLINE_UI_BLOCK_KINDS } from "./validate";

const hosts: FakePluginHost[] = [];

const blockIssueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  code: z.string(),
  message: z.string(),
});

const validationResultSchema = z.object({
  ok: z.boolean(),
  blockCount: z.number(),
  errorCount: z.number(),
  warningCount: z.number(),
  blocks: z.array(
    z.object({
      index: z.number(),
      line: z.number(),
      kind: z.union([z.enum(INLINE_UI_BLOCK_KINDS), z.literal("unknown")]),
      syntax: z.enum(["directive", "fence"]),
      ok: z.boolean(),
      errors: z.array(blockIssueSchema),
      warnings: z.array(blockIssueSchema),
      localFileHref: z.string().optional(),
    }),
  ),
});

function parseToolValidationResult(raw: string) {
  return validationResultSchema.parse(JSON.parse(raw));
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

async function setup(options?: {
  threadEnvironmentId?: string | null;
  environmentPath?: string | null;
  existingPaths?: readonly string[];
}) {
  const existing = new Set(options?.existingPaths ?? []);
  const envId = options?.threadEnvironmentId === undefined ? "env-1" : options.threadEnvironmentId;

  const host = await createFakePluginHost({
    pluginId: "inline-ui",
    agentSkillIds: ["inline-ui"],
    sdk: {
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({
            id: threadId,
            environmentId: envId,
          }),
      },
      environments: {
        get: async ({ environmentId }) =>
          makeEnvironmentResponse({
            id: environmentId,
            hostId: "host-1",
            path: options?.environmentPath === undefined ? "/workspace" : options.environmentPath,
          }),
      },
      hosts: {
        pathsExist: async ({ paths }) => ({
          existence: Object.fromEntries(paths.map((item) => [item, existing.has(item)])),
        }),
      },
    },
  });

  hosts.push(host);
  plugin(host.api);

  return host;
}

describe("inline-ui plugin server", () => {
  it("configures standard Markdown by default, the validation tool, and pre-send validation instructions", async () => {
    const host = await setup();

    const config = await host.harness.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ thread: { id: "thr_1", title: null } }),
    );

    expect(config.skills).toEqual(["inline-ui"]);
    expect(config.tools.map((tool) => tool.name)).toEqual(["inline_ui_validate"]);
    expect(config.instructions).toContain("Default to concise Markdown");
    expect(config.instructions).toContain("Verify files on this chat’s machine first");
    expect(config.instructions).toContain(
      "Never invent values, states, dates, units, or completion",
    );
    expect(config.instructions).toContain(
      "validate every directive and every status-table/file-card fence with inline_ui_validate",
    );
    expect(config.instructions).toContain("omnyo inline-ui validate");
    expect(config.instructions).toContain("Fix all errors or use Markdown");
  });

  it("keeps the canonical widget fields, states and tones available without loading the skill", async () => {
    const host = await setup();

    const { instructions } = await host.harness.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ thread: { id: "thr_1", title: null } }),
    );

    expect(instructions).toContain('::name{key="value"}');
    const lines = instructions?.split("\n") ?? [];

    for (const kind of INLINE_UI_BLOCK_KINDS) {
      const prefix = `${kind} — `;
      const line = lines.find((candidate) => candidate.startsWith(prefix));
      const fields = line?.slice(prefix.length).split(/[.(]/)[0]?.trim().split(" ");
      const expected = new Set(ALLOWED_ATTRIBUTES.get(kind));

      if (kind === "status-table") expected.delete("rows");
      expect(new Set(fields), kind).toEqual(expected);
    }

    expect(instructions).toContain([...validStepStates].join(" "));
    expect(instructions).toContain(toneNames.join(" "));
    expect(instructions).toContain([...documentedToneAliases].join(" "));
  });

  it("validates blocks and local file-card existence through inline_ui_validate tool", async () => {
    const host = await setup({ existingPaths: ["/workspace/docs/plan.md"] });

    const validRaw = await host.harness.callAgentTool(
      "inline_ui_validate",
      {
        markdown: [
          '::status-table{columns="Item|State" labels="Build|Tests" values="Passed|Passed" tones="positive|positive"}',
          '::file-card{title="Saved plan" href="docs/plan.md" meta="Ready"}',
        ].join("\n"),
      },
      { threadId: "thr_1" },
    );

    const valid = parseToolValidationResult(z.string().parse(validRaw));

    expect(valid.ok).toBe(true);
    expect(valid.blockCount).toBe(2);

    const invalidRaw = await host.harness.callAgentTool(
      "inline_ui_validate",
      {
        markdown: [
          '::status-table{labels="A|1|B|2" values="1|2"}',
          '::file-card{title="Missing" href="/workspace/nope.md"}',
        ].join("\n"),
      },
      { threadId: "thr_1" },
    );

    const invalid = parseToolValidationResult(z.string().parse(invalidRaw));

    expect(invalid.ok).toBe(false);
    expect(invalid.blocks[0]?.errors.map((issue) => issue.code)).toContain("column_count_mismatch");
    expect(invalid.blocks[1]?.errors.map((issue) => issue.code)).toContain("missing_local_file");
  });

  it("warns cleanly without failing when the chat has no workspace environment", async () => {
    const host = await setup({ threadEnvironmentId: null });

    const raw = await host.harness.callAgentTool(
      "inline_ui_validate",
      { markdown: '::file-card{title="Plan" href="/tmp/plan.md"}' },
      { threadId: "thr_no_env" },
    );

    const parsed = parseToolValidationResult(z.string().parse(raw));

    expect(parsed.ok).toBe(true);
    expect(parsed.warningCount).toBe(1);
    expect(parsed.blocks[0]?.warnings[0]?.code).toBe("local_file_unchecked");
  });

  it("runs omnyo inline-ui validate CLI with pass and fail exit codes", async () => {
    const host = await setup({ existingPaths: ["/workspace/out.md"] });

    const pass = await host.harness.runCli(
      [
        "validate",
        "--markdown",
        '::callout{title="Ready" text="Checks passed." tone="positive"}',
        "--json",
      ],
      { threadId: "thr_1" },
    );

    expect(pass.exitCode).toBe(0);
    expect(parseToolValidationResult(pass.stdout).ok).toBe(true);

    const fail = await host.harness.runCli(
      [
        "validate",
        "--markdown",
        '::status-table{labels="Col1|`backtick`" values="Ok|Bad" tones="positive|nope"}',
      ],
      { threadId: "thr_1" },
    );

    expect(fail.exitCode).toBe(1);
    expect(fail.stdout).toContain("INVALID:");
    expect(fail.stdout).toContain("markdown_in_plain_text");
    expect(fail.stdout).toContain("invalid_tone");
  });
});
