import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { projectCanvasSchema } from "../project-contract.ts";
import { mediaManifestSchema } from "../media-contract.ts";
import plugin from "../server.ts";
import { asMember, asOwner, withTeam } from "./caller.ts";

const hosts: FakePluginHost[] = [];

const projectId = "p10-assets";

const content = await sharp({ create: { width: 2, height: 2, channels: 4, background: "red" } })
  .png()
  .toBuffer();

const id = createHash("sha256").update(content).digest("hex");

const routes = ["/asset", "/asset-info"];

const priya = asMember("u_priya");

async function fixture(chatBoard = false) {
  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      sdk: {
        projects: {
          get: async ({ projectId: key }) => ({
            id: key,
            name: "Private image canvas",
            kind: "standard",
            createdAt: 1,
            updatedAt: 1,
            gitRemoteUrl: null,
            sources: [],
          }),
        },
      },
    }),
  );

  hosts.push(host);
  host.harness.experimental_setThreadOwner("asset-chat", "local-owner");
  plugin(host.api);
  let boardKey: string;

  if (chatBoard) {
    const result = await host.harness.runCli(["on"], { threadId: "asset-chat", projectId });
    expect(result.exitCode, result.stderr).toBe(0);
    boardKey = "asset-chat";
  } else {
    const canvas = projectCanvasSchema.parse(
      await host.harness.callRpc(
        "project.section.create",
        { projectId, title: "Private image" },
        asOwner,
      ),
    );

    const section = canvas.sections[0];

    if (section === undefined) throw new Error("Missing image section");
    boardKey = section.id;
  }

  await host.harness.callRpc(
    "node.add",
    {
      threadId: boardKey,
      nodes: [{ id: "picture", kind: "note", title: "P10-SECRET" }],
    },
    asOwner,
  );
  const db = host.api.storage.database();
  db.prepare("INSERT INTO assets(id,mime,content) VALUES(?,?,?)").run(id, "image/png", content);
  db.prepare("UPDATE nodes SET kind='image',asset_id=? WHERE thread_id=? AND id='picture'").run(
    id,
    boardKey,
  );

  const manifest = mediaManifestSchema.parse({
    width: 2,
    height: 2,
    animated: false,
    originalUrl: `/asset?id=${id}`,
    variants: [
      { width: 2, height: 2, url: `/asset?id=${id}&width=2`, mime: "image/png", lossless: true },
    ],
  });

  db.prepare("INSERT INTO canvas_media(asset_id,manifest_json) VALUES(?,?)").run(
    id,
    JSON.stringify(manifest),
  );
  db.prepare("INSERT INTO canvas_media_variants(asset_id,width,content) VALUES(?,?,?)").run(
    id,
    2,
    content,
  );

  return { host, db, manifest };
}

async function expectError(response: Response, status: number, message: string) {
  expect(response.status).toBe(status);
  const body = await response.text();
  expect([message, JSON.stringify({ error: message })]).toContain(body);
  expect(body).not.toContain("P10-SECRET");
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

describe("Canvas asset access", () => {
  it.each(routes)("serves %s only to a reader of a referencing private board", async (route) => {
    const test = await fixture();
    const owner = await test.host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, asOwner);
    expect(owner.status).toBe(200);

    if (route === "/asset") expect(Buffer.from(await owner.arrayBuffer())).toEqual(content);
    else expect(await owner.json()).toEqual(test.manifest);
    await expectError(
      await test.host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, priya),
      404,
      "Asset not found",
    );
    await expectError(
      await test.host.harness.fetchHttp("GET", `${route}?id=${id}`),
      401,
      "Authentication required",
    );
  });

  it.each(routes)("permits %s after the owner grants team view access", async (route) => {
    const { host } = await fixture();
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "team", teamLevel: "view" },
      asOwner,
    );
    expect(
      (await host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, priya)).status,
    ).toBe(200);
  });

  it.each(routes)("keeps chat-board-only assets private on %s", async (route) => {
    const { host } = await fixture(true);
    expect(
      (await host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, asOwner)).status,
    ).toBe(200);
    await expectError(
      await host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, priya),
      404,
      "Asset not found",
    );
  });

  it.each(routes)(
    "makes unreferenced and nonexistent assets indistinguishable on %s",
    async (route) => {
      const { host, db } = await fixture();
      db.prepare("UPDATE nodes SET asset_id=NULL WHERE asset_id=?").run(id);

      for (const caller of [asOwner, priya]) {
        for (const assetId of [id, "f".repeat(64)])
          await expectError(
            await host.harness.fetchHttp("GET", `${route}?id=${assetId}`, undefined, caller),
            404,
            "Asset not found",
          );
      }

      await expectError(
        await host.harness.fetchHttp("GET", `${route}?id=${id}`),
        401,
        "Authentication required",
      );
    },
  );

  it("allows a shared reference to the same content-addressed asset without exposing a private board", async () => {
    const { host, db } = await fixture(true);

    const canvas = projectCanvasSchema.parse(
      await host.harness.callRpc(
        "project.section.create",
        { projectId, title: "Shared reference" },
        asOwner,
      ),
    );

    const section = canvas.sections[0];

    if (section === undefined) throw new Error("Missing shared section");
    await host.harness.callRpc(
      "node.add",
      { threadId: section.id, nodes: [{ id: "shared", kind: "note" }] },
      asOwner,
    );
    db.prepare("UPDATE nodes SET kind='image',asset_id=? WHERE thread_id=? AND id='shared'").run(
      id,
      section.id,
    );
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "team", teamLevel: "view" },
      asOwner,
    );

    for (const route of routes)
      expect(
        (await host.harness.fetchHttp("GET", `${route}?id=${id}`, undefined, priya)).status,
      ).toBe(200);
  });
});
