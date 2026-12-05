import { afterEach, describe, expect, it } from "vitest";
import type { JsonValue } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { rpcContract, toolNames } from "../contract.ts";
import { projectCanvasSchema } from "../project-contract.ts";
import plugin from "../server.ts";
import { asOwner, withTeam } from "./caller.ts";

const hosts: FakePluginHost[] = [];

const projectId = "p10-agents";

const marker = "P10-SECRET";

type AgentToolName =
  | (typeof toolNames)[keyof typeof toolNames]
  | "canvas_project"
  | "canvas_section"
  | "canvas_view"
  | "canvas_project_add";

async function fixture() {
  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      agentSkillIds: ["canvas", "canvas-style"],
      sdk: {
        projects: {
          get: async ({ projectId: id }) => ({
            id,
            name: marker,
            kind: "standard",
            createdAt: 1,
            updatedAt: 1,
            gitRemoteUrl: null,
            sources: [],
          }),
        },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({
              id: threadId,
              projectId,
              environmentId: "p10-env",
            }),
        },
        environments: {
          get: async () => ({ id: "p10-env", hostId: "p10-host", path: "/workspace" }),
        },
        files: {
          read: async () => {
            throw new Error("Denied agent read a workspace file");
          },
        },
      },
    }),
  );

  hosts.push(host);
  host.harness.experimental_setThreadOwner("owner-chat", "local-owner");
  host.harness.experimental_setThreadOwner("origin", "local-owner");
  host.harness.experimental_setThreadOwner("member-chat", "u_priya");
  host.harness.experimental_setThreadOwner("unknown-chat", null);
  plugin(host.api);

  const canvas = projectCanvasSchema.parse(
    await host.harness.callRpc("project.section.create", { projectId, title: marker }, asOwner),
  );

  const section = canvas.sections[0];

  if (section === undefined) throw new Error("Missing private agent section");
  await host.harness.callRpc(
    "node.add",
    {
      threadId: section.id,
      nodes: [
        { id: "n1", kind: "note", title: marker, body: `${marker} content` },
        { id: "n2", kind: "note", title: "Other node" },
      ],
    },
    asOwner,
  );
  await host.harness.callRpc(
    "source.put",
    { threadId: section.id, source: { id: "private-data", title: marker, provider: "manual" } },
    asOwner,
  );
  await host.harness.callRpc(
    "project.join",
    { projectId, threadId: "owner-chat", sectionId: section.id },
    asOwner,
  );
  const board = { sectionId: section.id };

  function state() {
    return [
      "canvas_projects",
      "canvas_regions",
      "canvas_chats",
      "canvas_board_aliases",
      "canvas_threads",
      "nodes",
      "canvas_history",
      "canvas_sources",
    ].map((table) => ({
      table,
      rows: host.api.storage.database().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    }));
  }

  async function dispatch(text: string, mention = false) {
    const handler = host.harness.registrations.hooks["message.dispatch"];

    if (handler === null) throw new Error("Missing dispatch hook");

    return handler(
      makeMessageDispatchHookContext({
        thread: {
          id: "member-chat",
          projectId,
          status: "pending",
          parentThreadId: null,
          visibility: "visible",
        },
        project: { id: projectId },
        input: {
          text,
          blocks: [
            {
              type: "text",
              text,
              mentions: mention
                ? [
                    {
                      start: 0,
                      end: 6,
                      resource: {
                        kind: "plugin",
                        pluginId: "canvas",
                        itemId: "mode:canvas",
                        label: "Canvas",
                      },
                    },
                  ]
                : [],
            },
          ],
        },
      }),
    );
  }

  return { host, board, section, state, dispatch };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const deniedInputs = {
  canvas_inspect: (test) => ({ board: test.board, id: "n1" }),
  canvas_edit: (test) => ({
    board: test.board,
    id: "n1",
    fields: { title: "Edited" },
    expectedVersions: { title: 1 },
  }),
  canvas_verify: (test) => ({ board: test.board, id: "n1" }),
  canvas_history: (test) => ({ board: test.board }),
  canvas_undo: (test) => ({ board: test.board }),
  canvas_redo: (test) => ({ board: test.board }),
  canvas_sources: (test) => ({ board: test.board }),
  canvas_source: (test) => ({
    board: test.board,
    id: "private-data",
    title: "Updated source",
    provider: "manual",
  }),
  canvas_refresh: (test) => ({ board: test.board, id: "private-data" }),
  canvas_dataset: (test) => ({ board: test.board, sourceId: "private-data" }),
  canvas_data: (test) => ({
    board: test.board,
    sourceId: "private-data",
    columns: [{ key: "value", label: "Value", type: "number" }],
    rows: [{ value: 1 }],
  }),
  canvas_source_credential: (test) => ({
    board: test.board,
    slot: "apiToken1",
    reference: "op://Example/Example/token",
  }),
  canvas_show: (test) => ({ board: test.board }),
  canvas_add: (test) => ({
    board: test.board,
    nodes: [{ id: "n3", kind: "note", title: "Added" }],
  }),
  canvas_update: (test) => ({ board: test.board, id: "n1", title: "Changed" }),
  canvas_compose: (test) => ({ board: test.board, composition: null }),
  canvas_link: (test) => ({ board: test.board, from: "n1", to: "n2" }),
  canvas_archive: (test) => ({ board: test.board, ids: ["n1"] }),
  canvas_image: (test) => ({ board: test.board, path: "private.png", id: "n3" }),
  canvas_project: () => ({}),
  canvas_section: () => ({ action: "list" }),
  canvas_view: () => ({ action: "list" }),
  canvas_project_add: () => ({ threadId: "origin", title: "Adopted board" }),
} satisfies { [Name in AgentToolName]: (test: Fixture) => JsonValue };

const builders = new Map(Object.entries(deniedInputs));

async function assertToolsDenied(test: Fixture, threadId: string, message: string) {
  const before = test.state();
  const registered = test.host.harness.registrations.agentTools;
  expect(registered.map((tool) => tool.name).sort()).toEqual([...builders.keys()].sort());
  expect(registered).toHaveLength(23);

  for (const tool of registered) {
    const build = builders.get(tool.name);

    if (build === undefined) throw new Error(`Missing agent input ${tool.name}`);
    const input = build(test);
    expect(tool.parse(input).ok, tool.name).toBe(true);
    await expect(
      test.host.harness.callAgentTool(tool.name, input, { threadId, projectId }),
      tool.name,
    ).rejects.toMatchObject({ message });
  }

  expect(test.state()).toEqual(before);
  expect(test.host.harness.sdk.callsTo("files.read")).toEqual([]);
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

describe("Canvas agent access", () => {
  it("denies all 23 tools for a member in the same private project before reads or writes", async () => {
    await assertToolsDenied(await fixture(), "member-chat", "Canvas not found");
  });

  it("rejects a null thread owner on every tool without treating the fake-host default as proof", async () => {
    await assertToolsDenied(
      await fixture(),
      "unknown-chat",
      "Canvas could not identify this chat's owner",
    );
  });

  it("exposes no dedicated sharing tool", async () => {
    const { host } = await fixture();
    expect(host.harness.registrations.agentTools.map((tool) => tool.name)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/(?:access|shar)/u)]),
    );
  });

  it("gives members no configuration even after sharing, while the owner keeps every tool", async () => {
    const { host } = await fixture();

    const configure = (id: string) =>
      host.harness.resolveAgentConfiguration(
        makePluginAgentConfigurationContext({
          thread: { id },
          project: { id: projectId },
        }),
      );

    expect(await configure("member-chat")).toEqual({ tools: [], skills: [], instructions: null });
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "team", teamLevel: "edit" },
      asOwner,
    );
    expect(await configure("member-chat")).toEqual({ tools: [], skills: [], instructions: null });
    const owner = await configure("owner-chat");
    expect(owner.tools.map((tool) => tool.name).sort()).toEqual([...builders.keys()].sort());
    expect(owner.skills).toEqual(["canvas", "canvas-style"]);
    expect(owner.instructions).toContain(marker);
  });

  it("does not enable Canvas when a member dispatches its mode mention", async () => {
    const test = await fixture();
    const before = test.state();
    expect(await test.dispatch("Canvas update", true)).toEqual({ action: "proceed" });
    expect(test.state()).toEqual(before);
    expect(
      rpcContract["mode.get"].output.parse(
        await test.host.harness.callRpc("mode.get", { threadId: "member-chat" }, asOwner),
      ).canvas,
    ).toBe(false);
  });

  it.each(["chat board", "linked canvas chat"])(
    "does not carry an owner's %s into a member continuation",
    async (source) => {
      const test = await fixture();
      const enabled = await test.host.harness.runCli(["on"], { threadId: "origin", projectId });
      expect(enabled.exitCode, enabled.stderr).toBe(0);
      await test.host.harness.callRpc(
        "node.add",
        { threadId: "origin", nodes: [{ id: "origin-node", kind: "note", title: marker }] },
        asOwner,
      );

      if (source === "linked canvas chat")
        await test.host.harness.callRpc(
          "project.adopt",
          { projectId, threadId: "origin", title: "Original section" },
          asOwner,
        );

      const original = await test.host.harness.callRpc(
        "board.get",
        { threadId: "origin" },
        asOwner,
      );

      const before = test.state();
      expect(await test.dispatch("Continue from @thread:origin")).toEqual({ action: "proceed" });
      expect(test.state()).toEqual(before);
      expect(await test.host.harness.callRpc("board.get", { threadId: "origin" }, asOwner)).toEqual(
        original,
      );
      expect(
        await test.host.harness.callRpc("project.link", { threadId: "member-chat" }, asOwner),
      ).toBeNull();
      expect(
        rpcContract["mode.get"].output.parse(
          await test.host.harness.callRpc("mode.get", { threadId: "member-chat" }, asOwner),
        ).canvas,
      ).toBe(false);
    },
  );

  it.each([
    ["canvas_section", { action: "create", input: { title: "Not allowed" } }],
    ["canvas_section", { action: "update", input: { title: "Not allowed" } }],
    ["canvas_section", { action: "move", input: { x: 50 } }],
    ["canvas_section", { action: "archive" }],
    ["canvas_section", { action: "restore" }],
    [
      "canvas_view",
      {
        action: "put",
        input: {
          title: "Not allowed",
          anchorKind: "free",
          rect: { x: 0, y: 0, width: 500, height: 500 },
        },
      },
    ],
    ["canvas_view", { action: "remove", input: { id: "private-view" } }],
  ])("checks private project access before the %s mutation branch", async (name, input) => {
    const test = await fixture();
    const tool = test.host.harness.registrations.agentTools.find((entry) => entry.name === name);

    if (tool === undefined) throw new Error(`Missing project tool ${name}`);
    expect(tool.parse(input).ok).toBe(true);
    const before = test.state();
    await expect(
      test.host.harness.callAgentTool(name, input, { threadId: "member-chat", projectId }),
    ).rejects.toMatchObject({ message: "Canvas not found" });
    expect(test.state()).toEqual(before);
  });
});
