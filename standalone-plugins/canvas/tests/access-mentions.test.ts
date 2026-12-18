import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { nodeMentionItem } from "../contract.ts";
import { projectCanvasSchema } from "../project-contract.ts";
import plugin, { introduction } from "../server.ts";
import { asOwner, withTeam } from "./caller.ts";

const hosts: FakePluginHost[] = [];

const projectId = "p10-mentions";

const marker = "P10-SECRET";

async function fixture() {
  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      sdk: {
        threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId, projectId }) },
      },
    }),
  );

  hosts.push(host);

  for (const thread of ["owner-search", "member-search"])
    host.harness.experimental_setThreadOwner(thread, "local-owner");
  plugin(host.api);

  const canvas = projectCanvasSchema.parse(
    await host.harness.callRpc("project.section.create", { projectId, title: marker }, asOwner),
  );

  const section = canvas.sections[0];

  if (section === undefined) throw new Error("Missing mention section");
  await host.harness.callRpc(
    "node.add",
    {
      threadId: section.id,
      nodes: [
        { id: "secret", kind: "note", title: marker, body: `${marker} content` },
        { id: "prompt-one", kind: "note", title: marker, conversation: { id: "prompt-one" } },
      ],
    },
    asOwner,
  );

  for (const threadId of ["owner-search", "member-search"])
    await host.harness.callRpc(
      "project.join",
      { projectId, threadId, sectionId: section.id },
      asOwner,
    );
  host.harness.experimental_setThreadOwner("member-search", "u_priya");

  function provider(id: string) {
    const registered = host.harness.registrations.mentionProviders.find((entry) => entry.id === id);

    if (registered === undefined) throw new Error(`Missing mention provider ${id}`);

    return registered;
  }

  return { host, section, provider };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

describe("Canvas mention privacy", () => {
  it("resolves a private node to an access-checked tool pointer without reading its content", async () => {
    const { provider, section } = await fixture();
    const result = await provider("node").resolve(nodeMentionItem(section.id, "secret"));
    expect(result).toEqual({
      context: `The user mentioned Canvas node "secret" on board ${section.id}. Read it with canvas_inspect (id "secret", board {"sectionId":"${section.id}"}) before you answer or edit; that tool checks that this chat may open the canvas.`,
    });
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(await provider("selection").resolve(nodeMentionItem(section.id, "secret"))).toEqual(
      result,
    );
  });

  it("omits the board selector for a chat pointer and does not reveal whether the node exists", async () => {
    const { provider } = await fixture();
    const result = await provider("node").resolve("owner-search.missing");
    expect(result).toEqual({
      context:
        'The user mentioned Canvas node "missing" on board owner-search. Read it with canvas_inspect (id "missing") before you answer or edit; that tool checks that this chat may open the canvas.',
    });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it("returns the same fixed conversation instruction for an existing and missing board", async () => {
    const { provider, section } = await fixture();

    const existing = await provider("conversation").resolve(
      nodeMentionItem(section.id, "prompt-one"),
    );

    const missing = await provider("conversation").resolve("missing-board.prompt-one");
    expect(missing).toEqual(existing);
    expect(existing?.context).toContain("Canvas conversation prompt-one");
    expect(existing?.context).toContain("#canvas-node-MODULE_ID");
    expect(JSON.stringify(existing)).not.toContain(marker);
  });

  it("denies member search even when a legacy link points at the private canvas", async () => {
    const { provider } = await fixture();
    expect(
      await provider("node").search({
        trigger: "@",
        query: "",
        threadId: "member-search",
        projectId,
      }),
    ).toEqual([]);
  });

  it("preserves the owner's node search and excludes an unreadable linked board", async () => {
    const { host, provider, section } = await fixture();
    const context = { trigger: "@" as const, query: "secret", threadId: "owner-search", projectId };
    const results = await provider("node").search(context);
    expect(results).toContainEqual(
      expect.objectContaining({ id: nodeMentionItem(section.id, "secret"), title: marker }),
    );
    host.api.storage
      .database()
      .prepare("UPDATE canvas_projects SET owner_user_id='u_sam' WHERE project_id=?")
      .run(projectId);
    expect(await provider("node").search(context)).toEqual([]);
  });

  it("keeps the static mode instruction unchanged", async () => {
    const { provider } = await fixture();
    expect(await provider("mode").resolve("canvas")).toEqual({ context: introduction });
  });
});
