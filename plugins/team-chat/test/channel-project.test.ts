import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import registerTeamChatPlugin from "../server";
import { TEAM_CHAT_MIGRATIONS } from "../server/db";
import { channelsForProject } from "../app/channel-project";
import type { ChannelSummary } from "../contract-shared";

const owner = { userId: "local-owner", role: "owner" as const };

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

function hostForTest() {
  const host = createFakePluginHost({ pluginId: "team-chat" });
  hosts.push(host);

  return host;
}

describe("channel project migration", () => {
  it("only appends a nullable column to populated channels and is safe to reapply", () => {
    const host = hostForTest();
    const db = host.api.storage.database();

    const projectMigrationIndex = TEAM_CHAT_MIGRATIONS.indexOf(
      "ALTER TABLE channels ADD COLUMN project_id TEXT",
    );

    const statement = TEAM_CHAT_MIGRATIONS[projectMigrationIndex];
    expect(statement).toBe("ALTER TABLE channels ADD COLUMN project_id TEXT");
    host.api.storage.migrate(
      db,
      TEAM_CHAT_MIGRATIONS.slice(0, projectMigrationIndex),
    );
    db.exec(`INSERT INTO team_profiles (user_id, handle, display_name, updated_at) VALUES ('owner', 'owner', 'Owner', 1);
      INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES ('channel', 'public', 'Existing channel', 'owner', 1, 2);
      INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES ('channel', 'owner', 1);
      INSERT INTO messages (id, channel_id, seq, author_user_id, body, created_at) VALUES ('message', 'channel', 1, 'owner', 'Keep this message', 3);`);

    const channels = db
      .prepare<[], Record<string, unknown>>("SELECT * FROM channels")
      .all();

    const members = db.prepare("SELECT * FROM channel_members").all();

    const messages = db
      .prepare<[], Record<string, unknown>>("SELECT * FROM messages")
      .all();

    host.api.storage.migrate(
      db,
      TEAM_CHAT_MIGRATIONS.slice(0, projectMigrationIndex + 1),
    );
    expect(db.prepare("SELECT project_id FROM channels").all()).toEqual([
      { project_id: null },
    ]);
    expect(db.prepare("SELECT * FROM channels").all()).toEqual(
      channels.map((row) => ({ ...row, project_id: null })),
    );
    expect(db.prepare("SELECT * FROM channel_members").all()).toEqual(members);
    expect(db.prepare("SELECT * FROM messages").all()).toEqual(messages);
    host.api.storage.migrate(db, TEAM_CHAT_MIGRATIONS);
    expect(() =>
      host.api.storage.migrate(db, TEAM_CHAT_MIGRATIONS),
    ).not.toThrow();
    expect(db.prepare("SELECT * FROM messages").all()).toEqual(
      messages.map((row) => ({ ...row, bot_handle: null })),
    );
    expect(db.prepare("SELECT project_id FROM channels").all()).toEqual([
      { project_id: null },
    ]);
  });

  it("creates, changes and clears a channel project without changing messages or membership", async () => {
    const host = hostForTest();
    registerTeamChatPlugin(host.api);

    const call = (method: string, input: unknown) =>
      host.harness.behavior.callRpc(method, input, {
        experimental_callerUser: owner,
      });

    await call("bootstrap", {});

    const created = (await call("channels.create", {
      kind: "public",
      name: "Project channel",
      projectId: "project-one",
    })) as { channel: ChannelSummary };

    expect(created.channel.projectId).toBe("project-one");
    await call("messages.send", {
      channelId: created.channel.id,
      body: "Preserved content",
    });
    const db = host.api.storage.database();

    const members = db
      .prepare("SELECT * FROM channel_members WHERE channel_id = ?")
      .all(created.channel.id);

    const messages = db
      .prepare("SELECT * FROM messages WHERE channel_id = ?")
      .all(created.channel.id);

    const changed = (await call("channels.update", {
      channelId: created.channel.id,
      projectId: "project-two",
    })) as { channel: ChannelSummary };

    expect(changed.channel.projectId).toBe("project-two");

    const cleared = (await call("channels.update", {
      channelId: created.channel.id,
      projectId: null,
    })) as { channel: ChannelSummary };

    expect(cleared.channel.projectId).toBeNull();
    expect(
      db
        .prepare("SELECT * FROM channel_members WHERE channel_id = ?")
        .all(created.channel.id),
    ).toEqual(members);
    expect(
      db
        .prepare("SELECT * FROM messages WHERE channel_id = ?")
        .all(created.channel.id),
    ).toEqual(messages);
  });

  it("keeps direct messages outside project assignment", async () => {
    const host = hostForTest();
    registerTeamChatPlugin(host.api);
    const context = { experimental_callerUser: owner };
    await host.harness.behavior.callRpc("bootstrap", {}, context);

    const dm = (await host.harness.behavior.callRpc(
      "channels.openDm",
      { peerUserId: owner.userId },
      context,
    )) as { channel: ChannelSummary };

    expect(dm.channel.projectId).toBeNull();
    await expect(
      host.harness.behavior.callRpc(
        "channels.update",
        { channelId: dm.channel.id, projectId: "project-one" },
        context,
      ),
    ).rejects.toThrow("Direct messages cannot be linked to a project");
  });
});

describe("project-scoped channel order", () => {
  const channels = [
    { id: "global", projectId: null },
    { id: "one", projectId: "project-one" },
    { id: "two", projectId: "project-two" },
    { id: "one-next", projectId: "project-one" },
  ];

  it("keeps the current channel order within the matching and Other groups", () => {
    expect(channelsForProject(channels, "project-one")).toEqual({
      matching: [channels[1], channels[3]],
      other: [channels[0], channels[2]],
    });
  });
  it("keeps every channel in one group under All projects", () => {
    expect(channelsForProject(channels, null)).toEqual({
      matching: channels,
      other: [],
    });
  });
});
