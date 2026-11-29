import { describe, expect, it, vi } from "vitest";
import type { ProviderPendingInteraction } from "@omnyo/domain";
import {
  collectLogLines,
  runCliCase,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

describe("omnyo thread interactions command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  const resolved = (
    interaction: ProviderPendingInteraction,
    resolution: ProviderPendingInteraction["resolution"],
  ): ProviderPendingInteraction =>
    fixtures.makePendingInteraction({
      ...interaction,
      status: "resolving",
      resolvedAt: null,
      resolution,
    });

  const interactionApi = (
    interaction: ProviderPendingInteraction,
    resolvedInteraction?: ProviderPendingInteraction,
  ) => ({
    "v1.threads.:id.interactions.:interactionId.$get": vi.fn(
      async () => interaction,
    ),
    "v1.threads.:id.interactions.:interactionId.resolve.$post": vi.fn(
      async () => resolvedInteraction ?? interaction,
    ),
  });

  const runInteraction = (
    args: string[],
    interaction: ProviderPendingInteraction,
    resolvedInteraction?: ProviderPendingInteraction,
    env?: Record<string, string | undefined>,
  ) =>
    runCliCase({
      args: ["thread", "interactions", ...args],
      register,
      env,
      api: interactionApi(interaction, resolvedInteraction),
    });

  const grantedPermissions = {
    network: { enabled: true },
    fileSystem: {
      read: ["/tmp/project/README.md"],
      write: ["/tmp/project/notes.md"],
    },
  };

  const pluginRequestPayload = {
    kind: "secrets/secret-request" as const,
    title: "Add a token",
    data: { fields: ["TOKEN"] },
  };

  it("omnyo thread interactions list renders the shared borderless table", async () => {
    const { payloads, errors, spies } = await runCliCase({
      args: ["thread", "interactions", "list", "thread-1"],
      register,
      api: {
        "v1.threads.:id.interactions.$get": async () => [
          fixtures.makePendingInteraction({
            id: "int-1",
            providerId: "codex",
            threadId: "thread-1",
          }),
        ],
      },
    });

    expect(errors()).toEqual([]);
    expect(spies["v1.threads.:id.interactions.$get"]).toHaveBeenCalledWith({
      param: { id: "thread-1" },
    });

    const rows = payloads();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe("");

    for (const token of [
      "ID",
      "Kind",
      "Status",
      "Summary",
      "int-1",
      "command",
      "pending",
      "Approve command",
    ]) {
      expect(rows[1]).toContain(token);
    }

    expect(rows[2]).toBe("");
  });

  it("omnyo thread interactions show prints interaction details", async () => {
    const { lines, errors, spies } = await runInteraction(
      ["show", "int-show", "--self"],
      fixtures.makePendingInteraction({
        id: "int-show",
        providerId: "codex",
        threadId: "thread-show-interaction",
      }),
      undefined,
      { OMNYO_THREAD_ID: "thread-show-interaction" },
    );

    expect(
      spies["v1.threads.:id.interactions.:interactionId.$get"],
    ).toHaveBeenCalledWith({
      param: { id: "thread-show-interaction", interactionId: "int-show" },
    });
    expect(errors()).toEqual([]);

    const out = lines();
    expect(out.slice(0, 4)).toEqual([
      "Interaction: int-show",
      "  Thread: thread-show-interaction",
      "  Kind: command",
      "  Status: pending",
    ]);
    expect(out[4]).toMatch(/^  Created: /);
    expect(out.slice(5)).toEqual([
      "  Command: git push",
      "  Cwd: /tmp/project",
      "  Prompt: Approve command",
      "  Decisions: allow_once, allow_for_session, deny",
    ]);
  });

  it("omnyo thread interactions show prints a tool-use approval from its presentation", async () => {
    const { lines, errors, spies } = await runInteraction(
      ["show", "int-tool-use", "thread-tool-use"],
      fixtures.makePendingInteraction({
        id: "int-tool-use",
        providerId: "acp-cursor",
        threadId: "thread-tool-use",
        payload: {
          kind: "approval",
          reason: null,
          availableDecisions: ["allow_once", "deny"],
          subject: {
            kind: "tool_use",
            itemId: "call-1",
            tool: "mcp__github__create_issue",
            presentation: {
              label: { pending: "Creating issue", completed: "Created issue" },
              icon: { glyph: "Globe" },
              title: "get-bb/bb#42",
              detail: "Opens a bug issue",
            },
          },
        },
      }),
    );

    expect(errors()).toEqual([]);
    expect(
      spies["v1.threads.:id.interactions.:interactionId.$get"],
    ).toHaveBeenCalledWith({
      param: { id: "thread-tool-use", interactionId: "int-tool-use" },
    });

    const out = lines();
    expect(out).toContain("  Kind: tool-use");
    expect(out.slice(5)).toEqual([
      "  Tool: mcp__github__create_issue",
      "  get-bb/bb#42",
      "  Opens a bug issue",
      "  Decisions: allow_once, deny",
    ]);
  });

  it("omnyo thread interactions show prints user question details", async () => {
    const { lines, errors, spies } = await runInteraction(
      ["show", "int-question", "--self"],
      fixtures.makePendingInteraction({
        id: "int-question",
        providerId: "claude-code",
        threadId: "thread-show-question",
        status: "resolved",
        resolvedAt: Date.now(),
        payload: fixtures.makeUserQuestionPayload(),
        resolution: {
          kind: "user_answer",
          answers: {
            "question-1": {
              selected: ["staging"],
              freeText: "Use staging url=https://staging.example.com first.",
            },
          },
        },
      }),
      undefined,
      { OMNYO_THREAD_ID: "thread-show-question" },
    );

    expect(errors()).toEqual([]);
    expect(
      spies["v1.threads.:id.interactions.:interactionId.$get"],
    ).toHaveBeenCalledWith({
      param: { id: "thread-show-question", interactionId: "int-question" },
    });

    const out = lines();
    expect(out).toContain("  Kind: question");
    expect(out).toContain("  Questions:");
    expect(out).toContain("    - Path: Which deployment path?");
    expect(out).toContain("      Options: Staging, Production");
    expect(out).toContain("      Free text: allowed");
    expect(out).toContain("Answers:");
    expect(out).toContain(
      "  Path: Staging, Use staging url=https://staging.example.com first.",
    );
  });

  it.each([
    {
      name: "single-question interactions with shorthand flags",
      id: "int-question-answer",
      threadId: "thread-question-answer",
      payload: fixtures.makeUserQuestionPayload(),
      args: [
        "--choice",
        "staging",
        "--text",
        "Use staging url=https://staging.example.com first.",
      ],
      answers: {
        "question-1": {
          selected: ["staging"],
          freeText: "Use staging url=https://staging.example.com first.",
        },
      } as Record<string, { selected: string[]; freeText?: string }>,
    },
    {
      name: "multi-question interactions with explicit question ids",
      id: "int-question-multi",
      threadId: "thread-question-multi",
      payload: fixtures.makeMultiUserQuestionPayload(),
      args: [
        "--choice",
        "question-1=production",
        "--text",
        "question-2=Wait for url=https://qa.example.com.",
      ],
      answers: {
        "question-1": { selected: ["production"] },
        "question-2": {
          selected: [],
          freeText: "Wait for url=https://qa.example.com.",
        },
      } as Record<string, { selected: string[]; freeText?: string }>,
    },
  ])(
    "omnyo thread interactions answer resolves $name",
    async ({ id, threadId, payload, args, answers }) => {
      const interaction = fixtures.makePendingInteraction({
        id,
        providerId: "claude-code",
        threadId,
        payload,
      });

      const { lines, errors, spies } = await runInteraction(
        ["answer", id, threadId, ...args],
        interaction,
        resolved(interaction, { kind: "user_answer", answers }),
      );

      expect(errors()).toEqual([]);
      expect(
        spies["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
      });
      expect(
        spies["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
        json: { kind: "user_answer", answers },
      });
      expect(lines()).toEqual([
        `Interaction ${id} submitted (answered); delivering to provider`,
      ]);
    },
  );

  it.each([
    {
      name: "shorthand for multi-question interactions",
      id: "int-question-shorthand",
      threadId: "thread-question-shorthand",
      providerId: "claude-code",
      payload: fixtures.makeMultiUserQuestionPayload(),
      args: ["--choice", "staging"],
      expected: "shorthand can only be used for single-question interactions",
    },
    {
      name: "unknown explicit text question ids",
      id: "int-question-unknown-text",
      threadId: "thread-question-unknown-text",
      providerId: "claude-code",
      payload: fixtures.makeMultiUserQuestionPayload(),
      args: ["--text", "question-missing=Use staging"],
      expected: "Answer references unknown question 'question-missing'",
    },
    {
      name: "approvals before posting",
      id: "int-answer-approval",
      threadId: "thread-answer-approval",
      providerId: "codex",
      payload: undefined,
      args: ["--choice", "staging"],
      expected: "cannot be answered with this command",
    },
    {
      name: "invalid question choices before posting",
      id: "int-answer-invalid-choice",
      threadId: "thread-answer-invalid-choice",
      providerId: "claude-code",
      payload: fixtures.makeUserQuestionPayload(),
      args: ["--choice", "qa"],
      expected: "does not offer choice 'qa'",
    },
  ])(
    "omnyo thread interactions answer rejects $name",
    async ({ id, threadId, providerId, payload, args, expected }) => {
      const api = interactionApi(
        fixtures.makePendingInteraction({ id, providerId, threadId, payload }),
      );

      stubServerApi(api);

      await expect(
        runCommand(
          ["thread", "interactions", "answer", id, threadId, ...args],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(
        api["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
      });
      expect(
        api["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.log))).toEqual([]);
      expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
        expected,
      );
    },
  );

  it("omnyo thread interactions show prints a provider's plugin-defined request with its form and data", async () => {
    const { lines, errors, spies } = await runInteraction(
      ["show", "int-plugin-request", "thread-plugin-request"],
      fixtures.makePendingInteraction({
        id: "int-plugin-request",
        providerId: "acp-cursor",
        threadId: "thread-plugin-request",
        payload: pluginRequestPayload,
      }),
    );

    expect(errors()).toEqual([]);
    expect(
      spies["v1.threads.:id.interactions.:interactionId.$get"],
    ).toHaveBeenCalledOnce();

    const out = lines();
    expect(out).toContain("  Kind: secrets/secret-request");
    expect(out).toContain("  Title: Add a token");
    expect(out).toContain("  Form: secrets/secret-request (raised by agent)");
    expect(out).toContain('  Data: {"fields":["TOKEN"]}');
  });

  it("omnyo thread interactions respond posts the form's JSON value", async () => {
    const base = fixtures.makePendingInteraction({
      id: "int-plugin-request",
      providerId: "acp-cursor",
      threadId: "thread-plugin-request",
      status: "resolving",
      payload: pluginRequestPayload,
      resolution: { kind: "request_answer", value: { TOKEN: "x" } },
    });

    const { lines, errors, spies } = await runCliCase({
      args: [
        "thread",
        "interactions",
        "respond",
        "int-plugin-request",
        "thread-plugin-request",
        "--value",
        '{"TOKEN":"x"}',
      ],
      register,
      api: {
        "v1.threads.:id.interactions.:interactionId.respond.$post": async () =>
          base,
      },
    });

    expect(errors()).toEqual([]);
    expect(
      spies["v1.threads.:id.interactions.:interactionId.respond.$post"],
    ).toHaveBeenCalledWith(
      expect.objectContaining({ json: { value: { TOKEN: "x" } } }),
    );
    expect(lines()).toEqual([
      "Interaction int-plugin-request submitted (answered); delivering to provider",
    ]);
  });

  it("omnyo thread interactions respond rejects a value that is not JSON", async () => {
    await expect(
      runCommand(
        [
          "thread",
          "interactions",
          "respond",
          "int-plugin-request",
          "thread-plugin-request",
          "--value",
          "not json",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(collectLogLines(vi.mocked(console.log))).toEqual([]);
    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Invalid --value. Expected a JSON value.",
    );
  });

  it("omnyo thread interactions show indicates when resolution delivery is in progress", async () => {
    const { lines, errors, spies } = await runInteraction(
      ["show", "int-show-resolving", "--self"],
      fixtures.makePendingInteraction({
        id: "int-show-resolving",
        providerId: "codex",
        threadId: "thread-show-resolving",
        status: "resolving",
        resolution: {
          decision: "allow_for_session",
          grantedPermissions: null,
        },
      }),
      undefined,
      { OMNYO_THREAD_ID: "thread-show-resolving" },
    );

    expect(errors()).toEqual([]);
    expect(
      spies["v1.threads.:id.interactions.:interactionId.$get"],
    ).toHaveBeenCalledOnce();

    const out = lines();
    expect(out).toContain("  Status: resolving");
    expect(out).toContain("  Delivery: waiting for provider acknowledgement");
    expect(out).toContain("Resolution:");
    expect(out).toContain("  Decision: allow_for_session");
  });

  it.each([
    {
      name: "command approvals for the current turn",
      id: "int-approve",
      threadId: "thread-approve",
      payload: fixtures.makeCommandApprovalPayload("item-approve"),
      decision: "allow_once",
      outcome: "approved",
    },
    {
      name: "file-change approvals without granting extra permissions",
      id: "int-file-change",
      threadId: "thread-file-change",
      payload: fixtures.makeFileChangeApprovalPayload("item-file-change"),
      decision: "allow_once",
      outcome: "approved",
    },
    {
      name: "for the session when no single-turn approval is offered",
      id: "int-approve-session",
      threadId: "thread-approve-session",
      payload: fixtures.makeCommandApprovalPayload("item-approve-session", [
        "allow_for_session",
        "deny",
      ]),
      decision: "allow_for_session",
      outcome: "approved for this session",
    },
    {
      name: "for the turn when no session approval is offered",
      id: "int-approve-once",
      threadId: "thread-approve-once",
      payload: fixtures.makeCommandApprovalPayload("item-approve-once", [
        "allow_once",
        "deny",
      ]),
      decision: "allow_once",
      outcome: "approved",
    },
  ] as const)(
    "omnyo thread interactions approve resolves $name",
    async ({ id, threadId, payload, decision, outcome }) => {
      const interaction = fixtures.makePendingInteraction({
        id,
        providerId: "codex",
        threadId,
        payload,
      });

      const { lines, errors, spies } = await runInteraction(
        ["approve", id, threadId],
        interaction,
        resolved(interaction, { decision, grantedPermissions: null }),
      );

      expect(errors()).toEqual([]);
      expect(
        spies["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledOnce();
      expect(
        spies["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
        json: { decision, grantedPermissions: null },
      });
      expect(lines()).toEqual([
        `Interaction ${id} submitted (${outcome}); delivering to provider`,
      ]);
    },
  );

  it.each([
    {
      name: "approve errors when no allow decision is available",
      subcommand: "approve",
      id: "int-approve-amendment",
      threadId: "thread-approve-amendment",
      decisions: ["deny"],
      expected: "does not offer an approval decision",
    },
    {
      name: "deny errors when deny is unavailable",
      subcommand: "deny",
      id: "int-cancel",
      threadId: "thread-cancel",
      decisions: ["allow_once"],
      expected: "does not offer a deny decision",
    },
  ] as const)(
    "omnyo thread interactions $name",
    async ({ subcommand, id, threadId, decisions, expected }) => {
      const api = interactionApi(
        fixtures.makePendingInteraction({
          id,
          providerId: "codex",
          threadId,
          payload: fixtures.makeCommandApprovalPayload(`item-${id}`, [
            ...decisions,
          ]),
        }),
      );

      stubServerApi(api);

      await expect(
        runCommand(
          ["thread", "interactions", subcommand, id, threadId],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(
        api["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledOnce();
      expect(
        api["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.log))).toEqual([]);
      expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
        expected,
      );
    },
  );

  it.each([
    {
      name: "command requests as denied",
      id: "int-deny",
      threadId: "thread-deny",
      payload: undefined,
    },
    {
      name: "permission requests as denied",
      id: "int-permission-deny",
      threadId: "thread-permission-deny",
      payload: fixtures.makePermissionGrantApprovalPayload(
        "item-permission-deny",
      ),
    },
  ])(
    "omnyo thread interactions deny resolves $name",
    async ({ id, threadId, payload }) => {
      const interaction = fixtures.makePendingInteraction({
        id,
        providerId: "codex",
        threadId,
        payload,
      });

      const { lines, errors, spies } = await runInteraction(
        ["deny", id, threadId],
        interaction,
        resolved(interaction, { decision: "deny" }),
      );

      expect(errors()).toEqual([]);
      expect(
        spies["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledOnce();
      expect(
        spies["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
        json: { decision: "deny" },
      });
      expect(lines()).toEqual([
        `Interaction ${id} submitted (denied); delivering to provider`,
      ]);
    },
  );

  it.each([
    {
      name: "resolves permission requests",
      id: "int-permission-grant",
      providerId: "codex",
      threadId: "thread-permission-grant",
      itemId: "item-permission-grant",
      extraArgs: [],
      decision: "allow_for_session",
      outcome: "approved for this session",
    },
    {
      name: "builds a semantic turn-scoped resolution from server interaction data",
      id: "int-claude-permission-grant",
      providerId: "claude-code",
      threadId: "thread-claude-permission-grant",
      itemId: "item-claude-permission-grant",
      extraArgs: ["--scope", "turn"],
      decision: "allow_once",
      outcome: "approved",
    },
  ] as const)(
    "omnyo thread interactions grant $name",
    async ({
      id,
      providerId,
      threadId,
      itemId,
      extraArgs,
      decision,
      outcome,
    }) => {
      const interaction = fixtures.makePendingInteraction({
        id,
        providerId,
        threadId,
        payload: fixtures.makePermissionGrantApprovalPayload(itemId),
      });

      const { lines, errors, spies } = await runInteraction(
        ["grant", id, threadId, ...extraArgs],
        interaction,
        resolved(interaction, { decision, grantedPermissions }),
      );

      expect(errors()).toEqual([]);
      expect(
        spies["v1.threads.:id.interactions.:interactionId.$get"],
      ).toHaveBeenCalledOnce();
      expect(
        spies["v1.threads.:id.interactions.:interactionId.resolve.$post"],
      ).toHaveBeenCalledWith({
        param: { id: threadId, interactionId: id },
        json: { decision, grantedPermissions },
      });
      expect(lines()).toEqual([
        `Interaction ${id} submitted (${outcome}); delivering to provider`,
      ]);
    },
  );
});
