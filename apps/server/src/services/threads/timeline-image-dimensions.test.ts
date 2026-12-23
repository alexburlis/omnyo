import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { projectAttachments } from "@omnyo/db";
import type { TimelineRow } from "@omnyo/server-contract";
import { storeAttachment } from "../projects/attachments.js";
import { createTestAppHarness } from "../../../test/helpers/test-app.js";
import { seedThreadFixture } from "../../../test/helpers/seed.js";
import { resolveTimelineImageDimensions } from "./timeline-image-dimensions.js";

function crc32(buf: Buffer): number {
  let c = 0xffffffff;

  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;

    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }

  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);

  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makePng(width: number, height: number): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));

  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(10);
  buf.write("GIF89a", 0, "ascii");
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);

  return buf;
}

function makeWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);

  return buf;
}

function makeJpegWithExifOrientation(
  width: number,
  height: number,
  orientation: number,
): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(0x002a, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  const exifPayload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(exifPayload.length + 2, 0);

  const sof = Buffer.alloc(11);
  sof.writeUInt16BE(11, 0);
  sof[2] = 8;
  sof.writeUInt16BE(height, 3);
  sof.writeUInt16BE(width, 5);
  sof[7] = 1;

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe1]),
    app1Len,
    exifPayload,
    Buffer.from([0xff, 0xc0]),
    sof,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function assistantRow(id: string, threadId: string, text: string): TimelineRow {
  return {
    id,
    threadId,
    turnId: "turn-1",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
    kind: "conversation",
    role: "assistant",
    messageSeq: 1,
    text,
    attachments: null,
    turnRequest: null,
    turnGit: null,
  };
}

describe("resolveTimelineImageDimensions", () => {
  it("resolves PNG, GIF, WebP, and rotated JPEG dimensions for attachments and thread storage", async () => {
    const harness = await createTestAppHarness();

    try {
      const { project, thread } = seedThreadFixture(harness);

      const png = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        project.id,
        new File([new Uint8Array(makePng(640, 420))], "shot.png", {
          type: "image/png",
        }),
      );

      const gif = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        project.id,
        new File([new Uint8Array(makeGif(320, 200))], "anim.gif", {
          type: "image/gif",
        }),
      );

      const webp = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        project.id,
        new File([new Uint8Array(makeWebpVp8x(800, 600))], "card.webp", {
          type: "image/webp",
        }),
      );

      const jpeg = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        project.id,
        new File(
          [new Uint8Array(makeJpegWithExifOrientation(1200, 800, 6))],
          "rot.jpg",
          {
            type: "image/jpeg",
          },
        ),
      );

      const storageDir = join(
        harness.config.dataDir,
        "thread-storage",
        thread.id,
      );

      await mkdir(storageDir, { recursive: true });
      await writeFile(join(storageDir, "diagram.png"), makePng(500, 250));

      const pngUrl = `/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(png.path)}&thumbnailWidth=640&thumbnailMode=fast`;
      const gifUrl = `/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(gif.path)}`;
      const webpUrl = `/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(webp.path)}`;
      const jpegUrl = `/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(jpeg.path)}`;
      const storageUrl = `/api/v1/threads/${thread.id}/thread-storage/files/diagram.png`;

      const dims = await resolveTimelineImageDimensions({
        db: harness.db,
        dataDir: harness.config.dataDir,
        thread,
        rows: [
          assistantRow(
            "r1",
            thread.id,
            `![png](${pngUrl}) ![gif](${gifUrl}) ![webp](${webpUrl}) ![jpg](${jpegUrl}) ![st](${storageUrl})`,
          ),
        ],
      });

      expect(dims).toEqual({
        [`/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(png.path)}`]:
          { width: 640, height: 420 },
        [gifUrl]: { width: 320, height: 200 },
        [webpUrl]: { width: 800, height: 600 },
        [jpegUrl]: { width: 800, height: 1200 },
        [storageUrl]: { width: 500, height: 250 },
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("ignores cross-project URLs, path traversals, deleted attachments, and missing files", async () => {
    const harness = await createTestAppHarness();

    try {
      const { project, thread } = seedThreadFixture(harness);

      const deleted = await storeAttachment(
        harness.db,
        harness.config.dataDir,
        project.id,
        new File([new Uint8Array(makePng(100, 100))], "gone.png", {
          type: "image/png",
        }),
      );

      harness.db
        .update(projectAttachments)
        .set({ deletionClaimedAt: Date.now() })
        .where(eq(projectAttachments.storedPath, deleted.path))
        .run();

      const dims = await resolveTimelineImageDimensions({
        db: harness.db,
        dataDir: harness.config.dataDir,
        thread,
        rows: [
          assistantRow(
            "r1",
            thread.id,
            [
              `![cross](/api/v1/projects/other-proj/attachments/content?path=a.png)`,
              `![trav1](/api/v1/projects/${project.id}/attachments/content?path=..%2Fsecret.png)`,
              `![trav2](/api/v1/threads/${thread.id}/thread-storage/files/..%2F..%2Fsecret.png)`,
              `![otherThread](/api/v1/threads/other-thread/thread-storage/files/a.png)`,
              `![deleted](/api/v1/projects/${project.id}/attachments/content?path=${encodeURIComponent(deleted.path)})`,
              `![missing](/api/v1/projects/${project.id}/attachments/content?path=missing.png)`,
            ].join("\n"),
          ),
        ],
      });

      expect(dims).toBeUndefined();
    } finally {
      await harness.cleanup();
    }
  });
});
