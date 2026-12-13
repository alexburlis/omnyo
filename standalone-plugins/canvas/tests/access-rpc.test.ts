import { afterEach, describe, expect, it } from "vitest";
import type { JsonValue } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { rpcContract } from "../contract.ts";
import manifest from "../package.json";
import { rpcAccess, type AccessRule } from "../access-contract.ts";
import { readLunaSection } from "../project-server.ts";
import { projectCanvasSchema } from "../project-contract.ts";
import plugin from "../server.ts";
import { asMember, asOwner, team, withTeam } from "./caller.ts";

const hosts: FakePluginHost[] = [];

const projectId = "p10-private";

const marker = "P10-SECRET";

const priya = asMember("u_priya");

const rect = { x: 0, y: 0, width: 800, height: 600 };

type Caller = Parameters<FakePluginHost["harness"]["callRpc"]>[2];

async function fixture(ownerState = true) {
  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      sdk: {
        projects: {
          get: async ({ projectId: id }) => ({
            id,
            name: `${marker} project`,
            kind: "standard",
            createdAt: 1,
            updatedAt: 1,
            gitRemoteUrl: null,
            sources: [],
          }),
          list: async () => [
            {
              id: projectId,
              name: `${marker} project`,
              kind: "standard",
              createdAt: 1,
              updatedAt: 1,
              gitRemoteUrl: null,
              sources: [],
            },
          ],
        },
        threads: {
          get: async ({ threadId }) => makeThreadResponse({ id: threadId, projectId }),
          list: async () =>
            ["origin", "owner-chat", "new-chat", "join-chat"].map((id) =>
              makeThreadResponse({ id, projectId }),
            ),
        },
      },
    }),
  );

  hosts.push(host);

  for (const id of ["origin", "owner-chat", "new-chat", "join-chat"])
    host.harness.experimental_setThreadOwner(id, "local-owner");
  plugin(host.api);

  async function call(method: string, input: JsonValue, caller: Caller = asOwner) {
    return host.harness.callRpc(method, input, caller);
  }

  async function canvas() {
    return projectCanvasSchema.parse(await call("project.get", { projectId }));
  }

  if (ownerState) {
    const enabled = await host.harness.runCli(["on"], { threadId: "origin", projectId });
    expect(enabled.exitCode, enabled.stderr).toBe(0);
    await call("node.add", {
      threadId: "origin",
      nodes: [
        { id: "n1", kind: "note", title: `${marker} node`, body: `${marker} body` },
        { id: "n2", kind: "note", title: `${marker} second node` },
      ],
    });
    await call("project.adopt", { projectId, threadId: "origin", title: `${marker} section` });
  } else {
    await call("project.section.create", { projectId, title: `${marker} section` });
  }

  const section = (await canvas()).sections[0];

  if (section === undefined) throw new Error("Missing private section");
  const board = { sectionId: section.id };

  if (!ownerState)
    await call("node.add", {
      board,
      nodes: [
        { id: "n1", kind: "note", title: `${marker} node` },
        { id: "n2", kind: "note", title: `${marker} second node` },
      ],
    });
  await call("project.section.create", { projectId, title: "Second section" });
  const second = (await canvas()).sections.find((entry) => entry.id !== section.id);

  if (second === undefined) throw new Error("Missing second section");

  if (ownerState)
    await call("project.chat.put", {
      projectId,
      threadId: "owner-chat",
      regionId: section.id,
      anchorKind: "section",
      anchorId: section.id,
      x: 20,
      y: 30,
    });
  await call("project.view.put", {
    projectId,
    title: `${marker} view`,
    anchorKind: ownerState ? "chat" : "section",
    regionId: section.id,
    anchorId: ownerState ? "owner-chat" : section.id,
    rect,
  });
  const viewId = (await canvas()).views.find((view) => view.title === `${marker} view`)?.id;

  if (viewId === undefined) throw new Error("Missing private view");
  await call("source.put", {
    board,
    source: {
      id: "private-data",
      title: `${marker} source`,
      provider: "manual",
    },
  });

  const journal = rpcContract["project.journal"].output.parse(
    await call("project.journal", { projectId }),
  );

  const changeId = journal[0]?.id;

  const history = rpcContract["board.history"].output.parse(await call("board.history", { board }));

  const boardChangeId = history.entries[0]?.id;

  if (changeId === undefined || boardChangeId === undefined)
    throw new Error("Missing private journal history");

  function state() {
    const database = host.api.storage.database();

    return [
      "canvas_projects",
      "canvas_regions",
      "canvas_views",
      "canvas_chats",
      "canvas_board_aliases",
      "canvas_threads",
      "nodes",
      "edges",
      "canvas_project_journal",
      "canvas_history",
      "canvas_field_versions",
      "canvas_sources",
      "canvas_members",
    ].map((table) => ({
      table,
      rows: database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    }));
  }

  async function share(level: "view" | "edit") {
    await call("access.set", { projectId, visibility: "team", teamLevel: level });
  }

  return {
    host,
    call,
    canvas,
    state,
    share,
    board,
    section,
    second,
    changeId,
    boardChangeId,
    viewId,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const deniedInputs = {
  "item.get": () => ({ itemId: "ci_00000000-0000-0000-0000-000000000000" }),
  "item.list": () => ({}),
  "item.edit": () => ({
    itemId: "ci_00000000-0000-0000-0000-000000000000",
    expectedVersion: "0".repeat(64),
    fields: { body: "Changed" },
  }),
  "item.comment": () => ({ itemId: "ci_00000000-0000-0000-0000-000000000000", body: "Comment" }),
  "item.access.get": (test) => ({ board: test.board, nodeId: "n1" }),
  "item.access.set": () => ({ itemId: "ci_00000000-0000-0000-0000-000000000000", members: [] }),
  "members.prune": () => ({ userId: "u_priya" }),
  "access.viewer": () => ({}),
  "access.list": () => ({}),
  "access.get": () => ({ projectId }),
  "access.set": () => ({ projectId, visibility: "team", teamLevel: "edit" }),
  "project.get": () => ({ projectId }),
  "project.lunaSection": (test) => ({ projectId, sectionId: test.section.id }),
  "project.info": () => ({ projectId }),
  "project.journal": () => ({ projectId }),
  "project.section.create": () => ({ projectId, title: "New section" }),
  "project.section.update": (test) => ({ projectId, sectionId: test.section.id, title: "Changed" }),
  "project.section.move": (test) => ({ projectId, sectionId: test.section.id, x: 200, y: 300 }),
  "project.section.archive": (test) => ({ projectId, sectionId: test.section.id }),
  "project.section.restore": (test) => ({ projectId, sectionId: test.section.id }),
  "project.view.put": (test) => ({
    projectId,
    id: test.viewId,
    title: "Changed",
    anchorKind: "section",
    regionId: test.section.id,
    anchorId: test.section.id,
    rect,
  }),
  "project.view.remove": (test) => ({ projectId, id: test.viewId }),
  "project.view.reorder": (test) => ({ projectId, ids: [test.viewId] }),
  "project.view.home": (test) => ({ projectId, id: test.viewId }),
  "project.chat.changes": () => ({ projectId, threadId: "owner-chat" }),
  "project.boards": () => ({ projectId }),
  "project.chat.put": (test) => ({
    projectId,
    threadId: "new-chat",
    regionId: test.section.id,
    anchorKind: "section",
    anchorId: test.section.id,
    x: 0,
    y: 0,
  }),
  "project.chat.move": (test) => ({
    projectId,
    threadId: "owner-chat",
    regionId: test.second.id,
    anchorKind: "section",
    anchorId: test.second.id,
    x: 100,
    y: 100,
  }),
  "project.chat.resolve": () => ({ projectId, threadId: "owner-chat", resolved: true }),
  "project.adopt": () => ({ projectId, threadId: "new-chat", title: "Adopted" }),
  "project.return": (test) => ({ projectId, sectionId: test.section.id }),
  "project.join": (test) => ({ projectId, threadId: "join-chat", sectionId: test.section.id }),
  "project.undo": (test) => ({ projectId, changeId: test.changeId }),
  "project.redo": (test) => ({ projectId, changeId: test.changeId }),
  "project.unseen": () => ({ projectId }),
  "project.actions": () => ({ threadIds: ["origin", "owner-chat"] }),
  "project.view.resolve": (test) => ({ projectId, viewId: test.viewId }),
  "project.link": () => ({ threadId: "origin" }),
  "project.boardProject": () => ({ threadId: "owner-chat" }),
  "mode.get": (test) => ({ board: test.board }),
  "mode.off": () => ({ threadId: "owner-chat" }),
  "workspace.get": () => ({ threadId: "owner-chat" }),
  "board.get": (test) => ({ board: test.board }),
  "board.batch": (test) => ({
    boards: [test.board, { threadId: "owner-chat" }],
    includeSources: true,
    includeMedia: true,
  }),
  "board.compose": (test) => ({ board: test.board, composition: null }),
  "board.markSeen": (test) => ({ board: test.board, revision: 1 }),
  "board.link": (test) => ({ board: test.board, from: "n1", to: "n2", label: "Related" }),
  "board.history": (test) => ({ board: test.board }),
  "board.historySummary": (test) => ({ board: test.board }),
  "board.historyDetail": (test) => ({ board: test.board, changeId: test.boardChangeId }),
  "board.undo": (test) => ({ board: test.board, changeId: test.boardChangeId }),
  "board.redo": (test) => ({ board: test.board, changeId: test.boardChangeId }),
  "node.add": (test) => ({
    board: test.board,
    nodes: [{ id: "n3", kind: "note", title: "Added" }],
  }),
  "node.duplicate": (test) => ({ board: test.board, id: "n1" }),
  "node.inspect": (test) => ({ board: test.board, id: "n1" }),
  "node.edit": (test) => ({
    board: test.board,
    id: "n1",
    fields: { title: "Changed" },
    expectedVersions: { title: 1 },
  }),
  "node.move": (test) => ({ board: test.board, id: "n1", position: { x: 200, y: 100 } }),
  "node.pin": (test) => ({ board: test.board, id: "n1", pinned: true }),
  "node.archive": (test) => ({ board: test.board, id: "n1" }),
  "render.report": (test) => ({ board: test.board, reports: [] }),
  "node.verify": (test) => ({ board: test.board, id: "n1" }),
  "source.list": (test) => ({ board: test.board }),
  "source.put": (test) => ({
    board: test.board,
    source: { id: "new-data", title: "New data", provider: "manual" },
  }),
  "source.refresh": (test) => ({ board: test.board, id: "private-data" }),
  "source.pause": (test) => ({ board: test.board, id: "private-data", paused: true }),
  "source.push": (test) => ({
    board: test.board,
    sourceId: "private-data",
    columns: [{ key: "value", label: "Value", type: "number" }],
    rows: [{ value: 1 }],
  }),
  "source.credential": (test) => ({
    board: test.board,
    slot: "apiToken1",
    reference: "op://Example/Example/token",
  }),
} satisfies { [Method in keyof typeof rpcContract]: (test: Fixture) => JsonValue };

const inputsByMethod = new Map(Object.entries(deniedInputs));

const methods = Object.entries(rpcAccess);

function inputFor(method: string, test: Fixture) {
  const input = inputsByMethod.get(method);

  if (input === undefined) throw new Error(`Missing denial input: ${method}`);

  return input(test);
}

function viewerError(rule: AccessRule, method?: string) {
  if (method === "project.lunaSection") return "Canvas not found";

  switch (rule.kind) {
    case "write":
    case "replay":
      return "You can view this canvas but not edit it.";
    case "canvasOwner":
      return "Only the canvas owner can do that.";
    case "workspaceOwner":
      return "Only the workspace owner can change data sources.";
    case "sharing":
      return "Only the canvas owner can change sharing.";
    case "coreTeam":
    case "ownerChat":
      return "Canvas not found";
    case "item":
      return method === "item.list" ? null : "Canvas item not found";
    case "itemSharing":
      return method === "item.access.get"
        ? "Only the canvas owner can do that."
        : "Canvas item not found";
    case "read":
    case "signedIn":
    case "filter":
      return null;
  }
}

function privateResult(method: string, test: Fixture) {
  switch (method) {
    case "access.viewer":
      return { userId: "u_priya", role: "member", membershipGeneration: 0 };
    case "item.list":
    case "access.list":
    case "project.actions":
      return [];
    case "project.view.resolve":
    case "project.link":
      return null;
    case "project.unseen":
      return { sectionIds: [] };
    case "mode.get":
      return { canvas: false, unseen: false, startedBy: null, movedTo: null };
    case "board.batch":
      return {
        entries: [
          { key: test.section.id, board: null },
          { key: "owner-chat", board: null },
        ],
        media: [],
      };
    default:
      throw new Error(`Unexpected readable private result: ${method}`);
  }
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

describe("Canvas RPC access boundary", () => {
  it("prunes only the revoked member's explicit shares, including on retry", async () => {
    const test = await fixture();
    await test.call("access.set", {
      projectId,
      visibility: "people",
      members: [
        { userId: "u_priya", level: "edit" },
        { userId: "u_sam", level: "view" },
      ],
    });

    test.host.harness.experimental_setTeamMembers(
      team.filter((member) => member.userId !== "u_priya"),
    );

    const core = {
      experimental_caller: { kind: "plugin", pluginId: "__omnyo_core_team__" },
    } as const;

    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await test.call("members.prune", { userId: "u_priya" }, core)).toEqual({ ok: true });
    }

    await expect(test.call("project.get", { projectId }, priya)).rejects.toThrow(
      "Canvas not found",
    );
    await expect(test.call("project.get", { projectId }, asMember("u_sam"))).resolves.toBeDefined();
  });
  it("opens protected Canvas endpoints to workspace members", () => {
    expect(manifest.omnyo.multiUser).toBe(true);
  });
  it("projects only links in the named section without joining or writing", async () => {
    const test = await fixture();
    const before = test.state();
    const canvas = await test.canvas();
    const selected = readLunaSection(canvas, test.section.id);
    expect(selected.links.some((link) => link.threadId === "owner-chat")).toBe(true);
    expect(selected.revision).toBe(canvas.revision);
    expect(JSON.stringify(selected)).not.toContain(marker);
    expect(readLunaSection(canvas, test.second.id).links).toEqual([]);
    expect(() => readLunaSection(canvas, "missing")).toThrow("Canvas not found");
    await expect(
      test.call("project.lunaSection", { projectId, sectionId: test.section.id }),
    ).rejects.toThrow("Canvas not found");
    expect(test.state()).toEqual(before);
  });

  it("enumerates all registered methods with schema-valid denial inputs", async () => {
    const test = await fixture();
    const registered = test.host.harness.registrations.rpcMethods;
    expect(registered.sort()).toEqual(Object.keys(rpcAccess).sort());
    expect(registered).toHaveLength(67);
    expect([...inputsByMethod.keys()].sort()).toEqual(Object.keys(rpcContract).sort());

    for (const [method, definition] of Object.entries(rpcContract))
      expect(definition.input.safeParse(inputFor(method, test)).success, method).toBe(true);
    expect(JSON.stringify(await test.canvas())).toContain(marker);
    expect(JSON.stringify(test.state())).toContain(marker);
  });

  it.each(["cli", "agent"] as const)(
    "refuses sharing changes from an owner's %s RPC",
    async (callerSurface) => {
      const test = await fixture();
      const before = test.state();
      await expect(
        test.call(
          "access.set",
          { projectId, visibility: "team", teamLevel: "edit" },
          { ...asOwner, callerSurface },
        ),
      ).rejects.toThrow("Change canvas sharing in the Omnyo app.");
      expect(test.state()).toEqual(before);
    },
  );

  it("denies or empties every private-canvas method without disclosing content", async () => {
    const test = await fixture();
    const before = test.state();

    for (const [method, rule] of methods) {
      const pending = test.call(method, inputFor(method, test), priya);

      if (rule.kind === "filter" || rule.kind === "signedIn" || method === "item.list") {
        const result = await pending;
        expect(result, method).toEqual(privateResult(method, test));
        expect(JSON.stringify(result), method).not.toContain(marker);
      } else {
        await expect(pending, method).rejects.toMatchObject({
          message:
            method.startsWith("item.") && method !== "item.access.get"
              ? "Canvas item not found"
              : "Canvas not found",
        });
      }
    }

    expect(test.state()).toEqual(before);
  });

  it("requires a verified human principal on every registered method", async () => {
    const test = await fixture();
    const before = test.state();

    for (const [method] of methods)
      await expect(
        test.call(method, inputFor(method, test), {
          experimental_caller: { kind: "client" },
          experimental_callerUser: null,
        }),
        method,
      ).rejects.toMatchObject({ message: "Authentication required" });
    expect(test.state()).toEqual(before);
  });

  it("refuses every plugin caller even when the host supplies the owner principal", async () => {
    const test = await fixture();
    const before = test.state();

    for (const [method] of methods.filter(([method]) => method !== "item.get"))
      await expect(
        test.call(method, inputFor(method, test), {
          experimental_caller: { kind: "plugin", pluginId: "x" },
          experimental_callerUser: asOwner.experimental_callerUser,
        }),
        method,
      ).rejects.toMatchObject({ message: "Canvas is not available to other plugins." });
    expect(test.state()).toEqual(before);
  });

  it("lets viewers read while every write path leaves all persisted state unchanged", async () => {
    const test = await fixture();
    await test.share("view");
    const before = test.state();

    for (const [method, rule] of methods) {
      const pending = test.call(method, inputFor(method, test), priya);
      const error = viewerError(rule, method);

      if (error !== null) await expect(pending, method).rejects.toMatchObject({ message: error });
      else await pending;
      expect(test.state(), method).toEqual(before);
    }
  });

  it("allows editor writes to both project and board targets", async () => {
    const test = await fixture();
    await test.share("edit");
    await test.call(
      "project.section.update",
      {
        projectId,
        sectionId: test.section.id,
        title: "Priya edited the section",
      },
      priya,
    );
    await test.call(
      "node.add",
      {
        board: test.board,
        nodes: [{ id: "n3", kind: "note", title: "Priya added a node" }],
      },
      priya,
    );
    expect(
      (await test.canvas()).sections.find((entry) => entry.id === test.section.id)?.title,
    ).toBe("Priya edited the section");

    const board = rpcContract["board.get"].output.parse(
      await test.call("board.get", { board: test.board }, priya),
    ).board;

    expect(board?.nodes.some((node) => node.title === "Priya added a node")).toBe(true);
  });

  it("refuses all canvas-owner, workspace-owner and sharing operations to an editor", async () => {
    const test = await fixture();
    await test.share("edit");
    const before = test.state();

    for (const [method, rule] of methods) {
      if (!["canvasOwner", "workspaceOwner", "sharing", "ownerChat"].includes(rule.kind)) continue;
      await expect(test.call(method, inputFor(method, test), priya), method).rejects.toMatchObject({
        message: viewerError(rule),
      });
    }

    expect(test.state()).toEqual(before);
  });

  it("scrubs owner chats, origins and chat view anchors from editor project outputs", async () => {
    const test = await fixture();
    await test.share("edit");
    const owner = await test.canvas();
    expect(owner.chats.length).toBeGreaterThan(0);
    expect(owner.sections.some((section) => section.originThreadId === "origin")).toBe(true);
    expect(
      owner.views.some((view) => view.anchorKind === "chat" && view.anchorId === "owner-chat"),
    ).toBe(true);
    const editor = projectCanvasSchema.parse(await test.call("project.get", { projectId }, priya));
    expect(editor.chats).toEqual([]);
    expect(editor.sections.every((section) => section.originThreadId === null)).toBe(true);
    expect(
      editor.views
        .filter((view) => view.anchorKind === "chat")
        .every((view) => view.anchorId === null),
    ).toBe(true);
  });

  it("documents owner client sharing, including the host identity used by CLI and agents", async () => {
    const test = await fixture();

    const shared = rpcContract["access.set"].output.parse(
      await test.call(
        "access.set",
        {
          projectId,
          visibility: "team",
          teamLevel: "view",
        },
        asOwner,
      ),
    );

    expect(shared.visibility).toBe("team");
    expect(shared.teamLevel).toBe("view");
    expect(
      rpcContract["access.get"].output.parse(await test.call("access.get", { projectId }, priya))
        .level,
    ).toBe("view");
  });

  it("keeps the remembered team level when omitted and removes off-roster grants", async () => {
    const test = await fixture();
    await test.share("view");

    const result = rpcContract["access.set"].output.parse(
      await test.call("access.set", {
        projectId,
        visibility: "people",
        members: [{ userId: "u_priya", level: "edit" }],
      }),
    );

    expect(result.teamLevel).toBe("view");
    test.host.api.storage
      .database()
      .prepare("INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES(?,?,?,?)")
      .run(projectId, "u_gone", "edit", 1);

    const current = rpcContract["access.get"].output.parse(
      await test.call("access.get", { projectId }),
    );

    expect(current.people.map((person) => person.userId)).toEqual(["u_priya"]);
    expect(current.peopleCount).toBe(2);
    expect(
      test.host.api.storage
        .database()
        .prepare("SELECT user_id FROM canvas_members WHERE user_id='u_gone'")
        .all(),
    ).toEqual([]);
  });

  it.each([
    { input: { visibility: "people" }, message: "Choose at least one person." },
    { input: { visibility: "people", members: [] }, message: "Choose at least one person." },
    {
      input: { visibility: "people", members: [{ userId: "u_gone", level: "view" }] },
      message: "That person isn't on your team.",
    },
    {
      input: { visibility: "people", members: [{ userId: "local-owner", level: "edit" }] },
      message: "The owner already has access.",
    },
    {
      input: {
        visibility: "people",
        members: [
          { userId: "u_priya", level: "edit" },
          { userId: "u_priya", level: "view" },
        ],
      },
      message: "Each person can be listed once.",
    },
  ])("rejects invalid sharing atomically: $message", async ({ input, message }) => {
    const test = await fixture();
    const before = test.state();
    await expect(
      test.host.harness.callRpc("access.set", { projectId, ...input }, asOwner),
    ).rejects.toMatchObject({
      message,
    });
    expect(test.state()).toEqual(before);
  });

  it.each(["adopt", "return", "chat put", "chat move", "chat resolve", "join"])(
    "denies editor undo and redo of owner-only %s journal entries",
    async (operation) => {
      const test = await fixture(false);

      if (operation === "adopt" || operation === "return") {
        const enabled = await test.host.harness.runCli(["on"], { threadId: "origin", projectId });
        expect(enabled.exitCode, enabled.stderr).toBe(0);
        await test.call("node.add", {
          threadId: "origin",
          nodes: [{ id: "n1", kind: "note", title: "Original board" }],
        });
      }

      if (operation === "return")
        await test.call("project.adopt", { projectId, threadId: "origin", title: "Adopted board" });

      if (operation === "chat move" || operation === "chat resolve")
        await test.call("project.chat.put", {
          projectId,
          threadId: "owner-chat",
          anchorKind: "section",
          regionId: test.section.id,
          anchorId: test.section.id,
          x: 0,
          y: 0,
        });
      await test.share("edit");

      switch (operation) {
        case "adopt":
          await test.call("project.adopt", {
            projectId,
            threadId: "origin",
            title: "Adopted board",
          });
          break;
        case "return": {
          const adopted = (await test.canvas()).sections.find(
            (section) => section.originThreadId === "origin",
          );

          if (adopted === undefined) throw new Error("Missing adopted board");
          await test.call("project.return", { projectId, sectionId: adopted.id });
          break;
        }

        case "chat put":
          await test.call("project.chat.put", {
            projectId,
            threadId: "owner-chat",
            anchorKind: "section",
            regionId: test.section.id,
            anchorId: test.section.id,
            x: 0,
            y: 0,
          });
          break;
        case "chat move":
          await test.call("project.chat.move", {
            projectId,
            threadId: "owner-chat",
            anchorKind: "section",
            regionId: test.second.id,
            anchorId: test.second.id,
            x: 200,
            y: 100,
          });
          break;
        case "chat resolve":
          await test.call("project.chat.resolve", {
            projectId,
            threadId: "owner-chat",
            resolved: true,
          });
          break;
        case "join":
          await test.call("project.join", {
            projectId,
            threadId: "join-chat",
            sectionId: test.section.id,
          });
          break;
        default:
          throw new Error(`Unknown replay operation: ${operation}`);
      }

      const journal = rpcContract["project.journal"].output.parse(
        await test.call("project.journal", { projectId }),
      );

      const changeId = journal[0]?.id;

      if (changeId === undefined) throw new Error("Missing owner change");
      const applied = test.state();
      await expect(test.call("project.undo", { projectId, changeId }, priya)).rejects.toMatchObject(
        { message: "Only the canvas owner can do that." },
      );
      expect(test.state()).toEqual(applied);
      await test.call("project.undo", { projectId, changeId });
      const undone = test.state();
      await expect(test.call("project.redo", { projectId, changeId }, priya)).rejects.toMatchObject(
        { message: "Only the canvas owner can do that." },
      );
      expect(test.state()).toEqual(undone);
    },
  );

  it("allows an editor to undo her own section edit without owner state", async () => {
    const test = await fixture(false);
    await test.share("edit");
    await test.call(
      "project.section.update",
      { projectId, sectionId: test.section.id, title: "Priya's edit" },
      priya,
    );

    const journal = rpcContract["project.journal"].output.parse(
      await test.call("project.journal", { projectId }, priya),
    );

    const changeId = journal[0]?.id;

    if (changeId === undefined) throw new Error("Missing editor change");

    const result = projectCanvasSchema.parse(
      await test.call("project.undo", { projectId, changeId }, priya),
    );

    expect(result.sections.find((section) => section.id === test.section.id)?.title).toBe(
      `${marker} section`,
    );
  });
});
