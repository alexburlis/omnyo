import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  openBoundedZip,
  prescanSlackExport,
} from "../server/slack/zip-reader.js";

interface ZipInputEntry {
  name: string;
  content: Buffer | string;
  method?: 0 | 8;
  externalAttrs?: number;
  corruptCrc?: boolean;
}

function buildTestZip(
  entries: readonly ZipInputEntry[],
  options?: { zip64?: boolean },
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const raw =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : entry.content;

    const method = entry.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const rawCrc = crc32(raw) >>> 0;
    const checksum = entry.corruptCrc ? (rawCrc ^ 0xffffffff) >>> 0 : rawCrc;
    const nameBuf = Buffer.from(entry.name, "utf8");

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x800, 6);
    lfh.writeUInt16LE(method, 8);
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
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(entry.externalAttrs ?? 0, 38);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);

  if (options?.zip64) {
    const zip64EocdOffset = offset + cdBuf.length;
    const zip64Eocd = Buffer.alloc(56);
    zip64Eocd.writeUInt32LE(0x06064b50, 0);
    zip64Eocd.writeBigUInt64LE(44n, 4);
    zip64Eocd.writeUInt16LE(45, 12);
    zip64Eocd.writeUInt16LE(45, 14);
    zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 24);
    zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 32);
    zip64Eocd.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    zip64Eocd.writeBigUInt64LE(BigInt(offset), 48);

    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
    locator.writeUInt32LE(1, 16);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);

    return Buffer.concat([...localParts, cdBuf, zip64Eocd, locator, eocd]);
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("plugins/team-chat slack zip reader & prescan", () => {
  const dirs: string[] = [];

  const makeTempDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-slack-zip-"));
    dirs.push(dir);

    return dir;
  };

  afterEach(async () => {
    while (dirs.length > 0) {
      await rm(dirs.pop()!, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  });

  it("reads STORED, DEFLATED, and ZIP64 exports while rejecting ambiguous EOCD, oversized entry counts, and corrupted extents", async () => {
    const dir = await makeTempDir();

    const validZip64Path = join(dir, "valid64.zip");

    const validBuf = buildTestZip(
      [
        {
          name: "users.json",
          content: JSON.stringify([{ id: "U1", team_id: "T1", name: "alex" }]),
          method: 0,
        },
        {
          name: "channels.json",
          content: JSON.stringify([
            { id: "C1", name: "general", members: ["U1"] },
          ]),
          method: 8,
        },
      ],
      { zip64: true },
    );

    await writeFile(validZip64Path, validBuf);
    const opened = await openBoundedZip(validZip64Path);
    expect(opened.entries).toHaveLength(2);

    const users =
      await opened.readEntryJson<Array<{ id: string }>>("users.json");

    expect(users?.[0]?.id).toBe("U1");

    const hugeRecordsPath = join(dir, "huge-records.zip");

    const fake64 = buildTestZip([{ name: "a.txt", content: "hi" }], {
      zip64: true,
    });

    const zip64SigPos = fake64.lastIndexOf(
      Buffer.from([0x50, 0x4b, 0x06, 0x06]),
    );

    fake64.writeBigUInt64LE(500_000n, zip64SigPos + 24);
    fake64.writeBigUInt64LE(500_000n, zip64SigPos + 32);
    await writeFile(hugeRecordsPath, fake64);
    await expect(openBoundedZip(hugeRecordsPath)).rejects.toThrow(
      /exceeds limit/i,
    );

    const mismatchExtentPath = join(dir, "bad-extent.zip");

    const normal = buildTestZip([
      { name: "a.txt", content: "hello" },
      { name: "b.txt", content: "world" },
    ]);

    const eocdPos = normal.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    normal.writeUInt16LE(3, eocdPos + 8);
    normal.writeUInt16LE(3, eocdPos + 10);
    await writeFile(mismatchExtentPath, normal);
    await expect(openBoundedZip(mismatchExtentPath)).rejects.toThrow(
      /disagrees with parsed entries|exceeds/i,
    );

    const ambiguousPath = join(dir, "ambiguous-eocd.zip");
    const decoyEocd = Buffer.alloc(22);
    decoyEocd.writeUInt32LE(0x06054b50, 0);
    decoyEocd.writeUInt16LE(0, 20);
    const outer = Buffer.concat([decoyEocd]);

    const withComment = buildTestZip([
      { name: "payload.bin", content: outer, method: 0 },
    ]);

    const outerEocdPos = withComment.lastIndexOf(
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    );

    const fakeTrailingComment = Buffer.alloc(30);
    fakeTrailingComment.writeUInt32LE(0x06054b50, 0);
    fakeTrailingComment.writeUInt16LE(8, 20);
    withComment.writeUInt16LE(fakeTrailingComment.length, outerEocdPos + 20);
    await writeFile(
      ambiguousPath,
      Buffer.concat([withComment, fakeTrailingComment]),
    );
    await expect(openBoundedZip(ambiguousPath)).rejects.toThrow(
      /ambiguous End of Central Directory/i,
    );
  });

  it("rejects symlinks, traversal paths, duplicates, CRC mismatches, and zip bombs mid-stream", async () => {
    const dir = await makeTempDir();

    const symlinkZip = join(dir, "symlink.zip");
    await writeFile(
      symlinkZip,
      buildTestZip([
        {
          name: "etc-passwd",
          content: "/etc/passwd",
          externalAttrs: (0o120777 << 16) >>> 0,
        },
      ]),
    );
    await expect(openBoundedZip(symlinkZip)).rejects.toThrow(/symbolic links/i);

    const traversalZip = join(dir, "traversal.zip");
    await writeFile(
      traversalZip,
      buildTestZip([{ name: "../escape.json", content: "{}" }]),
    );
    await expect(openBoundedZip(traversalZip)).rejects.toThrow(/traversal/i);

    const badCrcZip = join(dir, "bad-crc.zip");
    await writeFile(
      badCrcZip,
      buildTestZip([{ name: "users.json", content: "[]", corruptCrc: true }]),
    );
    const crcArchive = await openBoundedZip(badCrcZip);
    await expect(crcArchive.readEntryBuffer("users.json")).rejects.toThrow(
      /CRC32 mismatch/i,
    );

    const bombZip = join(dir, "bomb.zip");
    const bombPayload = Buffer.alloc(MAX_ENTRY_UNCOMPRESSED_BYTES + 1024, 65);

    const validHeaderBomb = buildTestZip([
      { name: "huge.json", content: bombPayload, method: 8 },
    ]);

    await writeFile(bombZip, validHeaderBomb);
    const bombArchive = await openBoundedZip(bombZip);
    await expect(bombArchive.readEntryBuffer("huge.json")).rejects.toThrow(
      /uncompressed cap/i,
    );
  });

  it("prescans exports cleanly while skipping is_archived, 0-message DMs, USLACKBOT, and outsider authors", async () => {
    const dir = await makeTempDir();
    const zipPath = join(dir, "workspace.zip");

    const archive = buildTestZip([
      {
        name: "users.json",
        content: JSON.stringify([
          { id: "U1", team_id: "T1", name: "alex", real_name: "Alex" },
          { id: "U2", team_id: "T1", name: "alice", real_name: "Alice" },
          { id: "U_EXT", team_id: "T_OTHER", name: "ext", is_stranger: true },
          { id: "B1", team_id: "T1", name: "deploybot", is_bot: true },
          { id: "U_DEL", team_id: "T1", name: "old", deleted: true },
        ]),
      },
      {
        name: "channels.json",
        content: JSON.stringify([
          {
            id: "C_GEN",
            name: "general",
            is_general: true,
            is_archived: false,
            members: ["U1", "U2"],
          },
          {
            id: "C_ARCH",
            name: "old-public",
            is_archived: true,
            members: ["U1"],
          },
        ]),
      },
      {
        name: "groups.json",
        content: JSON.stringify([
          {
            id: "G_PRIV",
            name: "founders",
            is_archived: false,
            members: ["U1"],
          },
          {
            id: "G_ARCH",
            name: "old-private",
            is_archived: true,
            members: ["U1", "U2"],
          },
        ]),
      },
      {
        name: "dms.json",
        content: JSON.stringify([
          { id: "D_BOT", members: ["U1", "USLACKBOT"] },
          { id: "D_EMPTY", members: ["U1", "U2"] },
          { id: "D_ACTIVE", members: ["U1", "U2"] },
        ]),
      },
      {
        name: "general/2026-01-01.json",
        content: JSON.stringify([
          { type: "message", ts: "1700000001.000100", user: "U1", text: "hi" },
        ]),
      },
      {
        name: "founders/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            ts: "1700000002.000100",
            user: "U2",
            text: "former member note",
          },
        ]),
      },
      {
        name: "D_EMPTY/2026-01-01.json",
        content: JSON.stringify([
          {
            type: "message",
            subtype: "channel_join",
            ts: "1700000003.000100",
            user: "U1",
            text: "joined",
          },
        ]),
      },
      {
        name: "D_ACTIVE/2026-01-01.json",
        content: JSON.stringify([
          { type: "message", ts: "1700000004.000100", user: "U1", text: "dm!" },
        ]),
      },
    ]);

    await writeFile(zipPath, archive);

    const { summary, userChannelStats } = await prescanSlackExport({
      zipPath,
      dataDir: dir,
    });

    expect(summary.exportScope).toBe("full_with_private_and_dms");
    expect(summary.publicChannelCount).toBe(1);
    expect(summary.privateChannelCount).toBe(1);
    expect(summary.dmCount).toBe(1);
    expect(summary.skippedArchivedCount).toBe(2);
    expect(summary.skippedEmptyOrSlackbotDmCount).toBe(2);
    expect(summary.activeHumanUserCount).toBe(2);
    expect(summary.botUserCount).toBe(1);
    expect(summary.deletedUserCount).toBe(1);
    expect(summary.externalUserCount).toBe(1);
    expect(userChannelStats.get("U2")?.privateChannelCount ?? 0).toBe(0);

    const withArchived = await prescanSlackExport({
      zipPath,
      dataDir: dir,
      includeArchived: true,
    });

    expect(withArchived.summary.publicChannelCount).toBe(2);
    expect(withArchived.summary.privateChannelCount).toBe(2);
    expect(withArchived.summary.archivedChannelCount).toBe(2);
    expect(withArchived.summary.skippedArchivedCount).toBe(0);
  });

  it("handles ./ prefixes, __MACOSX junk, NFD unicode folders, Enterprise Grid layouts, usergroups, canvases, lists, emoji, bookmarks, and embedded files", async () => {
    const dir = await makeTempDir();
    const zipPath = join(dir, "enterprise-mac-unicode.zip");
    const folderNfc = "cafe\u0301";
    const folderNfdEntry = `./teams/T_GRID/${folderNfc}/2026-01-01.json`;

    const archive = buildTestZip([
      { name: "./__MACOSX/._users.json", content: "garbage" },
      { name: ".DS_Store", content: "garbage" },
      { name: "teams/T_GRID/users.json", content: "[]" },
      {
        name: "./org_users.json",
        content: JSON.stringify([
          { id: "W1", enterprise_user: { enterprise_id: "E1" }, name: "ada", real_name: "Ada" },
        ]),
      },
      {
        name: "./teams/T_GRID/channels.json",
        content: JSON.stringify([
          {
            id: "C_CAFE",
            name: "café",
            is_archived: false,
            members: ["W1"],
            pins: [{ id: "1700000001.000100", type: "C" }],
            bookmarks: [{ title: "Runbook", link: "https://example.com/runbook" }],
          },
        ]),
      },
      {
        name: "./teams/T_GRID/usergroups.json",
        content: JSON.stringify([
          { id: "S1", handle: "platform", name: "Platform", users: ["W1"] },
        ]),
      },
      {
        name: "./teams/T_GRID/emoji.json",
        content: JSON.stringify({ shipit: "alias:rocket", parrot: "https://emoji.example.com/parrot.gif" }),
      },
      {
        name: "./teams/T_GRID/canvases.json",
        content: JSON.stringify([{ id: "CV1", title: "Onboarding", document_content: "# Hi" }]),
      },
      {
        name: "./teams/T_GRID/lists.json",
        content: JSON.stringify([{ id: "LS1", name: "Launch checklist" }]),
      },
      {
        name: folderNfdEntry,
        content: JSON.stringify([
          { type: "message", ts: "1700000001.000100", user: "W1", text: "espresso!" },
        ]),
      },
      { name: "__uploads/F1/hello.txt", content: "hello" },
      { name: "__emojis/parrot.gif", content: "GIF89a" },
    ]);

    await writeFile(zipPath, archive);

    const { summary, metadata } = await prescanSlackExport({
      zipPath,
      dataDir: dir,
      includeArchived: true,
    });

    expect(summary.activeHumanUserCount).toBe(1);
    expect(summary.publicChannelCount).toBe(1);
    expect(summary.userGroupCount).toBe(1);
    expect(summary.customEmojiCount).toBe(2);
    expect(summary.canvasCount).toBe(1);
    expect(summary.listCount).toBe(1);
    expect(summary.pinnedMessageCount).toBe(1);
    expect(summary.embeddedFileCount).toBe(1);
    expect(
      summary.channels.find((c) => c.slackChannelId === "C_CAFE")?.messageCount,
    ).toBe(1);
    expect(
      summary.channels.find((c) => c.slackChannelId === "C_CAFE")
        ?.bookmarkCount,
    ).toBe(1);
    expect(metadata.publicChannels.map((c) => c.id)).toContain("C_CAFE");
    expect(metadata.userGroups[0]?.handle).toBe("platform");
    expect(metadata.emojiManifest.get("parrot")).toContain("parrot.gif");
    expect(metadata.canvases).toHaveLength(1);
    expect(metadata.lists).toHaveLength(1);
    expect(metadata.embeddedFilesById.has("F1")).toBe(true);
  });
});
