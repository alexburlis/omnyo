import plugin from "../server";
import { afterEach, describe, expect, it } from "vitest";
import { defineCli } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { CanvasAccess } from "../lib/access";
import { CanvasService } from "../lib/service";
import { SourceService } from "../lib/sources";
import { projectIntegration } from "../project-server";
import { addInputSchema, editInputSchema, updateInputSchema } from "../contract";
import {
  datasetPushInputSchema,
  sourceCredentialInputSchema,
  sourceInputSchema,
} from "../source-contract";
import { ownerAudience, withTeam } from "./caller";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

function fixture() {
  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      sdk: {
        projects: {
          get: async ({ projectId }) => ({
            id: projectId,
            name: "Private",
            kind: "standard",
            createdAt: 0,
            updatedAt: 0,
            sources: [],
            gitRemoteUrl: null,
          }),
        },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, projectId: "p", title: "Owner chat" }),
        },
      },
    }),
  );

  hosts.push(host);
  const service = new CanvasService(host.api, ownerAudience);
  const sources = new SourceService(host.api, ownerAudience);
  const access = new CanvasAccess(host.api, service);

  const integration = projectIntegration(host.api, service, sources, ownerAudience, access);

  const section = integration.projects.createSection({
    projectId: "p",
    title: "P10-SECRET",
    actor: "human",
  });

  host.harness.experimental_setThreadOwner("member", "u_priya");
  host.harness.experimental_setThreadOwner("origin", "local-owner");

  host.api.cli.register(
    defineCli({ name: "canvas", summary: "Canvas", commands: integration.commands }),
  );

  return { host, integration, section, access };
}

describe("project Canvas CLI access", () => {
  const denied = [
    ["show"],
    ["sections"],
    ["views"],
    ["journal"],
    ["chats"],
    ["chat", "--at", "free", "--prompt", "Hello"],
    ["add", "origin"],
    ["join"],
    ["undo"],
    ["redo"],
    ["section", "create", "--input", '{"title":"New section"}'],
    [
      "view",
      "put",
      "--input",
      '{"title":"New view","anchorKind":"free","rect":{"x":0,"y":0,"width":400,"height":300}}',
    ],
    ["return", "SECTION"],
  ];

  it.each(denied.map((argv) => [argv.join(" "), argv] as const))(
    "denies %s before exposing private data or changing state",
    async (_name, argv) => {
      const { host, integration, section } = fixture();
      const revision = integration.projects.get("p").revision;

      const result = await host.harness.runCli(
        ["project", ...argv.map((arg) => (arg === "SECTION" ? section.id : arg)), "--project", "p"],
        { threadId: "member", projectId: "p" },
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Canvas not found");
      expect(result.stdout).not.toContain("P10-SECRET");
      expect(integration.projects.get("p").revision).toBe(revision);
      expect(host.harness.sdk.callsTo("threads.spawn")).toEqual([]);
    },
  );
  it("keeps the outside-chat owner read command working", async () => {
    const { host } = fixture();
    const result = await host.harness.runCli(["project", "show", "--project", "p"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("P10-SECRET");
  });
  it("allows a shared viewer to read but not mutate or list owner chats", async () => {
    const { host, access } = fixture();
    access.set(
      { userId: "local-owner", role: "owner", via: "cli" },
      { projectId: "p", visibility: "team", teamLevel: "view" },
    );
    const context = { threadId: "member", projectId: "p" };
    const read = await host.harness.runCli(["project", "show", "--project", "p"], context);
    expect(read.exitCode, read.stderr).toBe(0);
    expect(JSON.parse(read.stdout).chats).toEqual([]);

    const write = await host.harness.runCli(
      ["project", "section", "create", "--project", "p", "--input", '{"title":"Denied"}'],
      context,
    );

    expect(write.stderr).toContain("You can view this canvas but not edit it.");
    const chats = await host.harness.runCli(["project", "chats", "--project", "p"], context);
    expect(chats.stderr).toContain("Only the canvas owner can do that.");
  });
});

function fullFixture() {
  const host = withTeam(createFakePluginHost({ pluginId: "canvas" }));
  hosts.push(host);
  plugin(host.api);
  host.harness.experimental_setThreadOwner("member", "u_priya");
  host.harness.experimental_setThreadOwner("origin", "local-owner");
  const db = host.api.storage.database();
  db.prepare(
    "INSERT INTO canvas_projects(project_id,created_at,home_view_id) VALUES ('p',0,NULL)",
  ).run();
  db.prepare(
    "INSERT INTO canvas_regions(id,project_id,title,x,y,ord,created_by,created_at) VALUES ('sec_private','p','P10-SECRET',0,0,0,'human',0)",
  ).run();

  const revision = () =>
    db
      .prepare<[], { revision: number }>(
        "SELECT revision FROM canvas_projects WHERE project_id='p'",
      )
      .get()?.revision;

  return { host, section: { id: "sec_private" }, revision };
}

describe("board Canvas CLI access", () => {
  const boardCommands = [
    ["show"],
    ["inspect", "n1"],
    ["verify"],
    ["history"],
    ["sources"],
    ["dataset", "s1"],
    [
      "edit",
      "--input",
      JSON.stringify(
        editInputSchema.parse({
          id: "n1",
          fields: { title: "Updated note" },
          expectedVersions: { title: 0 },
        }),
      ),
    ],
    ["undo"],
    ["redo"],
    ["duplicate", "n1"],
    [
      "source",
      "--input",
      JSON.stringify(
        sourceInputSchema.parse({ id: "s1", title: "Manual source", provider: "manual" }),
      ),
    ],
    ["refresh", "s1"],
    [
      "data",
      "--input",
      JSON.stringify(
        datasetPushInputSchema.parse({
          sourceId: "s1",
          columns: [{ key: "value", label: "Value", type: "number" }],
          rows: [{ value: 1 }],
        }),
      ),
    ],
    [
      "source-credential",
      "--input",
      JSON.stringify(
        sourceCredentialInputSchema.parse({
          slot: "apiToken1",
          reference: "op://Example/Example/token",
        }),
      ),
    ],
    [
      "add",
      "--input",
      JSON.stringify(
        addInputSchema.parse({ nodes: [{ id: "n2", kind: "note", title: "Added note" }] }),
      ),
    ],
    [
      "update",
      "--input",
      JSON.stringify(updateInputSchema.parse({ id: "n1", title: "Updated note" })),
    ],
    ["compose", "--input", "{}"],
    ["link", "n1", "n2"],
    ["archive", "n1"],
  ];

  it.each(boardCommands.map((argv) => [argv.join(" "), argv] as const))(
    "denies %s on a private section",
    async (_name, argv) => {
      const { host, section, revision } = fullFixture();
      const before = revision();

      const result = await host.harness.runCli(
        [...argv, "--section", section.id, "--project", "p"],
        { threadId: "member", projectId: "p" },
      );

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Canvas not found");
      expect(result.stdout).not.toContain("P10-SECRET");
      expect(revision()).toBe(before);
    },
  );
  it.each([["on"], ["off"], ["move-from", "origin"]])(
    "denies chat operation %s",
    async (...argv) => {
      const { host } = fullFixture();
      const result = await host.harness.runCli(argv, { threadId: "member", projectId: "p" });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Canvas not found");
    },
  );
  it("denies image before reading the supplied workspace file", async () => {
    const { host, section } = fullFixture();

    const result = await host.harness.runCli(
      ["image", "/nonexistent/private-image.png", "--board-section", section.id, "--project", "p"],
      { threadId: "member", projectId: "p" },
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Canvas not found");
    expect(result.stderr).not.toContain("ENOENT");
  });
});
