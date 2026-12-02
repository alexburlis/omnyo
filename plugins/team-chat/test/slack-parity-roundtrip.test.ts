import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import registerTeamChatPlugin from "../server.js";
import { openBoundedZip, prescanSlackExport } from "../server/slack/zip-reader.js";

const VALID_1X1_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const OWNER = { userId: "local-owner", role: "owner" as const };

const ALICE = { userId: "usr_alice", role: "member" as const };

const BOB = { userId: "usr_bob", role: "member" as const };

const OUTSIDER = { userId: "usr_outsider", role: "member" as const };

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

async function waitForSlackImportDone(
  host: ReturnType<typeof createFakePluginHost>,
): Promise<{ status: string; errorMessage: string | null }> {
  for (let i = 0; i < 250; i += 1) {
    const state = (await host.harness.behavior.callRpc(
      "slackImport.getState",
      {},
      { experimental_callerUser: OWNER },
    )) as { job: { status: string; errorMessage: string | null } | null };

    if (state.job && state.job.status !== "running") {
      return state.job;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error("Timed out waiting for Slack import job");
}

describe("plugins/team-chat live Slack parity + full round-trip", () => {
  const disposers: Array<() => Promise<void> | void> = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (disposers.length > 0) {
      await disposers.pop()?.();
    }

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();

      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function setupWorkspace() {
    const host = createFakePluginHost({ pluginId: "team-chat" });
    disposers.push(() => host.harness.lifecycle.dispose());
    registerTeamChatPlugin(host.api);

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
            userId: BOB.userId,
            handle: "bob",
            displayName: "Bob",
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

    return host;
  }

  it("supports channels update/archive/unarchive, group DMs, pins, bookmarks, user groups, custom emojis, profile status, and search filters", async () => {
    const host = await setupWorkspace();

    const created = (await host.harness.behavior.callRpc(
      "channels.create",
      {
        kind: "public",
        name: "release-eng",
        topic: "Release coordination",
        description: "Checklist and approvals",
      },
      { experimental_callerUser: ALICE },
    )) as { channel: { id: string; topic: string | null; description?: string | null } };

    expect(created.channel.topic).toBe("Release coordination");
    expect(created.channel.description).toBe("Checklist and approvals");

    const updated = (await host.harness.behavior.callRpc(
      "channels.update",
      {
        channelId: created.channel.id,
        name: "release-ops",
        topic: "Release ops",
        description: "Updated purpose",
      },
      { experimental_callerUser: ALICE },
    )) as {
      channel: { name: string | null; topic: string | null; description?: string | null };
    };

    expect(updated.channel.name).toBe("release-ops");
    expect(updated.channel.topic).toBe("Release ops");
    expect(updated.channel.description).toBe("Updated purpose");

    const groupCreated = (await host.harness.behavior.callRpc(
      "userGroups.create",
      {
        handle: "oncall",
        name: "On-Call Team",
        description: "Primary responders",
        memberUserIds: [ALICE.userId, BOB.userId],
      },
      { experimental_callerUser: OWNER },
    )) as { group: { id: string; handle: string; memberUserIds: string[] } };

    expect(groupCreated.group.handle).toBe("oncall");
    expect(groupCreated.group.memberUserIds).toEqual(
      expect.arrayContaining([ALICE.userId, BOB.userId]),
    );

    const statusUpdated = (await host.harness.behavior.callRpc(
      "profile.updateStatus",
      {
        title: "Staff Engineer",
        statusText: "Shipping release",
        statusEmoji: ":rocket:",
        timezone: "America/Los_Angeles",
      },
      { experimental_callerUser: ALICE },
    )) as {
      profile: {
        title?: string | null;
        statusText?: string | null;
        statusEmoji?: string | null;
        timezone?: string | null;
      };
    };

    expect(statusUpdated.profile.title).toBe("Staff Engineer");
    expect(statusUpdated.profile.statusEmoji).toBe(":rocket:");
    expect(statusUpdated.profile.timezone).toBe("America/Los_Angeles");

    const uploadInit = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-init",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: created.channel.id,
          fileName: "release-notes.png",
          mime: "image/png",
          sizeBytes: VALID_1X1_PNG.byteLength,
        }),
      },
      { experimental_callerUser: ALICE },
    );

    expect(uploadInit.status).toBe(201);

    const { attachmentId } = (await uploadInit.json()) as {
      attachmentId: string;
    };

    const chunkUpload = await host.harness.behavior.fetchHttp(
      "POST",
      `/attachments/upload-chunk?attachmentId=${encodeURIComponent(attachmentId)}`,
      {
        headers: {
          "content-type": "application/octet-stream",
          "x-omnyo-upload": "1",
          "x-chunk-offset": "0",
        },
        body: new Uint8Array(VALID_1X1_PNG),
      },
      { experimental_callerUser: ALICE },
    );

    expect(chunkUpload.status).toBe(200);

    const completeUpload = await host.harness.behavior.fetchHttp(
      "POST",
      "/attachments/upload-complete",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attachmentId }),
      },
      { experimental_callerUser: ALICE },
    );

    expect(completeUpload.status).toBe(200);

    const sent = (await host.harness.behavior.callRpc(
      "messages.send",
      {
        channelId: created.channel.id,
        body: "Paging @oncall to inspect deploy artifact",
        attachmentIds: [attachmentId],
      },
      { experimental_callerUser: ALICE },
    )) as { message: { id: string; mentionUserIds: string[] } };

    expect(sent.message.mentionUserIds).toEqual(
      expect.arrayContaining([ALICE.userId, BOB.userId]),
    );

    await host.harness.behavior.callRpc(
      "messages.pin",
      { messageId: sent.message.id },
      { experimental_callerUser: ALICE },
    );

    await host.harness.behavior.callRpc(
      "channels.join",
      { channelId: created.channel.id },
      { experimental_callerUser: BOB },
    );

    await host.harness.behavior.callRpc(
      "channels.join",
      { channelId: created.channel.id },
      { experimental_callerUser: OWNER },
    );

    const pins = (await host.harness.behavior.callRpc(
      "pins.list",
      { channelId: created.channel.id },
      { experimental_callerUser: BOB },
    )) as { messages: Array<{ id: string; pinned?: boolean }> };

    expect(pins.messages).toHaveLength(1);
    expect(pins.messages[0]?.pinned).toBe(true);

    const bookmarkCreated = (await host.harness.behavior.callRpc(
      "bookmarks.create",
      {
        channelId: created.channel.id,
        title: "Grafana Dashboard",
        url: "https://metrics.example.com/d/prod",
        emoji: ":bar_chart:",
      },
      { experimental_callerUser: OWNER },
    )) as { bookmark: { id: string; title: string } };

    expect(bookmarkCreated.bookmark.title).toBe("Grafana Dashboard");

    const emojiList = (await host.harness.behavior.callRpc(
      "emojis.list",
      {},
      { experimental_callerUser: BOB },
    )) as { emojis: Array<{ name: string }> };

    expect(emojiList.emojis).toEqual([]);

    const byFilename = (await host.harness.behavior.callRpc(
      "search.messages",
      {
        query: "release-notes.png",
        onlyPinned: true,
        hasFile: true,
        authorUserId: ALICE.userId,
      },
      { experimental_callerUser: BOB },
    )) as { results: Array<{ message: { id: string } }> };

    expect(byFilename.results).toHaveLength(1);
    expect(byFilename.results[0]?.message.id).toBe(sent.message.id);

    const gdm1 = (await host.harness.behavior.callRpc(
      "channels.openGroupDm",
      { memberUserIds: [ALICE.userId, BOB.userId] },
      { experimental_callerUser: OWNER },
    )) as { channel: { id: string; kind: string; isGroupDm?: boolean; memberUserIds: string[] } };

    expect(gdm1.channel.kind).toBe("dm");
    expect(gdm1.channel.isGroupDm).toBe(true);
    expect(gdm1.channel.memberUserIds).toEqual(
      expect.arrayContaining([OWNER.userId, ALICE.userId, BOB.userId]),
    );

    const gdm2 = (await host.harness.behavior.callRpc(
      "channels.openGroupDm",
      { memberUserIds: [OWNER.userId, BOB.userId] },
      { experimental_callerUser: ALICE },
    )) as { channel: { id: string } };

    expect(gdm2.channel.id).toBe(gdm1.channel.id);

    await expect(
      host.harness.behavior.callRpc(
        "messages.list",
        { channelId: gdm1.channel.id },
        { experimental_callerUser: OUTSIDER },
      ),
    ).rejects.toThrow();

    await host.harness.behavior.callRpc(
      "channels.archive",
      { channelId: created.channel.id },
      { experimental_callerUser: OWNER },
    );

    const hiddenSearch = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "inspect", includeArchived: false },
      { experimental_callerUser: BOB },
    )) as { results: Array<{ message: { id: string } }> };

    expect(hiddenSearch.results).toHaveLength(0);

    const archivedSearch = (await host.harness.behavior.callRpc(
      "search.messages",
      { query: "inspect", includeArchived: true },
      { experimental_callerUser: BOB },
    )) as { results: Array<{ message: { id: string } }> };

    expect(archivedSearch.results).toHaveLength(1);

    await expect(
      host.harness.behavior.callRpc(
        "messages.send",
        { channelId: created.channel.id, body: "blocked while archived" },
        { experimental_callerUser: ALICE },
      ),
    ).rejects.toThrow(/archived/i);

    await host.harness.behavior.callRpc(
      "channels.unarchive",
      { channelId: created.channel.id },
      { experimental_callerUser: OWNER },
    );

    const postUnarchive = (await host.harness.behavior.callRpc(
      "messages.send",
      { channelId: created.channel.id, body: "channel back open" },
      { experimental_callerUser: ALICE },
    )) as { message: { body: string } };

    expect(postUnarchive.message.body).toBe("channel back open");

    await host.harness.behavior.callRpc(
      "messages.unpin",
      { messageId: sent.message.id },
      { experimental_callerUser: OWNER },
    );
    await host.harness.behavior.callRpc(
      "bookmarks.delete",
      { bookmarkId: bookmarkCreated.bookmark.id },
      { experimental_callerUser: OWNER },
    );
  });

  it("imports real-world Slack quirks losslessly and round-trips through Slack ZIP export and fresh re-import", async () => {
    const sourceHost = await setupWorkspace();

    const sourceZip = buildZip([
      {
        name: "users.json",
        content: JSON.stringify([
          {
            id: "U_OWNER",
            team_id: "T_PARITY",
            name: "owner",
            real_name: "Owner",
            tz: "America/New_York",
            profile: {
              email: "owner@example.com",
              title: "Founder",
              status_text: "Deep work",
              status_emoji: ":headphones:",
            },
          },
          {
            id: "U_ALICE",
            team_id: "T_PARITY",
            name: "alice",
            real_name: "Alice",
            profile: {
              title: "Engineer",
              status_text: "On call",
              status_emoji: ":pager:",
            },
          },
          {
            id: "U_BOTUSER",
            team_id: "T_PARITY",
            name: "ci_bot",
            real_name: "CI Bot",
            is_bot: true,
            profile: { bot_id: "B_CI" },
          },
        ]),
      },
      {
        name: "usergroups.json",
        content: JSON.stringify([
          {
            id: "S_OPS",
            handle: "ops",
            name: "Ops Team",
            description: "Site reliability",
            created_by: "U_OWNER",
            date_create: 1700000000,
            users: ["U_OWNER", "U_ALICE"],
          },
        ]),
      },
      {
        name: "emoji.json",
        content: JSON.stringify({
          shipit: "https://files.example.com/shipit.png",
          lgtm: "alias:+1",
        }),
      },
      {
        name: "__emojis/shipit.png",
        content: VALID_1X1_PNG,
      },
      {
        name: "__uploads/F_LEG/notes.txt",
        content: "legacy singular file content",
      },
      {
        name: "channels.json",
        content: JSON.stringify([
          {
            id: "C_GEN",
            name: "general",
            is_general: true,
            is_archived: false,
            members: ["U_OWNER", "U_ALICE"],
            topic: { value: "General updates" },
            purpose: { value: "Workspace wide announcements" },
            pins: [{ id: "1700000010.000100", type: "C" }],
            bookmarks: [
              {
                id: "Bm_1",
                title: "Handbook",
                link: "https://handbook.example.com",
                emoji: ":book:",
                type: "link",
              },
            ],
          },
          {
            id: "C_OLD",
            name: "legacy-2023",
            is_archived: true,
            members: ["U_OWNER"],
            topic: { value: "Old topic" },
            purpose: { value: "Read only archive" },
          },
        ]),
      },
      {
        name: "groups.json",
        content: JSON.stringify([
          {
            id: "G_SEC",
            name: "security",
            is_archived: false,
            members: ["U_OWNER", "U_ALICE"],
            purpose: { value: "Security response" },
          },
        ]),
      },
      {
        name: "mpims.json",
        content: JSON.stringify([
          {
            id: "G_TRIO",
            name: "mpdm-owner--alice--bot-1",
            is_mpim: true,
            members: ["U_OWNER", "U_ALICE", "U_BOTUSER"],
          },
        ]),
      },
      {
        name: "dms.json",
        content: JSON.stringify([
          { id: "D_SELF", members: ["U_OWNER", "U_OWNER"] },
        ]),
      },
      {
        name: "canvases.json",
        content: JSON.stringify([
          {
            id: "CV_1",
            title: "Runbook Canvas",
            channels: ["C_GEN"],
          },
        ]),
      },
      {
        name: "canvases/CV_1.html",
        content: "<p>Check <strong>dashboards</strong> first.</p>",
      },
      {
        name: "lists.json",
        content: JSON.stringify([
          {
            id: "LS_1",
            name: "Q4 Goals",
            channels: ["C_GEN"],
          },
        ]),
      },
      {
        name: "general/2024-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000010.000100",
            user: "U_OWNER",
            text: "Original wrong text",
            edited: { user: "U_OWNER", ts: "1700000015.000000" },
            reactions: [{ name: "shipit", count: 1, users: ["U_ALICE"] }],
          },
          {
            type: "message",
            subtype: "message_changed",
            ts: "1700000016.000000",
            message: {
              type: "message",
              ts: "1700000010.000100",
              user: "U_OWNER",
              text: "Pinned <!subteam^S_OPS|@ops> launch :shipit:",
              edited: { user: "U_OWNER", ts: "1700000016.000000" },
            },
          },
          {
            type: "message",
            ts: "1700000020.000100",
            user: "U_ALICE",
            text: "Reply in thread",
            thread_ts: "1700000010.000100",
            subtype: "thread_broadcast",
          },
          {
            type: "message",
            ts: "1700000025.000100",
            user: "U_OWNER",
            text: "Should stay tombstone",
          },
          {
            type: "message",
            subtype: "message_deleted",
            ts: "1700000026.000000",
            deleted_ts: "1700000025.000100",
          },
          {
            type: "message",
            ts: "1700000030.000100",
            bot_id: "B_CI",
            text: "Build complete with snippet",
            file: {
              id: "F_LEG",
              name: "notes.txt",
              mimetype: "text/plain",
              size: 28,
              created: "1700000030",
              mode: "snippet",
              preview: "legacy singular file content",
            },
          },
          {
            type: "message",
            subtype: "file_comment",
            ts: "1700000035.000100",
            text: "fallback ignored",
            comment: {
              user: "U_ALICE",
              comment: "Annotated file comment :white_check_mark:",
            },
          },
          {
            type: "message",
            subtype: "huddle_thread",
            ts: "1700000040.000100",
            user: "U_OWNER",
            text: "",
            room: {
              participants: ["U_OWNER", "U_ALICE"],
              date_start: 1700000040,
              date_end: 1700000340,
            },
          },
        ]),
      },
      {
        name: "legacy-2023/2023-06-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1685600000.000100",
            user: "U_OWNER",
            text: "Archived memory",
          },
        ]),
      },
      {
        name: "security/2024-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000050.000100",
            user: "U_ALICE",
            text: "Private check",
            pinned_to: ["G_SEC"],
          },
        ]),
      },
      {
        name: "mpdm-owner--alice--bot-1/2024-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000060.000100",
            user: "U_ALICE",
            text: "Group DM check",
          },
        ]),
      },
      {
        name: "D_SELF/2024-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000070.000100",
            user: "U_OWNER",
            text: "Personal scratch note",
          },
        ]),
      },
    ]);

    const prescan = await uploadAndPrescan(sourceHost, sourceZip);

    await sourceHost.harness.behavior.callRpc(
      "slackImport.start",
      {
        jobId: prescan.jobId,
        includeArchived: true,
      },
      { experimental_callerUser: OWNER },
    );

    const state = await waitForSlackImportDone(sourceHost);

    expect(state.status).toBe("completed");
    expect(state.errorMessage).toBeNull();

    await sourceHost.harness.behavior.callRpc(
      "slackImport.claimIdentity",
      {
        slackTeamId: prescan.summary.slackTeamId,
        slackUserId: "U_OWNER",
        targetUserId: OWNER.userId,
      },
      { experimental_callerUser: OWNER },
    );

    await sourceHost.harness.behavior.callRpc(
      "slackImport.claimIdentity",
      {
        slackTeamId: prescan.summary.slackTeamId,
        slackUserId: "U_ALICE",
        targetUserId: ALICE.userId,
      },
      { experimental_callerUser: OWNER },
    );

    const sourceBoot = (await sourceHost.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as {
      channels: Array<{
        id: string;
        kind: string;
        name: string | null;
        topic: string | null;
        description?: string | null;
        isGroupDm?: boolean;
        pinnedCount?: number;
        bookmarks?: Array<{ title: string }>;
        dmPeerUserId: string | null;
      }>;
      archivedChannels?: Array<{
        id: string;
        name: string | null;
        archivedAt: number | null;
      }>;
      userGroups?: Array<{ handle: string; memberUserIds: string[] }>;
      customEmojis?: Array<{ name: string }>;
    };

    expect(sourceBoot.archivedChannels?.map((c) => c.name)).toContain(
      "legacy-2023",
    );
    expect(sourceBoot.userGroups?.map((g) => g.handle)).toContain("ops");
    expect(sourceBoot.customEmojis?.map((e) => e.name)).toContain("shipit");

    const generalChannel = sourceBoot.channels.find(
      (c) => c.name === "general",
    );

    expect(generalChannel?.topic).toBe("General updates");
    expect(generalChannel?.description).toBe("Workspace wide announcements");
    expect(generalChannel?.pinnedCount).toBe(3);
    expect(generalChannel?.bookmarks?.map((b) => b.title)).toEqual(
      expect.arrayContaining(["Handbook", "Runbook Canvas", "Q4 Goals"]),
    );

    const groupDmChannel = sourceBoot.channels.find(
      (c) => c.kind === "dm" && c.isGroupDm === true,
    );

    expect(groupDmChannel).toBeDefined();

    const selfDmChannel = sourceBoot.channels.find(
      (c) => c.kind === "dm" && !c.isGroupDm && c.dmPeerUserId === OWNER.userId,
    );

    expect(selfDmChannel).toBeDefined();

    const generalMessages = (await sourceHost.harness.behavior.callRpc(
      "messages.list",
      { channelId: generalChannel?.id ?? "", limit: 50 },
      { experimental_callerUser: OWNER },
    )) as {
      messages: Array<{
        id: string;
        body: string;
        deletedAt: number | null;
        pinned?: boolean;
        attachments: Array<{ fileName: string }>;
      }>;
    };

    expect(
      generalMessages.messages.some((m) =>
        m.body.includes("Pinned @ops launch :shipit:"),
      ),
    ).toBe(true);
    expect(
      generalMessages.messages.some(
        (m) => m.deletedAt === null && m.body === "Should stay tombstone",
      ),
    ).toBe(false);
    expect(
      generalMessages.messages.some(
        (m) =>
          m.body.includes("Build complete with snippet") &&
          m.attachments.some((a) => a.fileName === "notes.txt"),
      ),
    ).toBe(true);
    expect(
      generalMessages.messages.some((m) =>
        m.body.includes("Annotated file comment ✅"),
      ),
    ).toBe(true);
    expect(
      generalMessages.messages.some((m) => m.body.includes("Huddle (5m)")),
    ).toBe(true);

    const exportMeta = (await sourceHost.harness.behavior.callRpc(
      "slackExport.create",
      { includeArchived: true },
      { experimental_callerUser: OWNER },
    )) as {
      exportId: string;
      downloadUrl: string;
      stats: {
        publicChannels: number;
        privateChannels: number;
        mpims: number;
        dms: number;
        userGroups: number;
        customEmojis: number;
        pins: number;
        bookmarks: number;
        files: number;
      };
    };

    expect(exportMeta.stats.publicChannels).toBeGreaterThanOrEqual(2);
    expect(exportMeta.stats.privateChannels).toBeGreaterThanOrEqual(1);
    expect(exportMeta.stats.mpims).toBeGreaterThanOrEqual(1);
    expect(exportMeta.stats.dms).toBeGreaterThanOrEqual(1);
    expect(exportMeta.stats.userGroups).toBeGreaterThanOrEqual(1);
    expect(exportMeta.stats.customEmojis).toBeGreaterThanOrEqual(1);
    expect(exportMeta.stats.pins).toBeGreaterThanOrEqual(2);
    expect(exportMeta.stats.files).toBeGreaterThanOrEqual(1);

    const downloadRes = await sourceHost.harness.behavior.fetchHttp(
      "GET",
      `/slack-export/download?id=${encodeURIComponent(exportMeta.exportId)}`,
      {},
      { experimental_callerUser: OWNER },
    );

    expect(downloadRes.status).toBe(200);
    const exportedZipBytes = Buffer.from(await downloadRes.arrayBuffer());

    const inspectDir = await mkdtemp(join(tmpdir(), "slack-rt-"));
    tempDirs.push(inspectDir);
    const exportedZipPath = join(inspectDir, "roundtrip.zip");
    await writeFile(exportedZipPath, exportedZipBytes);

    const archive = await openBoundedZip(exportedZipPath);

    expect(archive.entriesByPath.has("users.json")).toBe(true);
    expect(archive.entriesByPath.has("channels.json")).toBe(true);
    expect(archive.entriesByPath.has("groups.json")).toBe(true);
    expect(archive.entriesByPath.has("mpims.json")).toBe(true);
    expect(archive.entriesByPath.has("dms.json")).toBe(true);
    expect(archive.entriesByPath.has("usergroups.json")).toBe(true);
    expect(archive.entriesByPath.has("emoji.json")).toBe(true);

    const represcanned = await prescanSlackExport({
      zipPath: exportedZipPath,
      dataDir: inspectDir,
      includeArchived: true,
    });

    expect(represcanned.summary.archivedChannelCount).toBeGreaterThanOrEqual(1);
    expect(represcanned.summary.mpimCount).toBeGreaterThanOrEqual(1);
    expect(represcanned.summary.dmCount).toBeGreaterThanOrEqual(1);
    expect(represcanned.summary.userGroupCount).toBeGreaterThanOrEqual(1);
    expect(represcanned.summary.customEmojiCount).toBeGreaterThanOrEqual(1);
    expect(represcanned.summary.pinnedMessageCount).toBeGreaterThanOrEqual(2);

    const targetHost = await setupWorkspace();
    const targetPrescan = await uploadAndPrescan(targetHost, exportedZipBytes);

    await targetHost.harness.behavior.callRpc(
      "slackImport.start",
      {
        jobId: targetPrescan.jobId,
        includeArchived: true,
      },
      { experimental_callerUser: OWNER },
    );

    const targetState = await waitForSlackImportDone(targetHost);

    expect(targetState.status).toBe("completed");
    expect(targetState.errorMessage).toBeNull();

    await targetHost.harness.behavior.callRpc(
      "slackImport.claimIdentity",
      {
        slackTeamId: targetPrescan.summary.slackTeamId,
        slackUserId: "U_OWNER",
        targetUserId: OWNER.userId,
      },
      { experimental_callerUser: OWNER },
    );

    const targetBoot = (await targetHost.harness.behavior.callRpc(
      "bootstrap",
      {},
      { experimental_callerUser: OWNER },
    )) as {
      channels: Array<{
        id: string;
        kind: string;
        name: string | null;
        isGroupDm?: boolean;
        pinnedCount?: number;
        bookmarks?: Array<{ title: string }>;
      }>;
      archivedChannels?: Array<{ name: string | null }>;
      userGroups?: Array<{ handle: string }>;
      customEmojis?: Array<{ name: string }>;
    };

    expect(targetBoot.archivedChannels?.map((c) => c.name)).toContain(
      "legacy-2023",
    );
    expect(targetBoot.userGroups?.map((g) => g.handle)).toContain("ops");
    expect(targetBoot.customEmojis?.map((e) => e.name)).toContain("shipit");
    expect(
      targetBoot.channels.some((c) => c.kind === "dm" && c.isGroupDm === true),
    ).toBe(true);

    const targetGeneral = targetBoot.channels.find((c) => c.name === "general");

    expect(targetGeneral?.pinnedCount).toBe(3);
    expect(targetGeneral?.bookmarks?.map((b) => b.title)).toContain("Handbook");

    const targetGeneralMsgs = (await targetHost.harness.behavior.callRpc(
      "messages.list",
      { channelId: targetGeneral?.id ?? "", limit: 50 },
      { experimental_callerUser: OWNER },
    )) as {
      messages: Array<{ body: string; attachments: Array<{ fileName: string }> }>;
    };

    expect(
      targetGeneralMsgs.messages.some((m) =>
        m.body.includes("Pinned @ops launch :shipit:"),
      ),
    ).toBe(true);
    expect(
      targetGeneralMsgs.messages.some((m) =>
        m.attachments.some((a) => a.fileName === "notes.txt"),
      ),
    ).toBe(true);

    const targetEmojis = (await targetHost.harness.behavior.callRpc(
      "emojis.list",
      {},
      { experimental_callerUser: OWNER },
    )) as { emojis: Array<{ name: string }> };

    expect(targetEmojis.emojis.map((e) => e.name)).toContain("shipit");

    const emojiHttpRes = await targetHost.harness.behavior.fetchHttp(
      "GET",
      "/custom-emoji?name=shipit",
      {},
      { experimental_callerUser: OWNER },
    );

    expect(emojiHttpRes.status).toBe(200);
    expect(emojiHttpRes.headers.get("content-type")).toBe("image/png");

    await targetHost.harness.behavior.callRpc(
      "emojis.delete",
      { name: "shipit" },
      { experimental_callerUser: OWNER },
    );

    const emojisAfterDelete = (await targetHost.harness.behavior.callRpc(
      "emojis.list",
      {},
      { experimental_callerUser: OWNER },
    )) as { emojis: Array<{ name: string }> };

    expect(emojisAfterDelete.emojis.map((e) => e.name)).not.toContain(
      "shipit",
    );
  });
});
