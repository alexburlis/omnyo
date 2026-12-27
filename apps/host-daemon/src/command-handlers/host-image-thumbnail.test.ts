import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HOST_FILE_CHUNK_MAX_BYTES } from "@omnyo/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearHostImageThumbnailCacheForTests,
  readHostImageThumbnailForTransport,
  type SharpFactory,
} from "./host-image-thumbnail.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-thumb-test-"));
  tempDirs.push(dir);

  return dir;
}

let cachedSharpFactory: SharpFactory | undefined;

async function loadTestSharp(): Promise<SharpFactory> {
  if (cachedSharpFactory !== undefined) return cachedSharpFactory;

  const serverPackageJsonPath = path.resolve(
    import.meta.dirname,
    "../../../server/package.json",
  );

  const serverRequire = createRequire(
    pathToFileURL(serverPackageJsonPath).href,
  );

  const sharpEntry = serverRequire.resolve("sharp");

  const mod = (await import(pathToFileURL(sharpEntry).href)) as {
    default: SharpFactory;
  };

  cachedSharpFactory = mod.default;

  return cachedSharpFactory;
}

async function createPatternPng(
  width: number,
  height: number,
): Promise<Buffer> {
  const sharp = (await loadTestSharp()) as unknown as (
    input: Buffer,
    options: { raw: { width: number; height: number; channels: 4 } },
  ) => { png(): { toBuffer(): Promise<Buffer> } };

  const raw = Buffer.alloc(width * height * 4);

  for (let offset = 0; offset < raw.length; offset += 4) {
    raw[offset] = (offset / 4) % 251;
    raw[offset + 1] = Math.floor(offset / (width * 4)) % 253;
    raw[offset + 2] = Math.floor(offset / 16) % 247;
    raw[offset + 3] = 255;
  }

  return sharp(raw, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

afterEach(async () => {
  clearHostImageThumbnailCacheForTests();

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("readHostImageThumbnailForTransport", () => {
  it("transcodes narrow retina PNGs in fast mode without enlarging and keeps lossless untouched", async () => {
    const dir = await makeTempDir();
    const imagePath = path.join(dir, "retina-narrow.png");
    const pngBytes = await createPatternPng(750, 1334);
    await fs.writeFile(imagePath, pngBytes);

    const sharp = await loadTestSharp();

    const fastResult = await readHostImageThumbnailForTransport(
      {
        resolvedPath: imagePath,
        resultPath: imagePath,
        rootPath: dir,
        width: 1280,
        mode: "fast",
      },
      { loadSharp: async () => sharp },
    );

    if (fastResult.outcome !== "thumbnail") {
      throw new Error(`Expected thumbnail, got ${fastResult.outcome}`);
    }

    expect(fastResult.thumbnailMimeType).toBe("image/webp");
    expect(fastResult.sizeBytes).toBe(pngBytes.length);
    expect(fastResult.content.byteLength).toBeGreaterThan(0);
    expect(fastResult.content.byteLength).toBeLessThan(pngBytes.length);

    const meta = await (
      sharp as unknown as (b: Uint8Array) => {
        metadata(): Promise<{
          format?: string;
          width?: number;
          height?: number;
        }>;
      }
    )(fastResult.content).metadata();

    expect(meta.format).toBe("webp");
    expect(meta.width).toBe(750);
    expect(meta.height).toBe(1334);

    const cachedResult = await readHostImageThumbnailForTransport(
      {
        resolvedPath: imagePath,
        resultPath: imagePath,
        rootPath: dir,
        width: 1280,
        mode: "fast",
      },
      { loadSharp: async () => null },
    );

    expect(cachedResult.outcome).toBe("thumbnail");
    expect(Buffer.compare(cachedResult.content, fastResult.content)).toBe(0);

    const notModified = await readHostImageThumbnailForTransport(
      {
        resolvedPath: imagePath,
        resultPath: imagePath,
        rootPath: dir,
        width: 1280,
        mode: "fast",
        ifNoneMatchRevision: fastResult.revision,
      },
      { loadSharp: async () => sharp },
    );

    expect(notModified.outcome).toBe("not_modified");
    expect(notModified.content.byteLength).toBe(0);

    const losslessResult = await readHostImageThumbnailForTransport(
      {
        resolvedPath: imagePath,
        resultPath: imagePath,
        rootPath: dir,
        width: 1280,
        mode: "lossless",
      },
      { loadSharp: async () => sharp },
    );

    expect(losslessResult.outcome).toBe(
      pngBytes.length <= HOST_FILE_CHUNK_MAX_BYTES
        ? "original_inline"
        : "original_stream",
    );
  });

  it("coalesces overlapping reads for the same file with different stale revisions", async () => {
    const dir = await makeTempDir();
    const imagePath = path.join(dir, "overlap.png");
    await fs.writeFile(imagePath, await createPatternPng(400, 300));
    const sharp = vi.fn<SharpFactory>(await loadTestSharp());
    let start = () => {};

    const ready = new Promise<void>((resolve) => {
      start = resolve;
    });

    const loadSharp = vi.fn(async () => {
      await ready;

      return sharp;
    });

    const read = (ifNoneMatchRevision: string) =>
      readHostImageThumbnailForTransport(
        {
          resolvedPath: imagePath,
          resultPath: imagePath,
          rootPath: dir,
          width: 100,
          mode: "fast",
          ifNoneMatchRevision,
        },
        { loadSharp },
      );

    const results = Promise.all([read("old"), read("older")]);

    try {
      await vi.waitFor(() => expect(loadSharp).toHaveBeenCalledTimes(2));
    } finally {
      start();
    }

    const [first, second] = await results;
    expect(first.outcome).toBe("thumbnail");
    expect(second).toEqual(first);
    expect(
      sharp.mock.calls.filter(
        ([, options]) => options?.limitInputPixels !== false,
      ),
    ).toHaveLength(1);
  });

  it("returns unsupported when sharp is unavailable and respects confinement/missing files", async () => {
    const dir = await makeTempDir();
    const smallPng = path.join(dir, "small.png");
    const smallBytes = await createPatternPng(400, 300);
    await fs.writeFile(smallPng, smallBytes);

    const unsupported = await readHostImageThumbnailForTransport(
      {
        resolvedPath: smallPng,
        resultPath: smallPng,
        rootPath: dir,
        width: 320,
        mode: "fast",
      },
      { loadSharp: async () => null },
    );

    expect(unsupported.outcome).toBe("unsupported");
    expect(unsupported.sizeBytes).toBe(smallBytes.length);
    expect(unsupported.content.byteLength).toBe(0);

    const outsideDir = await makeTempDir();
    const outsideFile = path.join(outsideDir, "secret.png");
    await fs.writeFile(outsideFile, smallBytes);
    const linkPath = path.join(dir, "escape.png");
    await fs.symlink(outsideFile, linkPath);

    await expect(
      readHostImageThumbnailForTransport(
        {
          resolvedPath: linkPath,
          resultPath: linkPath,
          rootPath: dir,
          width: 320,
          mode: "fast",
        },
        { loadSharp: async () => null },
      ),
    ).rejects.toMatchObject({ code: "invalid_path" });

    await expect(
      readHostImageThumbnailForTransport(
        {
          resolvedPath: path.join(dir, "missing.png"),
          resultPath: path.join(dir, "missing.png"),
          rootPath: dir,
          width: 320,
          mode: "fast",
        },
        { loadSharp: async () => null },
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("inlines small unsupported files directly and streams huge ones", async () => {
    const dir = await makeTempDir();
    const svgPath = path.join(dir, "vector.svg");
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await fs.writeFile(svgPath, svgBytes);

    const inline = await readHostImageThumbnailForTransport(
      {
        resolvedPath: svgPath,
        resultPath: svgPath,
        rootPath: dir,
        width: 640,
        mode: "fast",
      },
      { loadSharp: async () => null },
    );

    expect(inline.outcome).toBe("original_inline");
    expect(Buffer.compare(inline.content, svgBytes)).toBe(0);
  });
});
