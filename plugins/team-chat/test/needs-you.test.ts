import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import registerTeamChatPlugin from "../server";
import {
  bootstrapOutputSchema,
  channelSummarySchema,
  messageSummarySchema,
  teamAttentionItemSchema,
} from "../contract";

const owner = { userId: "local-owner", role: "owner" as const };

const alice = { userId: "user-alice", role: "member" as const };

const bob = { userId: "user-bob", role: "member" as const };

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

async function setup() {
  const host = createFakePluginHost({ pluginId: "team-chat" });
  hosts.push(host);
  registerTeamChatPlugin(host.api);

  const call = (
    method: string,
    input: unknown,
    caller: { userId: string; role: "owner" | "member" } = owner,
  ) =>
    host.harness.behavior.callRpc(method, input, {
      experimental_callerUser: caller,
    });

  await call("bootstrap", {
    profiles: [
      {
        userId: owner.userId,
        handle: "alex",
        displayName: "Alex",
        role: "owner",
      },
      {
        userId: alice.userId,
        handle: "alice",
        displayName: "Alice",
        role: "member",
      },
      { userId: bob.userId, handle: "bob", displayName: "Bob", role: "member" },
    ],
  });

  const channel = z.object({ channel: channelSummarySchema }).parse(
    await call("channels.create", {
      kind: "public",
      name: "Scope",
      projectId: "project-one",
      memberUserIds: [alice.userId, bob.userId],
    }),
  ).channel;

  const dm = z
    .object({ channel: channelSummarySchema })
    .parse(await call("channels.openDm", { peerUserId: alice.userId })).channel;

  const send = async (
    channelId: string,
    body: string,
    caller: { userId: string; role: "owner" | "member" } = alice,
    parentMessageId?: string,
  ) =>
    z
      .object({ message: messageSummarySchema })
      .parse(
        await call(
          "messages.send",
          { channelId, body, ...(parentMessageId ? { parentMessageId } : {}) },
          caller,
        ),
      ).message;

  const list = async (
    caller: { userId: string; role: "owner" | "member" } = owner,
  ) =>
    z
      .object({ items: z.array(teamAttentionItemSchema) })
      .parse(await call("attention.list", {}, caller)).items;

  const bootstrap = async () =>
    bootstrapOutputSchema.parse(await call("bootstrap", {}));

  return { host, call, channel, dm, send, list, bootstrap };
}

describe("Team Needs-you reads", () => {
  it("lists only true mentions and DMs and archives exactly one message with Undo", async () => {
    const { host, call, channel, dm, send, list, bootstrap } = await setup();
    const mention = await send(channel.id, "@alex Pick the release scope");
    const ordinary = await send(channel.id, "A separate ordinary message");
    const direct = await send(dm.id, "Review this direct message");
    expect((await list()).map((item) => item.messageId).sort()).toEqual(
      [mention.id, direct.id].sort(),
    );
    const before = await bootstrap();
    expect(before.mentionOrDmUnreadCount).toBe(2);
    expect(before.totalUnreadCount).toBe(3);

    const dismissed = z
      .object({ token: z.string() })
      .parse(await call("attention.dismiss", { messageId: mention.id }));

    expect((await list()).map((item) => item.messageId)).toEqual([direct.id]);
    const after = await bootstrap();
    expect(after.mentionOrDmUnreadCount).toBe(1);
    expect(after.totalUnreadCount).toBe(2);
    expect(after.individuallyReadMessageIds).toEqual([mention.id]);
    expect(
      host.api.storage
        .database()
        .prepare(
          "SELECT last_read_seq FROM channel_members WHERE channel_id = ? AND user_id = ?",
        )
        .get(channel.id, owner.userId),
    ).toEqual({ last_read_seq: 0 });
    expect(
      host.api.storage
        .database()
        .prepare("SELECT body FROM messages WHERE id = ?")
        .get(ordinary.id),
    ).toEqual({ body: ordinary.body });
    await call("attention.restore", {
      messageId: mention.id,
      token: dismissed.token,
    });
    expect((await list()).map((item) => item.messageId).sort()).toEqual(
      [mention.id, direct.id].sort(),
    );
    expect((await bootstrap()).mentionOrDmUnreadCount).toBe(2);
    expect((await bootstrap()).individuallyReadMessageIds).toEqual([]);
  });

  it("preserves membership, mute and recipient permissions", async () => {
    const { call, channel, dm, send, list } = await setup();
    const mention = await send(channel.id, "@alex A private choice");
    const ordinary = await send(channel.id, "Not an ask");
    const direct = await send(dm.id, "A direct message");
    expect(await list(bob)).toEqual([]);
    await expect(
      call("attention.dismiss", { messageId: direct.id }, bob),
    ).rejects.toThrow("not available");
    await expect(
      call("attention.dismiss", { messageId: mention.id }, bob),
    ).rejects.toThrow("not available");
    await expect(
      call("attention.dismiss", { messageId: ordinary.id }),
    ).rejects.toThrow("not available");
    await call("channels.update", { channelId: channel.id, muted: true });
    expect((await list()).map((item) => item.messageId)).toEqual([direct.id]);
  });

  it("does not let an old Undo clear a newer per-message read", async () => {
    const { call, channel, send, list } = await setup();
    const message = await send(channel.id, "@alex Review this");

    const first = z
      .object({ token: z.string() })
      .parse(await call("attention.dismiss", { messageId: message.id }));

    expect(await call("attention.dismiss", { messageId: message.id })).toEqual({
      token: null,
    });
    await call("attention.restore", {
      messageId: message.id,
      token: first.token,
    });

    const next = z
      .object({ token: z.string() })
      .parse(await call("attention.dismiss", { messageId: message.id }));

    await call("attention.restore", {
      messageId: message.id,
      token: first.token,
    });
    expect(await list()).toEqual([]);
    await call("attention.restore", {
      messageId: message.id,
      token: next.token,
    });
    expect((await list()).map((item) => item.messageId)).toEqual([message.id]);
  });

  it("never rewinds a channel read performed after the Archive", async () => {
    const { host, call, channel, send, list } = await setup();
    const message = await send(channel.id, "@alex Review this");

    const dismissed = z
      .object({ token: z.string() })
      .parse(await call("attention.dismiss", { messageId: message.id }));

    await call("reads.mark", { channelId: channel.id, seq: message.seq });
    await call("attention.restore", {
      messageId: message.id,
      token: dismissed.token,
    });
    expect(await list()).toEqual([]);
    expect(
      host.api.storage
        .database()
        .prepare(
          "SELECT last_read_seq FROM channel_members WHERE channel_id = ? AND user_id = ?",
        )
        .get(channel.id, owner.userId),
    ).toEqual({ last_read_seq: message.seq });
  });

  it("counts a true thread mention even when the channel has no unread main messages", async () => {
    const { call, channel, send, list, bootstrap } = await setup();
    const root = await send(channel.id, "Discussion", owner);

    const mention = await send(
      channel.id,
      "@alex Check this reply",
      alice,
      root.id,
    );

    expect((await list()).map((item) => item.messageId)).toEqual([mention.id]);
    expect((await bootstrap()).mentionOrDmUnreadCount).toBe(1);
    expect((await bootstrap()).totalThreadUnreadCount).toBe(1);

    const read = z
      .object({ token: z.string() })
      .parse(await call("attention.dismiss", { messageId: mention.id }));

    expect((await bootstrap()).mentionOrDmUnreadCount).toBe(0);
    expect((await bootstrap()).totalThreadUnreadCount).toBe(0);
    await call("attention.restore", {
      messageId: mention.id,
      token: read.token,
    });
    expect((await bootstrap()).mentionOrDmUnreadCount).toBe(1);
    expect((await bootstrap()).totalThreadUnreadCount).toBe(1);
  });
});
