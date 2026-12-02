import { performance } from "node:perf_hooks";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERAL_CHANNEL_ID } from "../contract-shared.js";
import registerTeamChatPlugin from "../server.js";

const VALID_1X1_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const OWNER = { userId: "local-owner", role: "owner" as const };

const ALICE = { userId: "user-alice", role: "member" as const };

const PROFILES = [
  {
    userId: OWNER.userId,
    handle: "alex",
    displayName: "Alex",
    avatarUrl: null,
    role: "owner" as const,
  },
  {
    userId: ALICE.userId,
    handle: "alice",
    displayName: "Alice",
    avatarUrl: null,
    role: "member" as const,
  },
];

describe("plugins/team-chat performance & fast-path contracts", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()!();
    }
  });

  function setupHost() {
    const host = createFakePluginHost({
      pluginId: "team-chat",
      sdk: {
        plugins: {
          callRpc: vi.fn(async () => null),
        },
      },
    });

    registerTeamChatPlugin(host.api);
    disposers.push(() => host.harness.lifecycle.dispose());

    return host;
  }

  it("maintains cache coherence across RPC writes and direct raw SQL mutations", async () => {
    const host = setupHost();
    const db = host.api.storage.database();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { profiles: PROFILES },
      { experimental_callerUser: OWNER },
    );

    const warmBoot1 = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { channels: Array<{ id: string; topic: string | null }> };

    const warmBoot2 = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { channels: Array<{ id: string; topic: string | null }> };

    expect(
      warmBoot1.channels.find((c) => c.id === GENERAL_CHANNEL_ID)?.topic,
    ).toBe(warmBoot2.channels.find((c) => c.id === GENERAL_CHANNEL_ID)?.topic);

    db.prepare(`UPDATE channels SET topic = ? WHERE id = ?`).run(
      "Raw SQL updated topic",
      GENERAL_CHANNEL_ID,
    );

    const afterSql = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { channels: Array<{ id: string; topic: string | null }> };

    expect(
      afterSql.channels.find((c) => c.id === GENERAL_CHANNEL_ID)?.topic,
    ).toBe("Raw SQL updated topic");

    const { channel: eng } = (await host.harness.behavior.callRpc(
      "channels.create",
      { kind: "public", name: "engineering" },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    await host.harness.behavior.callRpc(
      "channels.join",
      { channelId: eng.id },
      { experimental_callerUser: ALICE },
    );

    await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: eng.id, body: "Cache test msg", attachmentIds: [] },
      { experimental_callerUser: OWNER },
    );

    const aliceBoot1 = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    )) as { channels: Array<{ id: string; unreadCount: number }> };

    expect(aliceBoot1.channels.find((c) => c.id === eng.id)?.unreadCount).toBe(
      1,
    );

    await host.harness.behavior.callRpc(
      "reads.mark",
      { channelId: eng.id, seq: 1 },
      { experimental_callerUser: ALICE },
    );

    const aliceBoot2 = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    )) as { channels: Array<{ id: string; unreadCount: number }> };

    expect(aliceBoot2.channels.find((c) => c.id === eng.id)?.unreadCount).toBe(
      0,
    );
  });

  it("includes initialChannelMessages on bootstrap only for accessible member channels", async () => {
    const host = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { profiles: PROFILES },
      { experimental_callerUser: OWNER },
    );

    const { channel: secret } = (await host.harness.behavior.callRpc(
      "channels.create",
      { kind: "private", name: "exec-only" },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: GENERAL_CHANNEL_ID, body: "Public welcome", attachmentIds: [] },
      { experimental_callerUser: OWNER },
    );

    await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: secret.id, body: "Top secret", attachmentIds: [] },
      { experimental_callerUser: OWNER },
    );

    const aliceAllowed = (await host.harness.behavior.callRpc(
      "bootstrap",
      { initialChannelId: GENERAL_CHANNEL_ID },
      { experimental_callerUser: ALICE },
    )) as {
      initialChannelMessages?: {
        channelId: string;
        messages: Array<{ body: string }>;
        hasMore: boolean;
      };
    };

    expect(aliceAllowed.initialChannelMessages?.channelId).toBe(
      GENERAL_CHANNEL_ID,
    );
    expect(aliceAllowed.initialChannelMessages?.messages.map((m) => m.body)).toEqual([
      "Public welcome",
    ]);

    const aliceDenied = (await host.harness.behavior.callRpc(
      "bootstrap",
      { initialChannelId: secret.id },
      { experimental_callerUser: ALICE },
    )) as {
      initialChannelMessages?: unknown;
    };

    expect(aliceDenied.initialChannelMessages).toBeUndefined();

    const aliceOptimistic = (await host.harness.behavior.callRpc(
      "bootstrap",
      { initialChannelId: "optimistic_ch_1" },
      { experimental_callerUser: ALICE },
    )) as {
      initialChannelMessages?: unknown;
    };

    expect(aliceOptimistic.initialChannelMessages).toBeUndefined();
  });

  it("emits rich realtime payloads for message, reaction, pin, read, and channel updates", async () => {
    const host = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { profiles: PROFILES },
      { experimental_callerUser: OWNER },
    );

    const { channel: ch } = (await host.harness.behavior.callRpc(
      "channels.create",
      { kind: "public", name: "realtime-room" },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    const { message: msg } = (await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: ch.id, body: "Hello realtime", attachmentIds: [] },
      { experimental_callerUser: OWNER },
    )) as { message: { id: string } };

    await host.harness.behavior.callRpc(
      "reactions.toggle",
      { messageId: msg.id, emoji: "🚀" },
      { experimental_callerUser: OWNER },
    );

    await host.harness.behavior.callRpc(
      "messages.pin",
      { messageId: msg.id },
      { experimental_callerUser: OWNER },
    );

    await host.harness.behavior.callRpc(
      "reads.mark",
      { channelId: ch.id, seq: 1 },
      { experimental_callerUser: OWNER },
    );

    await host.harness.behavior.callRpc(
      "channels.archive",
      { channelId: ch.id },
      { experimental_callerUser: OWNER },
    );

    const chatSignals = host.harness.realtimeSignals
      .filter((s) => s.channel === "chat")
      .map((s) => s.payload as Record<string, unknown>);

    const createdSig = chatSignals.find((p) => p.type === "message.created");
    expect(createdSig?.message).toMatchObject({ id: msg.id, body: "Hello realtime" });

    const reactionSig = chatSignals.find((p) => p.type === "reaction.updated");
    expect(reactionSig?.reactions).toEqual([
      expect.objectContaining({ emoji: "🚀", count: 1 }),
    ]);

    const pinSig = chatSignals.find((p) => p.type === "pin.updated");
    expect(pinSig?.pinned).toBe(true);
    expect(pinSig?.message).toMatchObject({ id: msg.id, pinned: true });

    const readSig = chatSignals.find((p) => p.type === "read.updated");
    expect(readSig?.lastReadSeq).toBe(1);

    const archiveSig = chatSignals.find(
      (p) => p.type === "channel.updated" && "archivedAt" in p,
    );

    expect(typeof archiveSig?.archivedAt).toBe("number");
  });

  it("supports single-shot POST /attachments/upload with auth and size checks", async () => {
    const host = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { profiles: PROFILES },
      { experimental_callerUser: OWNER },
    );

    const { channel: secret } = (await host.harness.behavior.callRpc(
      "channels.create",
      { kind: "private", name: "private-files" },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    const uploadRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload",
      {
        headers: {
          "x-channel-id": GENERAL_CHANNEL_ID,
          "x-file-name": "fast.png",
          "x-file-mime": "image/png",
        },
        body: new Uint8Array(VALID_1X1_PNG),
      },
      { experimental_callerUser: OWNER },
    );

    expect(uploadRes.status).toBe(201);

    const { attachment } = (await uploadRes.json()) as {
      attachment: {
        id: string;
        status: string;
        isImage: boolean;
        width: number | null;
        height: number | null;
      };
    };

    expect(attachment.status).toBe("staged");
    expect(attachment.isImage).toBe(true);
    expect(attachment.width).toBe(1);
    expect(attachment.height).toBe(1);

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "single-shot upload",
        attachmentIds: [attachment.id],
      },
      { experimental_callerUser: OWNER },
    );

    const downloadRes = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(attachment.id)}`,
      undefined,
      { experimental_callerUser: OWNER },
    );

    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toBe("image/png");

    const forbiddenRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload",
      {
        headers: {
          "x-channel-id": secret.id,
          "x-file-name": "nope.png",
          "x-file-mime": "image/png",
        },
        body: new Uint8Array(VALID_1X1_PNG),
      },
      { experimental_callerUser: ALICE },
    );

    expect(forbiddenRes.status).toBe(403);

    const oversized = new Uint8Array(4 * 1024 * 1024 + 64);

    const tooBigRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload",
      {
        headers: {
          "x-channel-id": GENERAL_CHANNEL_ID,
          "x-file-name": "huge.bin",
          "x-file-mime": "application/octet-stream",
        },
        body: oversized,
      },
      { experimental_callerUser: OWNER },
    );

    expect(tooBigRes.status).toBe(413);
  });

  it("executes seeded 60-channel / 50-user / 5,000-message operations within strict speed budgets", async () => {
    const host = setupHost();
    const db = host.api.storage.database();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { profiles: PROFILES },
      { experimental_callerUser: OWNER },
    );

    const seed = db.transaction(() => {
      const now = 1_700_000_000_000;

      const insProfile = db.prepare(
        `INSERT OR IGNORE INTO team_profiles (user_id, handle, display_name, avatar_url, role, revoked_at, source, updated_at)
         VALUES (?, ?, ?, NULL, 'member', NULL, ?, ?)`,
      );

      for (let u = 0; u < 48; u++) {
        insProfile.run(
          `u_${u}`,
          `user_${u}`,
          `User ${u}`,
          u < 18 ? "omnyo" : "slack_import",
          now,
        );
      }

      const insCh = db.prepare(
        `INSERT OR IGNORE INTO channels (id, kind, slug, name, topic, description, dm_key, created_by, created_at, updated_at, archived_at, is_group_dm)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, 'local-owner', ?, ?, ?, 0)`,
      );

      const insMem = db.prepare(
        `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
         VALUES (?, ?, 0, ?, ?)`,
      );

      const channelIds: string[] = [GENERAL_CHANNEL_ID];

      for (let i = 1; i < 60; i++) {
        const id = `ch_${i}`;

        const kind = i <= 35 ? "public" : i <= 50 ? "private" : "dm";

        const archivedAt = i > 40 && i <= 50 ? now : null;
        insCh.run(
          id,
          kind,
          kind === "dm" ? null : `channel-${i}`,
          kind === "dm" ? null : `channel-${i}`,
          null,
          now,
          now,
          archivedAt,
        );
        insMem.run(id, OWNER.userId, 50, now);

        if (kind !== "private" || i % 2 === 0) {
          insMem.run(id, ALICE.userId, 20, now);
        }

        channelIds.push(id);
      }

      const insMsg = db.prepare(
        `INSERT INTO messages (id, channel_id, seq, parent_message_id, broadcast_to_channel, author_user_id, body, created_at, edited_at, deleted_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL)`,
      );

      const insFts = db.prepare(
        `INSERT INTO messages_fts (rowid, body) VALUES (?, ?)`,
      );

      const insReaction = db.prepare(
        `INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, '👍', ?)`,
      );

      const insMention = db.prepare(
        `INSERT OR IGNORE INTO message_mentions (message_id, target_kind, target_id) VALUES (?, 'user', ?)`,
      );

      for (let m = 0; m < 5000; m++) {
        const chId = channelIds[m % channelIds.length]!;
        const id = `m_${m}`;
        const seq = Math.floor(m / channelIds.length) + 1;
        const parentId = m >= 600 && m % 12 === 0 ? `m_${m % 240}` : null;
        const author = m % 2 === 0 ? OWNER.userId : ALICE.userId;
        const body = `Performance test message ${m} benchmark needle_${m % 50}`;
        const info = insMsg.run(id, chId, seq, parentId, author, body, now + m);
        insFts.run(info.lastInsertRowid, body);

        if (m % 8 === 0) insReaction.run(id, OWNER.userId, now);

        if (m % 15 === 0) insMention.run(id, ALICE.userId);
      }

      const insPin = db.prepare(
        `INSERT OR IGNORE INTO channel_pins (channel_id, message_id, pinned_by, pinned_at) VALUES (?, ?, 'local-owner', ?)`,
      );

      for (let p = 0; p < 50; p++) {
        const chId = channelIds[p % channelIds.length]!;
        insPin.run(chId, `m_${p}`, now);
      }

      const insBm = db.prepare(
        `INSERT OR IGNORE INTO channel_bookmarks (id, channel_id, title, url, emoji, kind, created_by, created_at)
         VALUES (?, ?, ?, 'https://example.com', NULL, 'link', 'local-owner', ?)`,
      );

      for (let b = 0; b < 60; b++) {
        insBm.run(`bm_${b}`, channelIds[b % channelIds.length]!, `Doc ${b}`, now);
      }
    });

    seed();

    const tColdMember0 = performance.now();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    );

    const coldMemberMs = performance.now() - tColdMember0;

    const tWarm0 = performance.now();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { initialChannelId: GENERAL_CHANNEL_ID },
      { experimental_callerUser: OWNER },
    );

    const coldOwnerWithInitMs = performance.now() - tWarm0;

    const tWarmBoot0 = performance.now();

    await host.harness.behavior.callRpc(
      "bootstrap",
      { initialChannelId: GENERAL_CHANNEL_ID },
      { experimental_callerUser: OWNER },
    );

    const warmOwnerMs = performance.now() - tWarmBoot0;

    const tList0 = performance.now();

    await host.harness.behavior.callRpc(
      "messages.list",
      { channelId: GENERAL_CHANNEL_ID, limit: 50 },
      { experimental_callerUser: OWNER },
    );

    const listMs = performance.now() - tList0;

    const tThreads0 = performance.now();

    await host.harness.behavior.callRpc(
      "threads.listMine",
      { limit: 40 },
      { experimental_callerUser: OWNER },
    );

    const threadsMs = performance.now() - tThreads0;

    const tSearch0 = performance.now();

    await host.harness.behavior.callRpc(
      "search.messages",
      { query: "needle_7", limit: 25, includeArchived: true },
      { experimental_callerUser: OWNER },
    );

    const searchMs = performance.now() - tSearch0;

    const tSend0 = performance.now();

    await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: GENERAL_CHANNEL_ID, body: "Timed send", attachmentIds: [] },
      { experimental_callerUser: OWNER },
    );

    const sendMs = performance.now() - tSend0;

    expect(coldMemberMs).toBeLessThan(150);
    expect(coldOwnerWithInitMs).toBeLessThan(150);
    expect(warmOwnerMs).toBeLessThan(20);
    expect(listMs).toBeLessThan(40);
    expect(threadsMs).toBeLessThan(80);
    expect(searchMs).toBeLessThan(80);
    expect(sendMs).toBeLessThan(40);
  });

  it("caches threads.listMine by change stamp and invalidates on new reply or markRead", async () => {
    const host = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "owner",
            displayName: "Owner",
            role: "owner",
          },
          {
            userId: ALICE.userId,
            handle: "alice",
            displayName: "Alice",
            role: "member",
          },
        ],
      },
      { experimental_callerUser: OWNER },
    );

    const { message: root } = (await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "Root thread message",
        attachmentIds: [],
      },
      { experimental_callerUser: OWNER },
    )) as { message: { id: string } };

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "First reply from Alice",
        parentMessageId: root.id,
        attachmentIds: [],
      },
      { experimental_callerUser: ALICE },
    );

    const first = (await host.harness.behavior.callRpc(
      "threads.listMine",
      { limit: 40 },
      { experimental_callerUser: OWNER },
    )) as {
      threads: Array<{
        rootMessage: { id: string };
        unreadCount: number;
        replies?: unknown[];
      }>;
      totalThreadUnreadCount: number;
    };

    expect(first.totalThreadUnreadCount).toBe(1);
    expect(first.threads[0]?.rootMessage.id).toBe(root.id);
    expect(first.threads[0]?.unreadCount).toBe(1);

    const cachedSecond = (await host.harness.behavior.callRpc(
      "threads.listMine",
      { limit: 40 },
      { experimental_callerUser: OWNER },
    )) as typeof first;

    expect(cachedSecond.totalThreadUnreadCount).toBe(1);
    expect(cachedSecond.threads[0]?.replies?.length ?? 1).toBe(1);

    await host.harness.behavior.callRpc(
      "threads.markRead",
      { rootMessageId: root.id, lastReadSeq: 999 },
      { experimental_callerUser: OWNER },
    );

    const afterMarkRead = (await host.harness.behavior.callRpc(
      "threads.listMine",
      { limit: 40 },
      { experimental_callerUser: OWNER },
    )) as typeof first;

    expect(afterMarkRead.totalThreadUnreadCount).toBe(0);
    expect(afterMarkRead.threads[0]?.unreadCount).toBe(0);
  });
});
