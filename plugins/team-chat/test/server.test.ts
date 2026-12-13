import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerTeamChatPlugin from "../server.js";
import { GENERAL_CHANNEL_ID } from "../contract.js";
import { readLunaRoom, lunaRoomIdentity } from "../server/membership.js";
import { sweepExpiredUploads } from "../server/attachments.js";

const VALID_1X1_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const OWNER = { userId: "local-owner", role: "owner" as const };

const ALICE = { userId: "user-alice", role: "member" as const };

const BOB = { userId: "user-bob", role: "member" as const };

const CHARLIE = { userId: "user-charlie", role: "member" as const };

describe("plugins/team-chat server", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()!();
    }
  });

  function setupHost() {
    const pushNotifications: Array<{
      id: string;
      title: string;
      body: string;
      recipientUserIds?: string[];
      routePath?: string;
    }> = [];

    const host = createFakePluginHost({
      pluginId: "team-chat",
      sdk: {
        plugins: {
          callRpc: vi.fn(async (args) => {
            if (
              args.pluginId === "push-notifications" &&
              args.method === "notifications.send"
            ) {
              pushNotifications.push(
                args.input as (typeof pushNotifications)[number],
              );

              return { ok: true, id: (args.input as { id: string }).id };
            }

            return null;
          }),
        },
      },
    });

    registerTeamChatPlugin(host.api);
    disposers.push(() => host.harness.lifecycle.dispose());

    return { host, pushNotifications };
  }

  it("checks current owner, project and channel membership on each read and never returns DMs or body text", async () => {
    const { host, pushNotifications } = setupHost();
    const db = host.api.storage.database();

    const member = {
      ...OWNER,
      displayName: "Sam",
      handle: "sam",
      membershipGeneration: 4,
      avatarUrl: null,
      githubLogin: null,
    };

    const api = {
      ...host.api,
      experimental_team: {
        listMembers: () => [member],
        getThreadOwnerUserId: () => null,
      },
    };

    const context = {
      experimental_caller: { kind: "client" },
      callerSurface: "app",
      experimental_callerUser: OWNER,
      experimental_signal: new AbortController().signal,
      experimental_humanActionContext: {
        ownerKey: "workspace",
        sessionId: "session",
        expiresAt: Date.now() + 10000,
        ownerInteractive: true,
        ownerAdminInteractive: false,
      },
    } as const;

    const input = { projectId: "one", channelId: GENERAL_CHANNEL_ID };
    const read = () => readLunaRoom(api, db, input, context);
    db.prepare(
      "UPDATE team_profiles SET membership_generation=4 WHERE user_id=?",
    ).run(OWNER.userId);
    db.prepare("UPDATE channels SET project_id='one' WHERE id=?").run(
      input.channelId,
    );
    db.prepare(
      "INSERT INTO messages(id,channel_id,seq,author_user_id,body,created_at) VALUES('msg',?,1,?,'Sensitive discussion @thread:thr_target',120)",
    ).run(input.channelId, OWNER.userId);
    const before = db.serialize();
    expect(read().references).toEqual([
      { messageId: "msg", threadId: "thr_target", observedAt: 120 },
    ]);
    expect(JSON.stringify(read())).not.toContain("Sensitive discussion");
    expect(() =>
      readLunaRoom(api, db, { ...input, projectId: "two" }, context),
    ).toThrow();
    expect(() =>
      readLunaRoom(api, db, input, {
        ...context,
        experimental_humanActionContext: null,
      }),
    ).toThrow();
    expect(db.serialize()).toEqual(before);
    const { identity } = lunaRoomIdentity(api, db, input, context);
    db.prepare(
      "UPDATE channel_members SET bot_epoch=lower(hex(randomblob(16))) WHERE channel_id=?",
    ).run(input.channelId);
    expect(() => readLunaRoom(api, db, input, context, identity)).toThrow(
      "Room membership changed.",
    );
    expect(lunaRoomIdentity(api, db, input, context).identity).not.toBe(
      identity,
    );
    member.membershipGeneration++;
    expect(read).toThrow();
    member.membershipGeneration--;
    db.prepare("UPDATE channels SET kind='dm' WHERE id=?").run(input.channelId);
    expect(read).toThrow();
    db.prepare("UPDATE channels SET kind='private' WHERE id=?").run(
      input.channelId,
    );
    db.prepare("UPDATE team_profiles SET revoked_at=150 WHERE user_id=?").run(
      OWNER.userId,
    );
    expect(read).toThrow();
    expect(pushNotifications).toHaveLength(0);
  });

  it("enforces PRAGMA foreign_keys = ON, seeds #general, and auto-joins team profiles", async () => {
    const { host } = setupHost();

    const db = host.api.storage.database();
    const fk = db.pragma("foreign_keys", { simple: true });
    expect(fk).toBe(1);

    const bootstrap = (await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "alex",
            displayName: "Alex",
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
    )) as {
      currentUserId: string;
      channels: Array<{ id: string; name: string | null; isMember: boolean }>;
      profiles: Array<{ userId: string; handle: string }>;
    };

    expect(bootstrap.currentUserId).toBe(OWNER.userId);
    expect(
      bootstrap.channels.some((c) => c.id === GENERAL_CHANNEL_ID && c.isMember),
    ).toBe(true);
    expect(bootstrap.profiles.map((p) => p.handle)).toContain("alice");
  });

  it("allocates contiguous seq across concurrent sends and tracks independent thread_reads", async () => {
    const { host } = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "alex",
            displayName: "Alex",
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

    const sent = await Promise.all([
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: GENERAL_CHANNEL_ID, body: "msg 1" },
        { experimental_callerUser: OWNER },
      ),
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: GENERAL_CHANNEL_ID, body: "msg 2" },
        { experimental_callerUser: ALICE },
      ),
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: GENERAL_CHANNEL_ID, body: "msg 3" },
        { experimental_callerUser: OWNER },
      ),
    ]);

    const seqs = sent
      .map((r) => (r as { message: { seq: number } }).message.seq)
      .sort((a, b) => a - b);

    expect(seqs).toEqual([1, 2, 3]);

    const rootId = (sent[0] as { message: { id: string } }).message.id;

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        parentMessageId: rootId,
        body: "reply 1 from alice",
      },
      { experimental_callerUser: ALICE },
    );

    await host.harness.behavior.callRpc(
      "reads.mark",
      { channelId: GENERAL_CHANNEL_ID, seq: 99 },
      { experimental_callerUser: OWNER },
    );

    const threadsBefore = (await host.harness.behavior.callRpc(
      "threads.listMine",
      {},
      { experimental_callerUser: OWNER },
    )) as {
      threads: Array<{
        rootMessage: { id: string };
        unreadCount: number;
        latestReplySeq: number;
      }>;
      totalThreadUnreadCount: number;
    };

    expect(threadsBefore.threads).toHaveLength(1);
    expect(threadsBefore.threads[0]?.unreadCount).toBe(1);
    expect(threadsBefore.totalThreadUnreadCount).toBe(1);

    await host.harness.behavior.callRpc(
      "threads.markRead",
      {
        rootMessageId: rootId,
        lastReadSeq: threadsBefore.threads[0]!.latestReplySeq,
      },
      { experimental_callerUser: OWNER },
    );

    const threadsAfter = (await host.harness.behavior.callRpc(
      "threads.listMine",
      {},
      { experimental_callerUser: OWNER },
    )) as { totalThreadUnreadCount: number };

    expect(threadsAfter.totalThreadUnreadCount).toBe(0);
  });

  it("keeps edit separate from tombstone delete, updates FTS5/mentions, and preserves live replies", async () => {
    const { host } = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "alex",
            displayName: "Alex",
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

    const initRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: GENERAL_CHANNEL_ID,
          fileName: "pixel.png",
          mime: "image/png",
          sizeBytes: VALID_1X1_PNG.byteLength,
        }),
      },
      { experimental_callerUser: ALICE },
    );

    expect(initRes.status).toBe(201);

    const { attachmentId } = (await initRes.json()) as { attachmentId: string };

    await host.harness.behavior.fetchHttp(
      "POST",
      `/attachments/upload-chunk?attachmentId=${encodeURIComponent(attachmentId)}`,
      { body: VALID_1X1_PNG },
      { experimental_callerUser: ALICE },
    );

    await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId }),
      },
      { experimental_callerUser: ALICE },
    );

    const rootSent = (await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "alphaword @alex",
        attachmentIds: [attachmentId],
      },
      { experimental_callerUser: ALICE },
    )) as { message: { id: string } };

    await expect(
      host.harness.behavior.callRpc(
        "messages.edit",
        { messageId: rootSent.message.id, body: "hijack" },
        { experimental_callerUser: OWNER },
      ),
    ).rejects.toThrow("Only the author can edit a message");

    const edited = (await host.harness.behavior.callRpc(
      "messages.edit",
      { messageId: rootSent.message.id, body: "betaword updated" },
      { experimental_callerUser: ALICE },
    )) as {
      message: {
        body: string;
        editedAt: number | null;
        mentionUserIds: string[];
      };
    };

    expect(edited.message.body).toBe("betaword updated");
    expect(edited.message.editedAt).not.toBeNull();
    expect(edited.message.mentionUserIds).toEqual([]);

    const searchOld = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "alphaword" },
      { experimental_callerUser: OWNER },
    )) as { results: unknown[] };

    expect(searchOld.results).toHaveLength(0);

    const searchNew = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "betaword" },
      { experimental_callerUser: OWNER },
    )) as { results: unknown[] };

    expect(searchNew.results).toHaveLength(1);

    const replySent = (await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        parentMessageId: rootSent.message.id,
        body: "live child reply",
      },
      { experimental_callerUser: OWNER },
    )) as { message: { id: string } };

    const tombstoned = (await host.harness.behavior.callRpc(
      "messages.delete",
      { messageId: rootSent.message.id },
      { experimental_callerUser: ALICE },
    )) as { message: { deletedAt: number | null; body: string } };

    expect(tombstoned.message.deletedAt).not.toBeNull();
    expect(tombstoned.message.body).toBe("");

    const searchAfterDelete = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "betaword" },
      { experimental_callerUser: OWNER },
    )) as { results: unknown[] };

    expect(searchAfterDelete.results).toHaveLength(0);

    const downloadDeleted = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(attachmentId)}`,
      undefined,
      { experimental_callerUser: OWNER },
    );

    expect(downloadDeleted.status).toBe(404);

    const thread = (await host.harness.behavior.callRpc(
      "messages.getThread",
      { rootMessageId: rootSent.message.id },
      { experimental_callerUser: OWNER },
    )) as {
      rootMessage: {
        deletedAt: number | null;
        replyCount: number;
        replyParticipantUserIds: string[];
      };
      replies: Array<{ id: string; body: string }>;
    };

    expect(thread.rootMessage.deletedAt).not.toBeNull();
    expect(thread.rootMessage.replyCount).toBe(1);
    expect(thread.rootMessage.replyParticipantUserIds).toEqual([OWNER.userId]);
    expect(thread.replies.map((r) => r.id)).toEqual([replySent.message.id]);

    await expect(
      host.harness.behavior.callRpc(
        "messages.send",
        {
          channelId: GENERAL_CHANNEL_ID,
          parentMessageId: rootSent.message.id,
          body: "reply to dead root",
        },
        { experimental_callerUser: OWNER },
      ),
    ).rejects.toThrow("live root message");
  });

  it("enforces strict private channel and DM membership across read, write, search, and downloads", async () => {
    const { host } = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "alex",
            displayName: "Alex",
            role: "owner",
          },
          {
            userId: ALICE.userId,
            handle: "alice",
            displayName: "Alice",
            role: "member",
          },
          {
            userId: BOB.userId,
            handle: "bob",
            displayName: "Bob",
            role: "member",
          },
          {
            userId: CHARLIE.userId,
            handle: "charlie",
            displayName: "Charlie",
            role: "member",
          },
        ],
      },
      { experimental_callerUser: OWNER },
    );

    const priv = (await host.harness.behavior.callRpc(
      "channels.create",
      {
        kind: "private",
        name: "secret-ops",
        memberUserIds: [ALICE.userId],
      },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    const initPriv = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: priv.channel.id,
          fileName: "secret.txt",
          mime: "text/plain",
          sizeBytes: 12,
        }),
      },
      { experimental_callerUser: ALICE },
    );

    const { attachmentId: privAttId } = (await initPriv.json()) as {
      attachmentId: string;
    };

    await host.harness.behavior.fetchHttp(
      "POST",
      `/attachments/upload-chunk?attachmentId=${encodeURIComponent(privAttId)}`,
      { body: Buffer.from("topsecret123") },
      { experimental_callerUser: ALICE },
    );

    await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: privAttId }),
      },
      { experimental_callerUser: ALICE },
    );

    const stagedByOther = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(privAttId)}`,
      undefined,
      { experimental_callerUser: OWNER },
    );

    expect(stagedByOther.status).toBe(403);

    const privMsg = (await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: priv.channel.id,
        body: "classifiedlaunchcode",
        attachmentIds: [privAttId],
      },
      { experimental_callerUser: ALICE },
    )) as { message: { id: string } };

    await expect(
      host.harness.behavior.callRpc(
        "messages.list",
        { channelId: priv.channel.id },
        { experimental_callerUser: CHARLIE },
      ),
    ).rejects.toThrow("do not have access");

    await expect(
      host.harness.behavior.callRpc(
        "messages.getThread",
        { rootMessageId: privMsg.message.id },
        { experimental_callerUser: CHARLIE },
      ),
    ).rejects.toThrow("do not have access");

    await expect(
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: priv.channel.id, body: "intrude" },
        { experimental_callerUser: CHARLIE },
      ),
    ).rejects.toThrow("do not have access");

    await expect(
      host.harness.behavior.callRpc(
        "reactions.toggle",
        { messageId: privMsg.message.id, emoji: "👍" },
        { experimental_callerUser: CHARLIE },
      ),
    ).rejects.toThrow("do not have access");

    const searchOutside = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "classifiedlaunchcode" },
      { experimental_callerUser: CHARLIE },
    )) as { results: unknown[] };

    expect(searchOutside.results).toHaveLength(0);

    const downloadOutside = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(privAttId)}`,
      undefined,
      { experimental_callerUser: CHARLIE },
    );

    expect(downloadOutside.status).toBe(403);

    await host.harness.behavior.callRpc(
      "channels.inviteMember",
      { channelId: priv.channel.id, userId: CHARLIE.userId },
      { experimental_callerUser: OWNER },
    );

    const afterInvite = (await host.harness.behavior.callRpc(
      "messages.list",
      { channelId: priv.channel.id },
      { experimental_callerUser: CHARLIE },
    )) as { messages: Array<{ id: string }> };

    expect(afterInvite.messages.map((m) => m.id)).toContain(privMsg.message.id);

    const dm = (await host.harness.behavior.callRpc(
      "channels.openDm",
      { peerUserId: ALICE.userId },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: dm.channel.id, body: "private1on1secret" },
      { experimental_callerUser: OWNER },
    );

    await expect(
      host.harness.behavior.callRpc(
        "messages.list",
        { channelId: dm.channel.id },
        { experimental_callerUser: BOB },
      ),
    ).rejects.toThrow("do not have access");

    await expect(
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: dm.channel.id, body: "intrude dm" },
        { experimental_callerUser: BOB },
      ),
    ).rejects.toThrow("do not have access");

    const dmSearchOutside = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "private1on1secret" },
      { experimental_callerUser: BOB },
    )) as { results: unknown[] };

    expect(dmSearchOutside.results).toHaveLength(0);
  });

  it("supports >16 MiB chunked uploads, inline PNG vs sandboxed SVG downloads, and 24h expired upload sweep", async () => {
    const { host } = setupHost();

    const totalBytes = 17 * 1024 * 1024;
    const chunkSize = 4 * 1024 * 1024;

    const initRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: GENERAL_CHANNEL_ID,
          fileName: "large.bin",
          mime: "application/octet-stream",
          sizeBytes: totalBytes,
        }),
      },
      { experimental_callerUser: OWNER },
    );

    expect(initRes.status).toBe(201);

    const { attachmentId: bigId } = (await initRes.json()) as {
      attachmentId: string;
    };

    let sentBytes = 0;

    while (sentBytes < totalBytes) {
      const len = Math.min(chunkSize, totalBytes - sentBytes);

      const chunkRes = await host.harness.behavior.fetchHttp(
        "POST",
        `/attachments/upload-chunk?attachmentId=${encodeURIComponent(bigId)}`,
        { body: Buffer.alloc(len, 0x41) },
        { experimental_callerUser: OWNER },
      );

      expect(chunkRes.status).toBe(200);
      sentBytes += len;
    }

    const completeRes = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: bigId }),
      },
      { experimental_callerUser: OWNER },
    );

    expect(completeRes.status).toBe(200);

    const completed = (await completeRes.json()) as {
      attachment: { sizeBytes: number; status: string };
    };

    expect(completed.attachment.sizeBytes).toBe(totalBytes);
    expect(completed.attachment.status).toBe("staged");

    const svgInit = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: GENERAL_CHANNEL_ID,
          fileName: "xss.svg",
          mime: "image/svg+xml",
          sizeBytes: 32,
        }),
      },
      { experimental_callerUser: OWNER },
    );

    const { attachmentId: svgId } = (await svgInit.json()) as {
      attachmentId: string;
    };

    await host.harness.behavior.fetchHttp(
      "POST",
      `/attachments/upload-chunk?attachmentId=${encodeURIComponent(svgId)}`,
      { body: Buffer.from("<svg onload=alert(1)></svg>") },
      { experimental_callerUser: OWNER },
    );

    const svgComplete = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: svgId }),
      },
      { experimental_callerUser: OWNER },
    );

    const svgMeta = (await svgComplete.json()) as {
      attachment: { mime: string; isImage: boolean };
    };

    expect(svgMeta.attachment.mime).toBe("application/octet-stream");
    expect(svgMeta.attachment.isImage).toBe(false);

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "svg test",
        attachmentIds: [svgId],
      },
      { experimental_callerUser: OWNER },
    );

    const svgDownload = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(svgId)}`,
      undefined,
      { experimental_callerUser: OWNER },
    );

    expect(svgDownload.status).toBe(200);
    expect(svgDownload.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(svgDownload.headers.get("content-disposition")).toContain(
      "attachment",
    );
    expect(svgDownload.headers.get("x-content-type-options")).toBe("nosniff");
    expect(svgDownload.headers.get("content-security-policy")).toBe("sandbox");

    const pngInit = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: GENERAL_CHANNEL_ID,
          fileName: "shot.png",
          mime: "application/octet-stream",
          sizeBytes: VALID_1X1_PNG.byteLength,
        }),
      },
      { experimental_callerUser: OWNER },
    );

    const { attachmentId: pngId } = (await pngInit.json()) as {
      attachmentId: string;
    };

    await host.harness.behavior.fetchHttp(
      "POST",
      `/attachments/upload-chunk?attachmentId=${encodeURIComponent(pngId)}`,
      { body: VALID_1X1_PNG },
      { experimental_callerUser: OWNER },
    );

    const pngComplete = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId: pngId }),
      },
      { experimental_callerUser: OWNER },
    );

    const pngMeta = (await pngComplete.json()) as {
      attachment: {
        mime: string;
        isImage: boolean;
        width: number;
        height: number;
      };
    };

    expect(pngMeta.attachment.mime).toBe("image/png");
    expect(pngMeta.attachment.isImage).toBe(true);
    expect(pngMeta.attachment.width).toBe(1);
    expect(pngMeta.attachment.height).toBe(1);

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "png test",
        attachmentIds: [pngId],
      },
      { experimental_callerUser: OWNER },
    );

    const pngDownload = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(pngId)}`,
      undefined,
      { experimental_callerUser: OWNER },
    );

    expect(pngDownload.headers.get("content-type")).toBe("image/png");
    expect(pngDownload.headers.get("content-disposition")).toContain("inline");
    expect(pngDownload.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    const origEtag = pngDownload.headers.get("etag");
    expect(origEtag).toBeTruthy();

    const cachedOrig = await host.harness.behavior.fetchHttp(
      "GET",
      `/attachments/download?id=${encodeURIComponent(pngId)}`,
      { headers: { "if-none-match": origEtag! } },
      { experimental_callerUser: OWNER },
    );

    expect(cachedOrig.status).toBe(304);

    const sharpSpec = "sharp";

    const sharpMod = await import(sharpSpec)
      .then(
        (m: {
          default?: (input: unknown) => {
            png(): { toBuffer(): Promise<Buffer> };
          };
        }) => m.default ?? null,
      )
      .catch(() => null);

    if (sharpMod !== null) {
      const largePng = await sharpMod({
        create: {
          width: 1200,
          height: 600,
          channels: 4,
          background: { r: 40, g: 120, b: 220, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

      const largeInit = await host.harness.behavior.fetchHttp(
        "POST",
        "/attachments/upload-init",
        {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channelId: GENERAL_CHANNEL_ID,
            fileName: "banner.png",
            mime: "image/png",
            sizeBytes: largePng.byteLength,
          }),
        },
        { experimental_callerUser: OWNER },
      );

      const { attachmentId: largeId } = (await largeInit.json()) as {
        attachmentId: string;
      };

      await host.harness.behavior.fetchHttp(
        "POST",
        `/attachments/upload-chunk?attachmentId=${encodeURIComponent(largeId)}`,
        { body: new Uint8Array(largePng) },
        { experimental_callerUser: OWNER },
      );

      await host.harness.behavior.fetchHttp(
        "POST",
        "/attachments/upload-complete",
        {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attachmentId: largeId }),
        },
        { experimental_callerUser: OWNER },
      );

      await host.harness.behavior.callRpc(
        "messages.send",
        {
          channelId: GENERAL_CHANNEL_ID,
          body: "large banner",
          attachmentIds: [largeId],
        },
        { experimental_callerUser: OWNER },
      );

      const thumbRes = await host.harness.behavior.fetchHttp(
        "GET",
        `/attachments/download?id=${encodeURIComponent(largeId)}&w=640`,
        undefined,
        { experimental_callerUser: OWNER },
      );

      expect(thumbRes.status).toBe(200);
      expect(thumbRes.headers.get("content-type")).toBe("image/webp");
      expect(thumbRes.headers.get("cache-control")).toBe(
        "private, max-age=31536000, immutable",
      );
      const thumbEtag = thumbRes.headers.get("etag");
      expect(thumbEtag).toBeTruthy();

      const thumbRevalidated = await host.harness.behavior.fetchHttp(
        "GET",
        `/attachments/download?id=${encodeURIComponent(largeId)}&w=640`,
        { headers: { "if-none-match": thumbEtag! } },
        { experimental_callerUser: OWNER },
      );

      expect(thumbRevalidated.status).toBe(304);
    }

    const db = host.api.storage.database();

    const listRow = db
      .prepare<[], { name: string; file: string }>("PRAGMA database_list")
      .all()[0]!;

    const dataDir = listRow.file.slice(0, listRow.file.lastIndexOf("/"));
    const expiredAt = Date.now() - 25 * 60 * 60 * 1000;
    db.prepare(`UPDATE attachments SET created_at = ? WHERE id = ?`).run(
      expiredAt,
      bigId,
    );

    const expiredBlobPath = db
      .prepare<[string], { blob_path: string }>(
        "SELECT blob_path FROM attachments WHERE id = ?",
      )
      .get(bigId)!.blob_path;

    const swept = await sweepExpiredUploads({ db, dataDir });
    expect(swept).toBe(1);

    const rowAfterSweep = db
      .prepare<[string], { status: string; blob_path: string }>(
        `SELECT status, blob_path FROM attachments WHERE id = ?`,
      )
      .get(bigId);

    expect(rowAfterSweep?.status).toBe("deleted");
    expect(rowAfterSweep?.blob_path).toBe("");
    await expect(stat(join(dataDir, expiredBlobPath))).rejects.toThrow();
  });

  it("tracks WS /presence and delivers push-notifications respecting muted members and relative routePath", async () => {
    const { host, pushNotifications } = setupHost();

    await host.harness.behavior.callRpc(
      "bootstrap",
      {
        profiles: [
          {
            userId: OWNER.userId,
            handle: "alex",
            displayName: "Alex",
            role: "owner",
          },
          {
            userId: ALICE.userId,
            handle: "alice",
            displayName: "Alice",
            role: "member",
          },
          {
            userId: BOB.userId,
            handle: "bob",
            displayName: "Bob",
            role: "member",
          },
        ],
      },
      { experimental_callerUser: OWNER },
    );

    const wsAlice = await host.harness.behavior.experimental_openWebSocket(
      "/presence",
      {
        headers: {
          "x-omnyo-gate-user-role": "member",
          "x-omnyo-gate-user-id": BOB.userId,
        },
      },
      { experimental_callerUser: ALICE, callerSurface: "app" },
    );

    const bootOnline = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { onlineUserIds: string[] };

    expect(bootOnline.onlineUserIds).toEqual([ALICE.userId]);

    await wsAlice.close();

    const bootOffline = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { onlineUserIds: string[] };

    expect(bootOffline.onlineUserIds).toEqual([]);

    await host.harness.behavior.callRpc(
      "channels.update",
      { channelId: GENERAL_CHANNEL_ID, muted: true },
      { experimental_callerUser: BOB },
    );

    const msg = (await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: GENERAL_CHANNEL_ID, body: "hello @channel and @bob" },
      { experimental_callerUser: OWNER },
    )) as { message: { id: string } };

    await vi.waitFor(() => {
      expect(pushNotifications.length).toBeGreaterThanOrEqual(1);
    });

    const lastPush = pushNotifications[pushNotifications.length - 1]!;
    expect(lastPush.recipientUserIds).toEqual([ALICE.userId]);
    expect(lastPush.recipientUserIds).not.toContain(OWNER.userId);
    expect(lastPush.recipientUserIds).not.toContain(BOB.userId);
    expect(lastPush.routePath).toBe(
      `/plugins/team-chat/chat/c/${GENERAL_CHANNEL_ID}?msg=${encodeURIComponent(msg.message.id)}`,
    );

    const tempScratch = await mkdtemp(join(tmpdir(), "team-chat-dummy-"));
    await writeFile(join(tempScratch, "ok.txt"), "ok");
    await rm(tempScratch, { recursive: true, force: true });
  });

  it("syncs authoritative profiles, prunes revoked members, counts @mention thread unreads, and emits read events", async () => {
    const { host } = setupHost();

    host.harness.behavior.experimental_setTeamMembers([
      {
        userId: OWNER.userId,
        githubLogin: "owner",
        handle: "alex",
        displayName: "Alex",
        avatarUrl: null,
        role: "owner",
      },
      {
        userId: ALICE.userId,
        githubLogin: "alice",
        handle: "alice",
        displayName: "Alice",
        avatarUrl: null,
        role: "member",
      },
    ]);

    const boot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {
        displayName: "SpoofedName",
        handle: "spoofed",
      },
      { experimental_callerUser: OWNER },
    )) as {
      profiles: Array<{ userId: string; displayName: string; handle: string }>;
    };

    expect(boot.profiles.find((p) => p.userId === OWNER.userId)).toMatchObject({
      displayName: "Alex",
      handle: "alex",
    });

    const priv = (await host.harness.behavior.callRpc(
      "channels.create",
      { kind: "private", name: "secret-team", memberUserIds: [ALICE.userId] },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string } };

    const root = (await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: GENERAL_CHANNEL_ID, body: "Thread starter" },
      { experimental_callerUser: OWNER },
    )) as { message: { id: string } };

    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        parentMessageId: root.message.id,
        body: "Hey @alice look here",
      },
      { experimental_callerUser: OWNER },
    );

    const aliceBoot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    )) as { totalThreadUnreadCount: number };

    expect(aliceBoot.totalThreadUnreadCount).toBe(1);

    await host.harness.behavior.callRpc(
      "messages.getThread",
      { rootMessageId: root.message.id },
      { experimental_callerUser: ALICE },
    );

    const signals = host.harness.realtimeSignals;
    expect(
      signals.some(
        (signal) =>
          signal.channel === "chat" &&
          typeof signal.payload === "object" &&
          signal.payload !== null &&
          "type" in signal.payload &&
          signal.payload.type === "read.updated",
      ),
    ).toBe(true);

    host.harness.behavior.experimental_setTeamMembers([
      {
        userId: OWNER.userId,
        githubLogin: "owner",
        handle: "alex",
        displayName: "Alex",
        avatarUrl: null,
        role: "owner",
      },
    ]);

    await host.harness.behavior.callRpc(
      "members.prune",
      { userId: ALICE.userId },
      {
        experimental_caller: {
          kind: "plugin",
          pluginId: "__omnyo_core_team__",
        },
      },
    );

    const afterPruneBoot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as {
      profiles: Array<{ userId: string; revokedAt?: number | null }>;
      channels: Array<{ id: string; memberUserIds: string[] }>;
    };

    expect(
      afterPruneBoot.profiles.find((p) => p.userId === ALICE.userId)?.revokedAt,
    ).toEqual(expect.any(Number));
    expect(
      afterPruneBoot.channels.find((c) => c.id === priv.channel.id)
        ?.memberUserIds,
    ).toEqual([OWNER.userId]);

    host.harness.behavior.experimental_setTeamMembers([
      {
        userId: OWNER.userId,
        githubLogin: "owner",
        handle: "alex_renamed",
        displayName: "Alex Renamed",
        avatarUrl: null,
        role: "owner",
      },
    ]);

    const afterEditBoot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as {
      profiles: Array<{ userId: string; handle: string; displayName: string }>;
    };

    expect(
      afterEditBoot.profiles.find((p) => p.userId === OWNER.userId),
    ).toMatchObject({
      handle: "alex_renamed",
      displayName: "Alex Renamed",
    });
  });
});
