import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { nodeInspectionSchema } from "../contract";
import { projectCanvasSchema } from "../project-contract";
import { itemAccessSchema, itemSchema, itemRealtimeChannel } from "../lib/item-contract";
import plugin from "../server";
import { CanvasService } from "../lib/service";
import { asMember, asOwner, ownerAudience, team, withTeam } from "./caller";

const hosts: FakePluginHost[] = [];

const member = asMember("u_priya");

const projectId = "item-fixture";

async function setup() {
  let privateMetadata = false;

  const host = withTeam(
    createFakePluginHost({
      pluginId: "canvas",
      sdk: {
        projects: {
          get: async ({ projectId: id }) => {
            if (privateMetadata)
              throw Object.assign(new Error("Project not found"), { code: "project_not_found" });

            return {
              id,
              name: "Private project title",
              kind: "standard",
              createdAt: 1,
              updatedAt: 1,
              gitRemoteUrl: null,
              sources: [],
            };
          },
        },
      },
    }),
  );

  hosts.push(host);
  plugin(host.api);

  const canvas = projectCanvasSchema.parse(
    await host.harness.callRpc(
      "project.section.create",
      { projectId, title: "Private board title" },
      asOwner,
    ),
  );

  const board = canvas.sections[0]?.id;

  if (!board) throw new Error("Missing board");
  await host.harness.callRpc(
    "node.add",
    {
      threadId: board,
      nodes: [
        { id: "shared", kind: "note", title: "Shared title", body: "Shared text" },
        {
          id: "secret-sibling",
          kind: "note",
          title: "Private sibling title",
          body: "Private sibling text",
        },
      ],
    },
    asOwner,
  );
  const db = host.api.storage.database();
  db.prepare(
    "UPDATE nodes SET extras_json=?,href=?,html='<script>private-source-config</script>' WHERE thread_id=? AND id='shared'",
  ).run(
    JSON.stringify({
      conversation: { id: "secret-chat" },
      binding: { sourceId: "secret-source", view: "table" },
      evidence: { sourceIds: ["secret-source"], revisions: { "secret-source": 99 } },
    }),
    "/private/path",
    board,
  );

  const share = itemAccessSchema.parse(
    await host.harness.callRpc("item.access.get", { threadId: board, nodeId: "shared" }, asOwner),
  );

  async function grant(level: "view" | "comment" | "edit") {
    return host.harness.callRpc(
      "item.access.set",
      { itemId: share.itemId, members: [{ userId: "u_priya", level }] },
      asOwner,
    );
  }

  return {
    host,
    db,
    board,
    itemId: share.itemId,
    grant,
    hideProjectMetadata: () => {
      privateMetadata = true;
    },
  };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

describe("standalone Canvas items", () => {
  it("opens shared boards without disclosing private core project metadata", async () => {
    const { host, hideProjectMetadata } = await setup();
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "team", teamLevel: "view" },
      asOwner,
    );
    hideProjectMetadata();
    await expect(host.harness.callRpc("project.info", { projectId }, member)).rejects.toThrow(
      "Project not found",
    );
    expect(await host.harness.callRpc("project.get", { projectId }, member)).toBeDefined();
  });

  it("projects only item content and denies every board, source and sharing escape", async () => {
    const { host, board, itemId, grant } = await setup();
    await grant("view");
    const item = itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member));
    expect(Object.keys(item).sort()).toEqual(["comments", "itemId", "level", "node", "version"]);
    expect(item.node.href).toBeNull();
    const serialized = JSON.stringify(item);

    for (const secret of [
      board,
      projectId,
      "Private board title",
      "secret-sibling",
      "Private sibling",
      "secret-chat",
      "secret-source",
      "/private/path",
      "private-source-config",
      "createdRevision",
      "position",
      "section",
    ])
      expect(serialized).not.toContain(secret);
    expect(await host.harness.callRpc("item.list", {}, member)).toEqual([item]);

    for (const method of ["board.get", "board.history", "node.inspect", "source.list"])
      await expect(
        host.harness.callRpc(method, { threadId: board, id: "shared" }, member),
      ).rejects.toThrow();
    await expect(
      host.harness.callRpc("item.access.get", { threadId: board, nodeId: "shared" }, member),
    ).rejects.toThrow();
    await expect(
      host.harness.callRpc("item.access.set", { itemId, members: [] }, member),
    ).rejects.toThrow();
  });

  it("omits local, private and Omnyo deep links from item-only views", async () => {
    const { host, db, board, itemId, grant } = await setup();
    await grant("view");

    for (const href of [
      "/secret",
      "https://127.0.0.1/",
      "https://10.0.0.1/private",
      "https://app.omnyo.link/",
      "https://custom-host.example/threads/private",
      "https://user:password@example.com/",
    ]) {
      db.prepare("UPDATE nodes SET href=? WHERE thread_id=? AND id='shared'").run(href, board);
      const item = itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member));
      expect(item.node.href).toBeNull();
    }

    db.prepare("UPDATE nodes SET href=? WHERE thread_id=? AND id='shared'").run(
      "https://example.com/public-article",
      board,
    );
    expect(
      itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member)).node.href,
    ).toBe("https://example.com/public-article");
  });

  it("enforces comment and edit permissions with content-only conflicts", async () => {
    const { host, db, board, itemId, grant } = await setup();
    await grant("view");
    const read = itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member));
    await expect(
      host.harness.callRpc("item.comment", { itemId, body: "A comment" }, member),
    ).rejects.toThrow("not comment");
    await expect(
      host.harness.callRpc(
        "item.edit",
        { itemId, expectedVersion: read.version, fields: { body: "Changed" } },
        member,
      ),
    ).rejects.toThrow("not edit");
    await grant("comment");

    const commented = itemSchema.parse(
      await host.harness.callRpc("item.comment", { itemId, body: "A comment" }, member),
    );

    expect(commented.comments[0]).toMatchObject({ userId: "u_priya", body: "A comment" });
    await expect(
      host.harness.callRpc(
        "item.edit",
        { itemId, expectedVersion: read.version, fields: { body: "Changed" } },
        member,
      ),
    ).rejects.toThrow("not edit");
    await grant("edit");

    const changed = itemSchema.parse(
      await host.harness.callRpc(
        "item.edit",
        { itemId, expectedVersion: read.version, fields: { body: "Changed" } },
        member,
      ),
    );

    expect(changed.node.body).toBe("Changed");
    await expect(
      host.harness.callRpc(
        "item.edit",
        { itemId, expectedVersion: read.version, fields: { body: "Stale" } },
        member,
      ),
    ).rejects.toThrow("changed");
    await expect(
      host.harness.callRpc(
        "item.edit",
        { itemId, expectedVersion: changed.version, fields: { section: "Leak" } },
        member,
      ),
    ).rejects.toThrow();
    await expect(
      host.harness.callRpc("node.archive", { threadId: board, id: "secret-sibling" }, member),
    ).rejects.toThrow();
    expect(
      db.prepare("SELECT body FROM nodes WHERE thread_id=? AND id='secret-sibling'").get(board),
    ).toEqual({ body: "Private sibling text" });
    expect(
      db.prepare("SELECT extras_json FROM nodes WHERE thread_id=? AND id='shared'").get(board),
    ).toEqual(expect.objectContaining({ extras_json: expect.stringContaining("secret-source") }));
  });

  it("does not restore board or item grants after membership generation changes", async () => {
    const { host, itemId, grant } = await setup();
    await grant("edit");
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "people", members: [{ userId: "u_priya", level: "edit" }] },
      asOwner,
    );
    expect(await host.harness.callRpc("item.get", { itemId }, member)).toBeDefined();
    host.harness.experimental_setTeamMembers(
      team.map((person) => ({
        ...person,
        membershipGeneration: person.userId === "u_priya" ? 1 : 0,
      })),
    );
    await expect(host.harness.callRpc("item.get", { itemId }, member)).rejects.toThrow("not found");
    await expect(host.harness.callRpc("access.get", { projectId }, member)).rejects.toThrow(
      "not found",
    );
    expect(await host.harness.callRpc("item.list", {}, member)).toEqual([]);
    await grant("view");
    expect(itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member)).level).toBe(
      "view",
    );
  });

  it("allows caller-bound plugin reads but refuses unbound reads and plugin mutations", async () => {
    const { host, itemId, grant } = await setup();
    await grant("edit");

    const pluginCaller = {
      ...member,
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "team-chat" },
    };

    expect(
      itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, pluginCaller)).node.title,
    ).toBe("Shared title");
    await expect(
      host.harness.callRpc(
        "item.get",
        { itemId },
        { ...pluginCaller, experimental_callerUser: null },
      ),
    ).rejects.toThrow("Authentication required");
    await expect(host.harness.callRpc("item.list", {}, pluginCaller)).rejects.toThrow(
      "not available to other plugins",
    );
    await expect(
      host.harness.callRpc("item.comment", { itemId, body: "Plugin comment" }, pluginCaller),
    ).rejects.toThrow("not available to other plugins");
  });

  it("preserves new grants when delayed removal cleanup arrives after rejoining", async () => {
    const { host, itemId, grant } = await setup();
    await grant("view");
    host.harness.experimental_setTeamMembers(
      team.map((person) => ({
        ...person,
        membershipGeneration: person.userId === "u_priya" ? 1 : 0,
      })),
    );
    await grant("edit");
    await host.harness.callRpc(
      "access.set",
      { projectId, visibility: "people", members: [{ userId: "u_priya", level: "edit" }] },
      asOwner,
    );
    await host.harness.callRpc(
      "members.prune",
      { userId: "u_priya" },
      { experimental_caller: { kind: "plugin", pluginId: "__omnyo_core_team__" } },
    );
    expect(itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member)).level).toBe(
      "edit",
    );
    expect(await host.harness.callRpc("access.get", { projectId }, member)).toBeDefined();
  });

  it("limits sharing to app callers before creating or mutating grants", async () => {
    const { host, board, itemId, db } = await setup();

    for (const callerSurface of ["cli", "agent", "plugin"] as const) {
      const caller = { ...asOwner, callerSurface };
      await expect(
        host.harness.callRpc(
          "item.access.get",
          { threadId: board, nodeId: "secret-sibling" },
          caller,
        ),
      ).rejects.toThrow();
      await expect(
        host.harness.callRpc(
          "item.access.set",
          { itemId, members: [{ userId: "u_priya", level: "edit" }] },
          caller,
        ),
      ).rejects.toThrow();
    }

    expect(db.prepare("SELECT COUNT(*) AS count FROM canvas_items").get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT * FROM canvas_item_grants").all()).toEqual([]);
  });

  it("retires grants on archive even if undo restores the same node ID", async () => {
    const { host, board, itemId, grant } = await setup();
    await grant("edit");
    await host.harness.callRpc("node.archive", { threadId: board, id: "shared" }, asOwner);
    await expect(host.harness.callRpc("item.get", { itemId }, member)).rejects.toThrow("not found");
    await host.harness.callRpc("board.undo", { threadId: board }, asOwner);
    await expect(host.harness.callRpc("item.get", { itemId }, member)).rejects.toThrow("not found");

    const replacement = itemAccessSchema.parse(
      await host.harness.callRpc("item.access.get", { threadId: board, nodeId: "shared" }, asOwner),
    );

    expect(replacement.itemId).not.toBe(itemId);
    expect(replacement.members).toEqual([]);
  });

  it("keeps an opaque item address stable when its board moves", async () => {
    const { host } = await setup();
    const service = new CanvasService(host.api, ownerAudience);
    service.enable("moving-from", "user");
    service.add(
      "moving-from",
      [{ id: "moving-node", kind: "note", title: "Moving item" }],
      "human",
    );

    const shared = itemAccessSchema.parse(
      await host.harness.callRpc(
        "item.access.get",
        { threadId: "moving-from", nodeId: "moving-node" },
        asOwner,
      ),
    );

    await host.harness.callRpc(
      "item.access.set",
      { itemId: shared.itemId, members: [{ userId: "u_priya", level: "view" }] },
      asOwner,
    );
    service.moveBoard("moving-from", "moving-to", () => 0);
    expect(
      itemSchema.parse(await host.harness.callRpc("item.get", { itemId: shared.itemId }, member))
        .node.title,
    ).toBe("Moving item");
    expect(
      JSON.stringify(await host.harness.callRpc("item.get", { itemId: shared.itemId }, member)),
    ).not.toContain("moving-to");
  });

  it("sends only an item tombstone when a private parent section is archived", async () => {
    const { host, board, itemId, grant } = await setup();
    await grant("view");
    await new Promise((resolve) => setTimeout(resolve, 80));
    host.harness.realtimeSignals.length = 0;
    await host.harness.callRpc("project.section.archive", { projectId, sectionId: board }, asOwner);

    const signals = host.harness.realtimeSignals.filter((signal) =>
      signal.userIds?.includes("u_priya"),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      channel: itemRealtimeChannel,
      payload: { itemId, item: null },
    });
    expect(JSON.stringify(signals)).not.toContain(board);
    await expect(host.harness.callRpc("item.get", { itemId }, member)).rejects.toThrow("not found");
  });

  it("checks current item access for original assets, variants and metadata on every request", async () => {
    const { host, db, board, itemId, grant } = await setup();
    const bytes = Buffer.from("private image fixture");
    const assetId = createHash("sha256").update(bytes).digest("hex");
    db.prepare("INSERT INTO assets(id,mime,content) VALUES(?,?,?)").run(
      assetId,
      "image/png",
      bytes,
    );
    db.prepare("UPDATE nodes SET asset_id=?,kind='image' WHERE thread_id=? AND id='shared'").run(
      assetId,
      board,
    );
    db.prepare("INSERT INTO canvas_media_variants(asset_id,width,content) VALUES(?,?,?)").run(
      assetId,
      2,
      bytes,
    );

    const manifest = {
      width: 2,
      height: 2,
      animated: false,
      originalUrl: `/asset?id=${assetId}`,
      variants: [
        {
          width: 2,
          height: 2,
          url: `/asset?id=${assetId}&width=2`,
          mime: "image/png",
          lossless: true,
        },
      ],
    };

    db.prepare("INSERT INTO canvas_media(asset_id,manifest_json) VALUES(?,?)").run(
      assetId,
      JSON.stringify(manifest),
    );
    await grant("view");

    for (const url of [
      `/asset?id=${assetId}`,
      `/asset?id=${assetId}&width=2`,
      `/asset-info?id=${assetId}`,
    ]) {
      const allowed = await host.harness.fetchHttp("GET", url, undefined, member);
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("cache-control")).toBe("private, no-store");
    }

    await host.harness.callRpc("item.access.set", { itemId, members: [] }, asOwner);

    for (const url of [
      `/asset?id=${assetId}`,
      `/asset?id=${assetId}&width=2`,
      `/asset-info?id=${assetId}`,
      "/asset?id=invalid",
      "/asset-info?id=invalid",
    ]) {
      const denied = await host.harness.fetchHttp("GET", url, undefined, member);
      expect(denied.status).toBe(url.endsWith("invalid") ? 400 : 404);
      expect(denied.headers.get("cache-control")).toBe("private, no-store");
    }

    const anonymous = await host.harness.fetchHttp("GET", `/asset?id=${assetId}`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("cache-control")).toBe("private, no-store");
  });

  it("checks the current generation before sending queued board and item updates", async () => {
    const { host, board, grant } = await setup();
    await grant("view");
    await host.harness.callRpc(
      "access.set",
      {
        projectId,
        visibility: "people",
        members: [{ userId: "u_priya", level: "view" }],
      },
      asOwner,
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    host.harness.realtimeSignals.length = 0;

    const node = nodeInspectionSchema.parse(
      await host.harness.callRpc("node.inspect", { threadId: board, id: "shared" }, asOwner),
    );

    await host.harness.callRpc(
      "node.edit",
      {
        threadId: board,
        id: "shared",
        fields: { body: "New owner content" },
        expectedVersions: node.fieldVersions,
      },
      asOwner,
    );
    host.harness.experimental_setTeamMembers(
      team.map((person) => ({
        ...person,
        membershipGeneration: person.userId === "u_priya" ? 1 : 0,
      })),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(host.harness.realtimeSignals.map((signal) => signal.channel)).toContain(
      itemRealtimeChannel,
    );
    expect(
      host.harness.realtimeSignals.filter((signal) => signal.userIds?.includes("u_priya")),
    ).toEqual([]);
  });

  it("publishes isolated item content only to authorized current recipients", async () => {
    const { host, board, itemId, grant } = await setup();
    await grant("edit");
    await new Promise((resolve) => setTimeout(resolve, 80));
    host.harness.realtimeSignals.length = 0;
    const item = itemSchema.parse(await host.harness.callRpc("item.get", { itemId }, member));
    await host.harness.callRpc(
      "item.edit",
      { itemId, expectedVersion: item.version, fields: { body: "Public change" } },
      member,
    );
    await new Promise((resolve) => setTimeout(resolve, 80));

    const signals = host.harness.realtimeSignals.filter((signal) =>
      signal.userIds?.includes("u_priya"),
    );

    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal.channel === itemRealtimeChannel)).toBe(true);
    const serialized = JSON.stringify(signals);

    for (const secret of [board, projectId, "secret-sibling", "Private sibling", "secret-source"])
      expect(serialized).not.toContain(secret);
    host.harness.realtimeSignals.length = 0;

    const sibling = await host.harness.callRpc(
      "node.inspect",
      { threadId: board, id: "secret-sibling" },
      asOwner,
    );

    expect(sibling).toBeDefined();
    await host.harness.callRpc("node.archive", { threadId: board, id: "secret-sibling" }, asOwner);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(
      host.harness.realtimeSignals.filter((signal) => signal.userIds?.includes("u_priya")),
    ).toEqual([]);
  });
});
