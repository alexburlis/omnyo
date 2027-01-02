import { execFile } from "node:child_process";
import { brotliDecompress, gunzip } from "node:zlib";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";

const execFileAsync = promisify(execFile);

const decompressBrotli = promisify(brotliDecompress);

const decompressGzip = promisify(gunzip);

const scriptPath = resolve(
  import.meta.dirname,
  "../../../scripts/precompress-app-dist.mjs",
);

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;

    return false;
  }
}

async function makeDist() {
  const dir = await mkdtemp(resolve(tmpdir(), "omnyo-precompress-test-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));

  return dir;
}

describe("app asset precompression", () => {
  it("writes valid Brotli and gzip sidecars only for eligible assets", async () => {
    const distDir = await makeDist();

    const compressibleBody = Buffer.from(
      "compressible omnyo asset\n".repeat(400),
    );

    const assetPath = resolve(distDir, "app.js");
    const documentPath = resolve(distDir, "index.html");
    const smallPath = resolve(distDir, "small.js");
    const binaryPath = resolve(distDir, "image.png");
    await Promise.all([
      writeFile(assetPath, compressibleBody),
      writeFile(documentPath, compressibleBody),
      writeFile(smallPath, "small"),
      writeFile(binaryPath, compressibleBody),
    ]);

    const { stdout } = await execFileAsync(process.execPath, [
      scriptPath,
      distDir,
    ]);

    expect(stdout).toContain("precompressed 2 files (2 br, 2 gzip)");
    await expect(
      decompressBrotli(await readFile(`${assetPath}.br`)),
    ).resolves.toEqual(compressibleBody);
    await expect(
      decompressGzip(await readFile(`${assetPath}.gz`)),
    ).resolves.toEqual(compressibleBody);
    await expect(
      decompressBrotli(await readFile(`${documentPath}.br`)),
    ).resolves.toEqual(compressibleBody);
    await expect(pathExists(`${smallPath}.br`)).resolves.toBe(false);
    await expect(pathExists(`${binaryPath}.br`)).resolves.toBe(false);
  });
  it.each([1, 6])(
    "drops outdated variants on repeat runs with %i files",
    async (count) => {
      const dir = await makeDist();

      const files = Array.from({ length: count }, (_, i) =>
        resolve(dir, "app-" + i + ".js"),
      );

      const run = () => execFileAsync(process.execPath, [scriptPath, dir]);
      const unrelated = resolve(dir, "image.png.gz");
      await writeFile(unrelated, "unrelated");
      await Promise.all(
        files.map((file, i) =>
          writeFile(file, "source" + i + "x".repeat(4000)),
        ),
      );

      for (let i = 0; i < 2; i++) {
        const { stdout } = await run();
        expect(stdout).toContain(`precompressed ${count} files`);

        for (const file of files) {
          const original = await readFile(file);
          expect(await decompressBrotli(await readFile(file + ".br"))).toEqual(
            original,
          );
          expect(await decompressGzip(await readFile(file + ".gz"))).toEqual(
            original,
          );
          expect(await pathExists(file + ".br.gz")).toBe(false);
        }
      }

      await Promise.all(files.map((file) => writeFile(file, "short")));
      await run();

      for (const file of files) {
        expect(await pathExists(file + ".br")).toBe(false);
        expect(await pathExists(file + ".gz")).toBe(false);
      }

      expect(await readFile(unrelated, "utf8")).toBe("unrelated");
    },
  );
});
