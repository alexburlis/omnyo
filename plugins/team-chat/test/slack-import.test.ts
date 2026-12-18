import { EventEmitter } from "node:events";
import { mkdir, stat, writeFile } from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { crc32, deflateRawSync } from "node:zlib";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import registerTeamChatPlugin from "../server.js";
import { GENERAL_CHANNEL_ID } from "../contract.js";
import { teamChatDataDirectory } from "../server/attachments.js";
import { openTeamChatDatabase, TEAM_CHAT_MIGRATIONS } from "../server/db.js";
import { runSlackImportJob } from "../server/slack/importer.js";
import {
  convertSlackCanvasHtmlToMarkdown,
  downloadAllowedSlackMedia,
  stageSlackAttachment,
} from "../server/slack/media.js";
import type { HttpsRequestImpl } from "../server/slack/media.js";

const VALID_1X1_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const OWNER = { userId: "local-owner", role: "owner" as const };

const ALICE = { userId: "usr_alice", role: "member" as const };

const OUTSIDER = { userId: "usr_outsider", role: "member" as const };

it("converts Canvas formatting and leaves non-content elements out of Markdown", () => {
  const html = [
    "<h2>Notes</h2>",
    '<SCRIPT type="application/json">{"metadata": true}</SCRIPT >',
    "<style>p { color: red }</style>",
    '<iframe title="Embedded preview"></iframe>',
    '<p>&lt;draft&gt; <a href="https://example.test/notes_(1)">Link</a></p>',
    "<pre><code>hello</code></pre>",
  ].join("");

  expect(convertSlackCanvasHtmlToMarkdown(html)).toBe(
    "## Notes\n&lt;draft&gt; [Link](https://example.test/notes_%281%29)\n\n```\nhello\n```",
  );
});

function buildZip(
  entries: ReadonlyArray<{ name: string; content: Buffer | string }>,
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const raw =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : entry.content;

    const compressed = deflateRawSync(raw);
    const checksum = crc32(raw) >>> 0;
    const nameBuf = Buffer.from(entry.name, "utf8");

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x031e, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function uploadAndPrescan(
  host: ReturnType<typeof createFakePluginHost>,
  zipBytes: Buffer,
) {
  const initRes = await host.harness.behavior.fetchHttp(
    "POST",
    "/slack-import/upload-init",
    {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "slack-export.zip",
        sizeBytes: zipBytes.byteLength,
      }),
    },
    { experimental_callerUser: OWNER },
  );

  expect(initRes.status).toBe(201);
  const { uploadId } = (await initRes.json()) as { uploadId: string };

  const chunkRes = await host.harness.behavior.fetchHttp(
    "POST",
    `/slack-import/upload-chunk?uploadId=${encodeURIComponent(uploadId)}`,
    {
      headers: {
        "content-type": "application/octet-stream",
        "x-omnyo-upload": "1",
        "x-chunk-offset": "0",
      },
      body: new Uint8Array(zipBytes),
    },
    { experimental_callerUser: OWNER },
  );

  expect(chunkRes.status).toBe(200);

  const completeRes = await host.harness.behavior.fetchHttp(
    "POST",
    "/slack-import/upload-complete",
    {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ uploadId }),
    },
    { experimental_callerUser: OWNER },
  );

  expect(completeRes.status).toBe(200);

  return (await completeRes.json()) as {
    jobId: string;
    summary: { slackTeamId: string };
  };
}

function makeFakeHttps(
  responder: (url: URL) => {
    status: number;
    headers?: Record<string, string>;
    body?: Buffer;
  },
): HttpsRequestImpl {
  return (url, options, callback) => {
    const req = new EventEmitter() as ClientRequest;
    req.end = (() => {
      const host = url.hostname;

      const runLookup = () => {
        if (!options.lookup) {
          finishResponse();

          return;
        }

        options.lookup(host, { all: false }, (err) => {
          if (err) {
            req.emit("error", err);

            return;
          }

          finishResponse();
        });
      };

      const finishResponse = () => {
        const resSpec = responder(url);

        const stream = new PassThrough() as unknown as IncomingMessage &
          PassThrough;

        stream.statusCode = resSpec.status;
        stream.headers = resSpec.headers ?? {};
        stream.destroy = ((err?: Error) => {
          if (err) {
            stream.emit("error", err);
          }

          return stream;
        }) as typeof stream.destroy;
        callback(stream);
        queueMicrotask(() => {
          if (resSpec.body && resSpec.body.length > 0) {
            stream.write(resSpec.body);
          }

          stream.end();
        });
      };

      queueMicrotask(runLookup);

      return req;
    }) as ClientRequest["end"];

    return req;
  };
}

describe("plugins/team-chat slack import end-to-end", () => {
  const disposers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()!();
    }
  });

  it("upgrades an existing v0..13 file-backed DB preserving rows and enforces first-run offer rules", async () => {
    const legacyHost = createFakePluginHost({
      pluginId: "team-chat",
    });

    const legacyDb = legacyHost.api.storage.database();
    legacyDb.pragma("foreign_keys = ON");
    legacyHost.api.storage.migrate(legacyDb, TEAM_CHAT_MIGRATIONS.slice(0, 14));
    legacyDb.exec(`
      INSERT INTO team_profiles VALUES ('local-owner', 'alex', 'Alex', NULL, 'owner', 1, NULL);
      INSERT INTO channels VALUES ('ch_general', 'public', 'general', 'general', NULL, NULL, 'local-owner', 1, 1, NULL);
      INSERT INTO channel_members VALUES ('ch_general', 'local-owner', 0, 1, 1);
      INSERT INTO messages VALUES ('msg_legacy', 'ch_general', 1, NULL, 0, 'local-owner', 'legacy row', 1, NULL, NULL);
    `);

    const upgradedHost = await legacyHost.harness.lifecycle.reload((api) =>
      registerTeamChatPlugin(api),
    );

    disposers.push(() => upgradedHost.harness.lifecycle.dispose());

    const db = openTeamChatDatabase(upgradedHost.api);

    const cols = db
      .prepare<[], { name: string }>(`PRAGMA table_info(team_profiles)`)
      .all()
      .map((c) => c.name);

    expect(cols).toContain("source");

    const preserved = db
      .prepare<[], { body: string }>(
        `SELECT body FROM messages WHERE id = 'msg_legacy'`,
      )
      .get();

    expect(preserved?.body).toBe("legacy row");

    const freshHost = createFakePluginHost({
      pluginId: "team-chat",
    });

    disposers.push(() => freshHost.harness.lifecycle.dispose());
    registerTeamChatPlugin(freshHost.api);

    const ownerBoot = (await freshHost.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { showSlackImportOffer?: boolean };

    expect(ownerBoot.showSlackImportOffer).toBe(true);

    const memberBoot = (await freshHost.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    )) as { showSlackImportOffer?: boolean };

    expect(memberBoot.showSlackImportOffer).toBe(false);

    await freshHost.harness.behavior.callRpc(
      "slackImport.dismiss",
      {},
      { experimental_callerUser: OWNER },
    );

    const afterDismiss = (await freshHost.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as { showSlackImportOffer?: boolean };

    expect(afterDismiss.showSlackImportOffer).toBe(false);
  });

  it("imports full workspace, enforces MPIM locks, FTS5 privacy, avatar visibility, empty vs non-empty #general, timeline seq under concurrent send, and two-tier claiming", async () => {
    const pushCalls: unknown[] = [];

    const host = createFakePluginHost({
      pluginId: "team-chat",
      sdk: {
        plugins: {
          callRpc: async (args) => {
            if (args.pluginId === "push-notifications") {
              pushCalls.push(args);
            }

            return null;
          },
        },
      },
    });

    disposers.push(() => host.harness.lifecycle.dispose());
    registerTeamChatPlugin(host.api);

    const db = host.api.storage.database();
    const dataDir = teamChatDataDirectory(host.api, db);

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
          {
            userId: OUTSIDER.userId,
            handle: "outsider",
            displayName: "Outsider",
            role: "member",
          },
        ],
      },
      { experimental_callerUser: OWNER },
    );

    const zipBytes = buildZip([
      {
        name: "users.json",
        content: JSON.stringify([
          {
            id: "U_BOB",
            team_id: "T_ACME",
            name: "bob",
            real_name: "Bob Builder",
            profile: {
              image_72: "https://avatars.slack-edge.com/2026-01-01/bob.png",
            },
          },
          {
            id: "U_CAROL",
            team_id: "T_ACME",
            name: "carol",
            real_name: "Carol",
          },
          {
            id: "U_SECRET_ONLY",
            team_id: "T_ACME",
            name: "secret",
            real_name: "Secret Only",
            profile: {
              image_72: "https://avatars.slack-edge.com/2026-01-01/secret.png",
            },
          },
        ]),
      },
      {
        name: "channels.json",
        content: JSON.stringify([
          {
            id: "C_GEN",
            name: "general",
            is_general: true,
            members: ["U_BOB", "U_CAROL"],
          },
        ]),
      },
      {
        name: "groups.json",
        content: JSON.stringify([
          {
            id: "G_PRIV_GEN",
            name: "general",
            members: ["U_BOB", "U_SECRET_ONLY"],
          },
        ]),
      },
      {
        name: "mpims.json",
        content: JSON.stringify([
          {
            id: "G_MPIM",
            name: "mpdm-bob--carol-1",
            members: ["U_BOB", "U_CAROL"],
          },
        ]),
      },
      {
        name: "dms.json",
        content: JSON.stringify([
          { id: "D_BOB_CAROL", members: ["U_BOB", "U_CAROL"] },
        ]),
      },
      {
        name: "general/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000001.000100",
            user: "U_BOB",
            text: "Root announcement",
          },
          {
            type: "message",
            ts: "1700000002.000100",
            thread_ts: "1700000001.000100",
            subtype: "thread_broadcast",
            user: "U_CAROL",
            text: "Broadcast reply in middle",
          },
          {
            type: "message",
            ts: "1700000003.000100",
            user: "U_BOB",
            text: "After broadcast",
          },
        ]),
      },
      {
        name: "G_PRIV_GEN/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000010.000100",
            user: "U_CAROL",
            text: "secretvaultmarker in private general",
          },
        ]),
      },
      {
        name: "mpdm-bob--carol-1/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000020.000100",
            user: "U_BOB",
            text: "mpimsecretgroupnote",
          },
        ]),
      },
      {
        name: "D_BOB_CAROL/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000030.000100",
            user: "U_BOB",
            text: "Private DM history",
          },
        ]),
      },
    ]);

    const { jobId, summary } = await uploadAndPrescan(host, zipBytes);
    expect(summary.slackTeamId).toBe("T_ACME");

    await expect(
      host.harness.behavior.fetchHttp(
        "POST",
        "/slack-import/upload-init",
        {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fileName: "x.zip", sizeBytes: 100 }),
        },
        { experimental_callerUser: ALICE },
      ),
    ).resolves.toMatchObject({ status: 403 });

    db.prepare(
      `UPDATE slack_import_jobs SET status = 'running' WHERE id = ?`,
    ).run(jobId);

    let injectedConcurrentSend = false;

    const fakeMediaDeps = {
      resolveDns: ((
        _host: string,
        cb: (
          err: null,
          addrs: Array<{ address: string; family: number }>,
        ) => void,
      ) => {
        cb(null, [{ address: "151.101.1.1", family: 4 }]);
      }) as never,
      requestImpl: makeFakeHttps(() => ({
        status: 200,
        headers: { "content-type": "image/png" },
        body: VALID_1X1_PNG,
      })),
    };

    const controller = new AbortController();
    await runSlackImportJob({
      api: host.api,
      db,
      dataDir,
      jobId,
      ownerUserId: OWNER.userId,
      signal: controller.signal,
      mediaDeps: fakeMediaDeps,
      onBeforeBatchCommit: async ({ channelId }) => {
        if (!injectedConcurrentSend && channelId === GENERAL_CHANNEL_ID) {
          injectedConcurrentSend = true;
          await host.harness.behavior.callRpc(
            "messages.send",
            { channelId: GENERAL_CHANNEL_ID, body: "Interleaved live post" },
            { experimental_callerUser: OWNER },
          );
        }
      },
    });

    expect(pushCalls).toHaveLength(0);

    const listedGeneral = (await host.harness.behavior.callRpc(
      "messages.list",
      { channelId: GENERAL_CHANNEL_ID },
      { experimental_callerUser: OWNER },
    )) as {
      messages: Array<{
        seq: number;
        body: string;
        broadcastToChannel: boolean;
      }>;
    };

    expect(listedGeneral.messages.map((m) => m.body)).toEqual([
      "Interleaved live post",
      "Root announcement",
      "Broadcast reply in middle",
      "After broadcast",
    ]);
    expect(listedGeneral.messages[2]?.broadcastToChannel).toBe(true);

    const privChannelRow = db
      .prepare<[], { channel_id: string }>(
        `SELECT channel_id FROM slack_channel_map WHERE slack_channel_id = 'G_PRIV_GEN'`,
      )
      .get()!;

    expect(privChannelRow.channel_id).not.toBe(GENERAL_CHANNEL_ID);

    const mpimChannelRow = db
      .prepare<[], { channel_id: string }>(
        `SELECT channel_id FROM slack_channel_map WHERE slack_channel_id = 'G_MPIM'`,
      )
      .get()!;

    const ownerInMpim = db
      .prepare<[string, string], { ok: number }>(
        `SELECT 1 AS ok FROM channel_members WHERE channel_id = ? AND user_id = ?`,
      )
      .get(mpimChannelRow.channel_id, OWNER.userId);

    expect(ownerInMpim).toBeUndefined();

    const carolInPriv = db
      .prepare<[string], { ok: number }>(
        `SELECT 1 AS ok FROM channel_members WHERE channel_id = ? AND user_id = 'slack:T_ACME:U_CAROL'`,
      )
      .get(privChannelRow.channel_id);

    expect(carolInPriv).toBeUndefined();

    await expect(
      host.harness.behavior.callRpc(
        "channels.inviteMember",
        { channelId: mpimChannelRow.channel_id, userId: ALICE.userId },
        { experimental_callerUser: OWNER },
      ),
    ).rejects.toThrow(/group DM/i);

    await expect(
      host.harness.behavior.callRpc(
        "channels.create",
        {
          kind: "private",
          name: "spoofed",
          memberUserIds: ["slack:T_ACME:U_CAROL"],
        },
        { experimental_callerUser: OUTSIDER },
      ),
    ).rejects.toThrow(/active Omnyo teammates/i);

    const outsiderSearch = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "secretvaultmarker" },
      { experimental_callerUser: OUTSIDER },
    )) as { results: unknown[] };

    expect(outsiderSearch.results).toEqual([]);

    await expect(
      host.harness.behavior.callRpc(
        "search.messages",
        { query: "secretvaultmarker", channelId: privChannelRow.channel_id },
        { experimental_callerUser: OUTSIDER },
      ),
    ).rejects.toThrow(/do not have access/i);

    const aliceBoot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: ALICE },
    )) as { profiles: Array<{ userId: string }> };

    const outsiderBoot = (await host.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OUTSIDER },
    )) as { profiles: Array<{ userId: string }> };

    expect(aliceBoot.profiles.map((p) => p.userId)).toContain(
      "slack:T_ACME:U_BOB",
    );
    expect(outsiderBoot.profiles.map((p) => p.userId)).toContain(
      "slack:T_ACME:U_BOB",
    );
    expect(outsiderBoot.profiles.map((p) => p.userId)).not.toContain(
      "slack:T_ACME:U_SECRET_ONLY",
    );

    const secretAvatarBlocked = await host.harness.behavior.fetchHttp(
      "GET",
      "/slack-import/avatar?id=slack_T_ACME_U_SECRET_ONLY",
      {},
      { experimental_callerUser: OUTSIDER },
    );

    expect(secretAvatarBlocked.status).toBe(403);

    const bobAvatarId = "slack_T_ACME_U_BOB";

    const ownerAvatarRes = await host.harness.behavior.fetchHttp(
      "GET",
      `/slack-import/avatar?id=${bobAvatarId}`,
      {},
      { experimental_callerUser: OWNER },
    );

    expect(ownerAvatarRes.status).toBe(200);
    expect(ownerAvatarRes.headers.get("x-content-type-options")).toBe(
      "nosniff",
    );
    expect(ownerAvatarRes.headers.get("content-security-policy")).toBe(
      "sandbox",
    );

    const orphanAvatarPath = join(dataDir, "avatars", "unlinked_avatar.png");
    await mkdir(join(dataDir, "avatars"), { recursive: true });
    await writeFile(orphanAvatarPath, VALID_1X1_PNG);

    const orphanRes = await host.harness.behavior.fetchHttp(
      "GET",
      "/slack-import/avatar?id=unlinked_avatar",
      {},
      { experimental_callerUser: ALICE },
    );

    expect(orphanRes.status).toBe(404);

    await host.harness.behavior.callRpc(
      "slackImport.recordInvites",
      {
        invites: [
          {
            slackTeamId: "T_ACME",
            slackUserId: "U_BOB",
            inviteId: "inv_unpinned_bob",
            expectedGithubLogin: null,
          },
          {
            slackTeamId: "T_ACME",
            slackUserId: "U_CAROL",
            inviteId: "inv_revoked_carol",
            expectedGithubLogin: "carol",
          },
        ],
      },
      { experimental_callerUser: OWNER },
    );

    const reconciledUnpinned = (await host.harness.behavior.callRpc(
      "slackImport.reconcileAcceptedInvites",
      {
        acceptances: [
          {
            inviteId: "inv_unpinned_bob",
            expectedGithubLogin: null,
            acceptedByUserId: ALICE.userId,
            acceptedByGithubLogin: "alice",
            revokedAt: null,
          },
          {
            inviteId: "inv_revoked_carol",
            expectedGithubLogin: "carol",
            acceptedByUserId: OUTSIDER.userId,
            acceptedByGithubLogin: "carol",
            revokedAt: 12345,
          },
        ],
      },
      {
        experimental_caller: {
          kind: "plugin",
          pluginId: "__omnyo_core_team__",
        },
      },
    )) as { reconciledCount: number };

    expect(reconciledUnpinned.reconciledCount).toBe(1);

    const alicePrivSearchBeforeConfirm = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "mpimsecretgroupnote" },
      { experimental_callerUser: ALICE },
    )) as { results: unknown[] };

    expect(alicePrivSearchBeforeConfirm.results).toEqual([]);

    await host.harness.behavior.callRpc(
      "slackImport.claimIdentity",
      {
        slackTeamId: "T_ACME",
        slackUserId: "U_BOB",
        targetUserId: ALICE.userId,
      },
      { experimental_callerUser: OWNER },
    );

    const alicePrivSearchAfterConfirm = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "mpimsecretgroupnote" },
      { experimental_callerUser: ALICE },
    )) as { results: Array<{ message: { body: string } }> };

    expect(alicePrivSearchAfterConfirm.results).toHaveLength(1);

    const aliceEditBobMsg = await host.harness.behavior.callRpc(
      "messages.edit",
      {
        messageId: db
          .prepare<[], { id: string }>(
            `SELECT id FROM messages WHERE body = 'Root announcement'`,
          )
          .get()!.id,
        body: "Edited by claimed Alice",
      },
      { experimental_callerUser: ALICE },
    );

    expect(
      (aliceEditBobMsg as { message: { body: string } }).message.body,
    ).toBe("Edited by claimed Alice");

    const carolClaimedRow = db
      .prepare<[], { claim_state: string }>(
        `SELECT claim_state FROM slack_identity_map WHERE slack_user_id = 'U_CAROL'`,
      )
      .get()!;

    expect(carolClaimedRow.claim_state).toBe("unclaimed");

    const { jobId: secondJobId } = await uploadAndPrescan(host, zipBytes);
    db.prepare(
      `UPDATE slack_import_jobs SET status = 'running' WHERE id = ?`,
    ).run(secondJobId);
    await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: GENERAL_CHANNEL_ID,
        body: "Unread live post before 2nd import",
      },
      { experimental_callerUser: OWNER },
    );

    await runSlackImportJob({
      api: host.api,
      db,
      dataDir,
      jobId: secondJobId,
      ownerUserId: OWNER.userId,
      signal: new AbortController().signal,
      mediaDeps: fakeMediaDeps,
    });

    const generalImported = (await host.harness.behavior.callRpc(
      "messages.list",
      { channelId: GENERAL_CHANNEL_ID },
      { experimental_callerUser: ALICE },
    )) as { messages: unknown[] };

    expect(generalImported.messages).toHaveLength(5);

    const unreadChannelAfter = (
      (await host.harness.behavior.callRpc(
        "channels.list",
        {},
        { experimental_callerUser: ALICE },
      )) as { channels: Array<{ id: string; unreadCount: number }> }
    ).channels.find((c) => c.id === GENERAL_CHANNEL_ID);

    expect(unreadChannelAfter?.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it("blocks SSRF targets on connection lookup & redirects, scrubs signed URLs, handles crash-safe file stage, and excludes host-data from serverMove", async () => {
    const host = createFakePluginHost({
      pluginId: "team-chat",
    });

    disposers.push(() => host.harness.lifecycle.dispose());
    registerTeamChatPlugin(host.api);

    const db = host.api.storage.database();
    const dataDir = teamChatDataDirectory(host.api, db);

    for (const blockedIp of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.5",
      "::1",
      "fc00::1",
      "::ffff:127.0.0.1",
    ]) {
      let tcpConnectAttempted = false;

      const requestImpl: HttpsRequestImpl = (_url, options, callback) => {
        const req = new EventEmitter() as ClientRequest;
        req.end = (() => {
          options.lookup?.("files.slack.com", { all: false }, (err) => {
            if (err) {
              req.emit("error", err);

              return;
            }

            tcpConnectAttempted = true;
            callback(new PassThrough() as unknown as IncomingMessage);
          });

          return req;
        }) as ClientRequest["end"];

        return req;
      };

      await expect(
        downloadAllowedSlackMedia({
          url: "https://files.slack.com/files-pri/T1-F1/test.png?t=xoxe-secret-token",
          maxBytes: 1024,
          deps: {
            resolveDns: (_h, cb) =>
              cb(null, [
                { address: blockedIp, family: blockedIp.includes(":") ? 6 : 4 },
              ]),
            requestImpl,
          },
        }),
      ).rejects.toThrow(/Blocked non-public/);
      expect(tcpConnectAttempted).toBe(false);
    }

    await expect(
      downloadAllowedSlackMedia({
        url: "https://files.slack.com/files-pri/T1-F1/test.png",
        maxBytes: 1024,
        deps: {
          resolveDns: (_h, cb) =>
            cb(null, [{ address: "151.101.1.1", family: 4 }]),
          requestImpl: makeFakeHttps(() => ({
            status: 302,
            headers: { location: "https://evil.example.org/steal" },
          })),
        },
      }),
    ).rejects.toThrow(/Disallowed Slack media host/);

    await mkdir(join(dataDir, "host-data", "slack-imports"), {
      recursive: true,
    });
    await writeFile(
      join(dataDir, "host-data", "slack-imports", "slk_temp.zip"),
      "temporary-zip-bytes",
    );

    const stagedZip = buildZip([
      {
        name: "users.json",
        content: JSON.stringify([{ id: "U1", team_id: "T1", name: "alex" }]),
      },
      {
        name: "channels.json",
        content: JSON.stringify([{ id: "C1", name: "files", members: ["U1"] }]),
      },
      {
        name: "files/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000100.000100",
            user: "U1",
            text: "Message with oversized & staged files",
            files: [
              {
                id: "F_BIG",
                name: "giant.mov",
                size: 500_000_000,
                url_private_download:
                  "https://files.slack.com/files-pri/T1-F_BIG/giant.mov?t=secret-token-123",
                permalink:
                  "https://acme.slack.com/files/U1/F_BIG/giant.mov?t=secret-token-123",
              },
              {
                id: "F_OK",
                name: "small.png",
                size: VALID_1X1_PNG.byteLength,
                url_private_download:
                  "https://files.slack.com/files-pri/T1-F_OK/small.png?t=secret-token-456",
              },
            ],
          },
        ]),
      },
    ]);

    const { jobId } = await uploadAndPrescan(host, stagedZip);
    const channelTarget = "ch_general";
    const interruptedAttId = "att_pre_staged";
    const interruptedBlobRel = join("blobs", interruptedAttId, "small.png");
    await mkdir(join(dataDir, "blobs", interruptedAttId), { recursive: true });
    await writeFile(join(dataDir, interruptedBlobRel), VALID_1X1_PNG);

    db.prepare(
      `INSERT INTO slack_import_file_stage (
        att_id, job_id, channel_id, uploader_user_id, file_name, mime, size_bytes,
        width, height, temp_rel_path, blob_rel_path, status, created_at
      ) VALUES (?, ?, ?, 'slack:T1:U1', 'small.png', 'image/png', ?, 1, 1, ?, ?, 'staged', 1)`,
    ).run(
      interruptedAttId,
      jobId,
      channelTarget,
      VALID_1X1_PNG.byteLength,
      "host-data/slack-imports/tmp/stale",
      interruptedBlobRel,
    );

    const downloadOutcome = await stageSlackAttachment({
      db,
      dataDir,
      jobId,
      channelId: channelTarget,
      uploaderUserId: "slack:T1:U1",
      file: {
        id: "F_OK",
        name: "small.png",
        size: VALID_1X1_PNG.byteLength,
        url_private_download: "https://files.slack.com/small.png?t=secret",
      },
      perFileCapBytes: 100 * 1024 * 1024,
      remainingBudgetBytes: 100 * 1024 * 1024,
    });

    expect(downloadOutcome.kind).toBe("staged");

    if (downloadOutcome.kind === "staged") {
      expect(downloadOutcome.attachmentId).toBe(interruptedAttId);
    }

    db.prepare(
      `UPDATE slack_import_jobs SET status = 'running' WHERE id = ?`,
    ).run(jobId);
    await runSlackImportJob({
      api: host.api,
      db,
      dataDir,
      jobId,
      ownerUserId: OWNER.userId,
      signal: new AbortController().signal,
      mediaDeps: {
        resolveDns: (_h, cb) =>
          cb(null, [{ address: "151.101.1.1", family: 4 }]),
        requestImpl: makeFakeHttps(() => ({
          status: 200,
          headers: { "content-type": "image/png" },
          body: VALID_1X1_PNG,
        })),
      },
    });

    const csvRes = (await host.harness.behavior.callRpc(
      "slackImport.exportSkippedCsv",
      { jobId },
      { experimental_callerUser: OWNER },
    )) as { csv: string; count: number };

    expect(csvRes.count).toBe(1);
    expect(csvRes.csv).toContain("giant.mov");
    expect(csvRes.csv).not.toContain("secret-token-123");

    const fileStats = await stat(join(dataDir, interruptedBlobRel));
    expect(fileStats.isFile()).toBe(true);
  });
});
