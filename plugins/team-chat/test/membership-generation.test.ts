import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ExperimentalPluginRpcCallerUser } from "@omnyo/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import registerTeamChatPlugin from "../server";
import { GENERAL_CHANNEL_ID } from "../contract";
import {
  sweepExpiredUploads,
  teamChatDataDirectory,
} from "../server/attachments";

const OWNER = { userId: "local-owner", role: "owner" as const };

const MEMBER = { userId: "user-member", role: "member" as const };

const OTHER = { userId: "user-other", role: "member" as const };

const CORE = { kind: "plugin" as const, pluginId: "__omnyo_core_team__" };

const channelSchema = z.object({ channel: z.object({ id: z.string() }) });

const messagesSchema = z.object({ messages: z.array(z.unknown()) });

const bootstrapSchema = z.object({
  channels: z.array(z.object({ id: z.string() })),
});

describe("Team Chat membership generations", () => {
  const disposers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
  });

  async function setup() {
    const host = createFakePluginHost({ pluginId: "team-chat" });
    disposers.push(() => host.harness.dispose());
    registerTeamChatPlugin(host.api);

    const setRoster = (generation: number, includeMember = true) => {
      host.harness.experimental_setTeamMembers(
        [OWNER, ...(includeMember ? [MEMBER] : []), OTHER].map((principal) => ({
          ...principal,
          githubLogin: null,
          handle: principal.userId,
          displayName: principal.userId,
          avatarUrl: null,
          membershipGeneration:
            principal.userId === MEMBER.userId ? generation : 0,
        })),
      );
    };

    const call = (
      method: string,
      input: unknown,
      principal: ExperimentalPluginRpcCallerUser = OWNER,
    ) =>
      host.harness.callRpc(method, input, {
        experimental_callerUser: principal,
      });

    setRoster(1);
    await call("bootstrap", {});

    const dm = channelSchema.parse(
      await call("channels.openDm", { peerUserId: MEMBER.userId }),
    );

    const group = channelSchema.parse(
      await call("channels.openGroupDm", {
        memberUserIds: [MEMBER.userId, OTHER.userId],
      }),
    );

    const privateChannel = channelSchema.parse(
      await call("channels.create", {
        kind: "private",
        name: "private",
        memberUserIds: [MEMBER.userId],
      }),
    );

    for (const channel of [dm.channel, group.channel, privateChannel.channel]) {
      await call("messages.send", {
        channelId: channel.id,
        body: "Earlier membership",
      });
    }

    return {
      host,
      call,
      setRoster,
      dm: dm.channel,
      group: group.channel,
      privateChannel: privateChannel.channel,
    };
  }

  it("denies old private and direct-message history after a missed removal checkpoint", async () => {
    const { host, call, setRoster, dm, group, privateChannel } = await setup();
    setRoster(2);
    const boot = bootstrapSchema.parse(await call("bootstrap", {}, MEMBER));
    expect(boot.channels.map((channel: { id: string }) => channel.id)).toEqual([
      GENERAL_CHANNEL_ID,
    ]);

    for (const channel of [dm, group, privateChannel]) {
      await expect(
        call("messages.list", { channelId: channel.id }, MEMBER),
      ).rejects.toThrow("access");
      expect(
        messagesSchema.parse(
          await call("messages.list", { channelId: channel.id }),
        ).messages,
      ).toHaveLength(1);
    }

    const freshDm = channelSchema.parse(
      await call("channels.openDm", { peerUserId: OWNER.userId }, MEMBER),
    );

    const freshGroup = channelSchema.parse(
      await call(
        "channels.openGroupDm",
        { memberUserIds: [OWNER.userId, OTHER.userId] },
        MEMBER,
      ),
    );

    expect(freshDm.channel.id).not.toBe(dm.id);
    expect(freshGroup.channel.id).not.toBe(group.id);
    expect(
      messagesSchema.parse(
        await call("messages.list", { channelId: freshDm.channel.id }, MEMBER),
      ).messages,
    ).toEqual([]);
    expect(
      host.api.storage
        .database()
        .prepare("SELECT COUNT(*) AS count FROM messages")
        .get(),
    ).toEqual({ count: 3 });
  });

  it("checks the generation before attachment access, even before a new bootstrap", async () => {
    const { host, setRoster, dm } = await setup();
    host.api.storage
      .database()
      .prepare(`INSERT INTO attachments
      (id, channel_id, uploader_user_id, status, file_name, mime, size_bytes, blob_path, created_at)
      VALUES ('old-file', ?, ?, 'attached', 'private.txt', 'text/plain', 1, 'missing', 1)`)
      .run(dm.id, OWNER.userId);
    setRoster(2);

    const response = await host.harness.fetchHttp(
      "GET",
      "/attachments/download?id=old-file",
      undefined,
      { experimental_callerUser: MEMBER },
    );

    expect(response.status).toBe(403);
  });

  it("does not rebind legacy private grants from before the current membership", async () => {
    const { host, call, setRoster, dm, group, privateChannel } = await setup();

    const fresh = channelSchema.parse(
      await call("channels.create", {
        kind: "private",
        name: "new-grant",
        memberUserIds: [MEMBER.userId],
      }),
    );

    const db = host.api.storage.database();
    db.prepare(
      "UPDATE team_profiles SET membership_generation = NULL WHERE user_id = ?",
    ).run(MEMBER.userId);

    for (const channel of [dm, group, privateChannel]) {
      db.prepare(
        "UPDATE channel_members SET joined_at = 10 WHERE channel_id = ? AND user_id = ?",
      ).run(channel.id, MEMBER.userId);
    }

    db.prepare(
      "UPDATE channel_members SET joined_at = 21 WHERE channel_id = ? AND user_id = ?",
    ).run(fresh.channel.id, MEMBER.userId);
    setRoster(20);

    const boot = bootstrapSchema.parse(await call("bootstrap", {}, MEMBER));
    expect(boot.channels.map((channel) => channel.id).sort()).toEqual(
      [GENERAL_CHANNEL_ID, fresh.channel.id].sort(),
    );

    for (const channel of [dm, group, privateChannel]) {
      await expect(
        call("messages.list", { channelId: channel.id }, MEMBER),
      ).rejects.toThrow("access");
    }

    await expect(
      call("messages.list", { channelId: fresh.channel.id }, MEMBER),
    ).resolves.toBeDefined();
  });

  it("rejects invalid roster generations before modifying stored access", async () => {
    const { host, call, setRoster, dm } = await setup();
    setRoster(Number.NaN);
    await expect(call("bootstrap", {}, MEMBER)).rejects.toThrow(
      "Team Chat needs current team membership information",
    );
    expect(
      host.api.storage
        .database()
        .prepare(
          "SELECT 1 AS present FROM channel_members WHERE channel_id = ? AND user_id = ?",
        )
        .get(dm.id, MEMBER.userId),
    ).toEqual({ present: 1 });
  });

  it("does not let a delayed removal prune a rejoined member's fresh access", async () => {
    const { host, call, setRoster } = await setup();
    setRoster(2);
    await call("bootstrap", {}, MEMBER);

    const fresh = channelSchema.parse(
      await call("channels.create", {
        kind: "private",
        name: "fresh",
        memberUserIds: [MEMBER.userId],
      }),
    );

    await host.harness.callRpc(
      "members.prune",
      { userId: MEMBER.userId, membershipGeneration: 1 },
      { experimental_caller: CORE },
    );
    await expect(
      call("messages.list", { channelId: fresh.channel.id }, MEMBER),
    ).resolves.toBeDefined();
  });

  it("prunes direct messages and private read state while retaining historical authors", async () => {
    const { host, call, setRoster, dm } = await setup();
    const db = host.api.storage.database();

    const message = z
      .object({ id: z.string() })
      .parse(
        db.prepare("SELECT id FROM messages WHERE channel_id = ?").get(dm.id),
      );

    db.prepare("INSERT INTO thread_reads VALUES (?, ?, 1, 1)").run(
      MEMBER.userId,
      message.id,
    );
    db.prepare("INSERT INTO message_read_marks VALUES (?, ?, 'old')").run(
      message.id,
      MEMBER.userId,
    );
    setRoster(1, false);
    await host.harness.callRpc(
      "members.prune",
      { userId: MEMBER.userId },
      { experimental_caller: CORE },
    );
    expect(
      db
        .prepare("SELECT 1 FROM channel_members WHERE user_id = ?")
        .get(MEMBER.userId),
    ).toBeUndefined();
    expect(
      db
        .prepare("SELECT 1 FROM thread_reads WHERE user_id = ?")
        .get(MEMBER.userId),
    ).toBeUndefined();
    expect(
      db
        .prepare("SELECT 1 FROM message_read_marks WHERE user_id = ?")
        .get(MEMBER.userId),
    ).toBeUndefined();
    setRoster(2);
    await expect(
      call("messages.list", { channelId: dm.id }, MEMBER),
    ).rejects.toThrow("access");
    expect(
      db
        .prepare("SELECT author_user_id FROM messages WHERE id = ?")
        .get(message.id),
    ).toEqual({ author_user_id: OWNER.userId });
  });

  it("does not restore old creator-only private actions on rejoin", async () => {
    const { host, call, setRoster } = await setup();

    const owned = channelSchema.parse(
      await call(
        "channels.create",
        {
          kind: "private",
          name: "member-owned",
          memberUserIds: [OWNER.userId],
        },
        MEMBER,
      ),
    );

    await call("channels.archive", { channelId: owned.channel.id }, MEMBER);
    host.api.storage
      .database()
      .prepare(`INSERT INTO attachments
      (id, channel_id, uploader_user_id, status, file_name, mime, size_bytes, blob_path, created_at)
      VALUES ('member-file', ?, ?, 'attached', 'private.txt', 'text/plain', 1, 'missing', 1)`)
      .run(owned.channel.id, MEMBER.userId);
    setRoster(2);
    await expect(
      call("channels.unarchive", { channelId: owned.channel.id }, MEMBER),
    ).rejects.toThrow("access");
    await expect(
      call("attachments.delete", { attachmentId: "member-file" }, MEMBER),
    ).rejects.toThrow("access");
    expect(
      host.api.storage
        .database()
        .prepare("SELECT status FROM attachments WHERE id = 'member-file'")
        .get(),
    ).toEqual({ status: "attached" });
  });

  it("revokes pending uploads and lets the existing sweeper reclaim their bytes once", async () => {
    const { host, call, setRoster, dm } = await setup();

    const response = await host.harness.fetchHttp(
      "POST",
      "/attachments/upload",
      {
        headers: {
          "x-channel-id": dm.id,
          "x-file-name": "pending.txt",
          "x-file-mime": "text/plain",
        },
        body: "pending upload",
      },
      { experimental_callerUser: MEMBER },
    );

    expect(response.status).toBe(201);

    const upload = z
      .object({ attachment: z.object({ id: z.string() }) })
      .parse(await response.json());

    const db = host.api.storage.database();

    const row = z
      .object({ blob_path: z.string() })
      .parse(
        db
          .prepare("SELECT blob_path FROM attachments WHERE id = ?")
          .get(upload.attachment.id),
      );

    const dataDir = teamChatDataDirectory(host.api, db);
    const path = join(dataDir, row.blob_path);
    expect((await stat(path)).size).toBeGreaterThan(0);

    setRoster(2);
    await call("bootstrap", {}, MEMBER);

    const denied = await host.harness.fetchHttp(
      "GET",
      `/attachments/download?id=${upload.attachment.id}`,
      undefined,
      { experimental_callerUser: MEMBER },
    );

    expect(denied.status).toBe(404);
    const now = Date.now() + 2 * 24 * 60 * 60 * 1000;
    expect(await sweepExpiredUploads({ db, dataDir, now })).toBe(1);
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await sweepExpiredUploads({ db, dataDir, now })).toBe(0);
  });
});
