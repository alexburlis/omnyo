import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeDaemonWirePayload,
  encodeDaemonWirePayload,
  type HostDaemonOnlineRpcResult,
} from "@omnyo/host-daemon-contract";
import {
  CommandDispatchError,
  type CommandOf,
  isExpectedCommandDispatchError,
} from "../command-dispatch-support.js";
import {
  browseHostDirectory,
  listHostFiles,
  readHostFile,
  readHostFileChunk,
  readHostRelativeFile,
} from "./host-files.js";
import { closeCachedChunkHandles } from "./file-read.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
}

async function runGit(
  args: readonly string[],
  options: { cwd: string },
): Promise<string> {
  const result = await execFileAsync("git", [...args], { cwd: options.cwd });

  return result.stdout;
}

async function initRepo(): Promise<string> {
  const repoPath = await makeTempDir("omnyo-host-files-test-");
  await runGit(["init", "-b", "main"], { cwd: repoPath });
  await runGit(["config", "user.name", "Omnyo Tests"], { cwd: repoPath });
  await runGit(["config", "user.email", "omnyo@example.com"], {
    cwd: repoPath,
  });

  return repoPath;
}

async function captureReadHostFileError(
  command: CommandOf<"host.read_file">,
): Promise<unknown> {
  try {
    await readHostFile(command);
  } catch (error) {
    return error;
  }

  throw new Error("Expected readHostFile to fail");
}

async function captureReadHostRelativeFileError(
  command: CommandOf<"host.read_file_relative">,
): Promise<unknown> {
  try {
    await readHostRelativeFile(command);
  } catch (error) {
    return error;
  }

  throw new Error("Expected readHostRelativeFile to fail");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("readHostFile (no ref — disk read)", () => {
  it("reads explicit file contents from disk without a rootPath", async () => {
    const repoPath = await initRepo();
    const filePath = path.join(repoPath, "host-notes.md");
    await fs.writeFile(filePath, "host notes", "utf8");

    const result = await readHostFile({
      type: "host.read_file",
      path: filePath,
    });

    expect(result.path).toBe(filePath);
    expect(result.content).toBe("host notes");
    expect(result.contentEncoding).toBe("utf8");
    expect(result.sizeBytes).toBe(10);
  });

  it("reads file contents from disk", async () => {
    const repoPath = await initRepo();
    const filePath = path.join(repoPath, "hello.txt");
    await fs.writeFile(filePath, "hello world", "utf8");

    const result = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
    });

    expect(result.content).toBe("hello world");
    expect(result.contentEncoding).toBe("utf8");
    expect(result.sizeBytes).toBe(11);
  });

  it("omits unchanged file content from conditional reads", async () => {
    const repoPath = await initRepo();
    const filePath = path.join(repoPath, "large.png");
    const contents = Buffer.alloc(1024, "a");
    const sha256 = createHash("sha256").update(contents).digest("hex");
    await fs.writeFile(filePath, contents);

    const result = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
      ifNoneMatch: { kind: "sha256", values: [sha256] },
    });

    expect(result).toMatchObject({
      path: filePath,
      sha256,
      sizeBytes: contents.byteLength,
      notModified: true,
    });
    expect("content" in result).toBe(false);

    const changed = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
      ifNoneMatch: { kind: "sha256", values: ["0".repeat(64)] },
    });

    expect("content" in changed ? changed.content : undefined).toBe(
      contents.toString("base64"),
    );
  });

  it("sends only selected UTF-8 bytes or unchanged metadata in daemon frames", async () => {
    const rootPath = await makeTempDir("omnyo-file-read-wire-");
    const filePath = path.join(rootPath, "diagnostic.txt");
    const surroundingLines = "ordinary diagnostic data\n".repeat(10_000);
    const content = surroundingLines + "error 🚀\r\n\n" + surroundingLines;
    await fs.writeFile(filePath, content);
    const sha256 = createHash("sha256").update(content).digest("hex");

    const command = {
      type: "host.read_file",
      path: filePath,
      rootPath,
    } as const;

    const encode = (result: HostDaemonOnlineRpcResult<"host.read_file">) =>
      encodeDaemonWirePayload({
        type: "host-rpc.response",
        requestId: "read-file-wire",
        ok: true,
        commandType: "host.read_file",
        result,
      });

    const wireBytes = (frame: ReturnType<typeof encode>) =>
      typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;

    const full = encode(await readHostFile(command));

    const page = encode(
      await readHostFile({
        ...command,
        lineRange: { start: 10_001, end: 10_002 },
        ifNoneMatch: { kind: "sha256", values: ["0".repeat(64)] },
      }),
    );

    const unchanged = encode(
      await readHostFile({
        ...command,
        lineRange: { start: 10_001, end: 10_002 },
        ifNoneMatch: { kind: "sha256", values: [sha256] },
      }),
    );

    expect(decodeDaemonWirePayload(page)?.message).toMatchObject({
      result: {
        content: "error 🚀\r\n\n",
        sha256,
        sizeBytes: Buffer.byteLength(content),
        linePage: {
          omittedBefore: 10_000,
          omittedAfter: 10_000,
          totalLines: 20_002,
        },
      },
    });
    expect(decodeDaemonWirePayload(unchanged)?.message).toMatchObject({
      result: {
        notModified: true,
        sha256,
        sizeBytes: Buffer.byteLength(content),
      },
    });
    expect(JSON.parse(String(unchanged)).result).not.toHaveProperty("content");
    expect(wireBytes(page) * 100).toBeLessThan(wireBytes(full));
    expect(wireBytes(unchanged) * 100).toBeLessThan(wireBytes(full));
  });

  it("rejects a binary line range after evaluating an authorized digest", async () => {
    const rootPath = await makeTempDir("omnyo-file-read-binary-");
    const filePath = path.join(rootPath, "binary.txt");
    const bytes = Buffer.from([0x61, 0x0a, 0xff]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await fs.writeFile(filePath, bytes);

    const command = {
      type: "host.read_file",
      path: filePath,
      rootPath,
      lineRange: { start: 1, end: 1 },
    } as const;

    await expect(readHostFile(command)).rejects.toMatchObject({
      code: "file_not_utf8",
    });
    await expect(
      readHostFile({
        ...command,
        ifNoneMatch: { kind: "sha256", values: [sha256] },
      }),
    ).resolves.toMatchObject({ notModified: true, sha256 });
  });

  it("rejects relative paths", async () => {
    await expect(
      readHostFile({
        type: "host.read_file",
        path: "relative/file.txt",
        rootPath: "/tmp",
      }),
    ).rejects.toMatchObject({
      code: "invalid_path",
      message: "Path must be absolute",
    });
  });

  it("marks missing targets under an existing root as expected", async () => {
    const repoPath = await initRepo();
    const missingPath = path.join(repoPath, "notes.md");

    const thrown = await captureReadHostFileError({
      type: "host.read_file",
      path: missingPath,
      rootPath: repoPath,
    });

    expect(thrown).toBeInstanceOf(CommandDispatchError);
    expect(thrown).toMatchObject({
      code: "ENOENT",
      message: `Path does not exist: ${missingPath}`,
      name: "ExpectedCommandDispatchError",
    });
    expect(isExpectedCommandDispatchError(thrown)).toBe(true);
  });

  it("marks missing rootless targets as expected", async () => {
    const repoPath = await initRepo();
    const missingPath = path.join(repoPath, "HOST-NOTES.md");

    const thrown = await captureReadHostFileError({
      type: "host.read_file",
      path: missingPath,
    });

    expect(thrown).toMatchObject({
      code: "ENOENT",
      message: `Path does not exist: ${missingPath}`,
      name: "ExpectedCommandDispatchError",
    });
    expect(isExpectedCommandDispatchError(thrown)).toBe(true);
  });

  it("marks missing roots as expected", async () => {
    const parentPath = await makeTempDir("omnyo-host-files-missing-root-");
    const rootPath = path.join(parentPath, "missing-root");
    const missingPath = path.join(rootPath, "notes.md");

    const thrown = await captureReadHostFileError({
      type: "host.read_file",
      path: missingPath,
      rootPath,
    });

    expect(thrown).toMatchObject({
      code: "ENOENT",
      message: `Path does not exist: ${missingPath}`,
      name: "ExpectedCommandDispatchError",
    });
    expect(isExpectedCommandDispatchError(thrown)).toBe(true);
  });

  it("rechecks provenance when a previously listed skill is read", async () => {
    const rootPath = await makeTempDir("omnyo-skill-read-");
    await fs.writeFile(path.join(rootPath, "SKILL.md"), "Local");

    const command = {
      type: "host.read_file_relative",
      followRootSymlink: true,
      rootPath,
      path: "SKILL.md",
      dotfiles: "deny",
    } as const;

    await expect(readHostRelativeFile(command)).resolves.toMatchObject({
      content: "Local",
    });
    await fs.writeFile(path.join(rootPath, ".omnyo-registry-skill.json"), "{}");
    await expect(
      listHostFiles({
        type: "host.list_files",
        followRootSymlink: true,
        path: rootPath,
        limit: 200,
        includeHidden: false,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).resolves.toEqual({ files: [], truncated: false });
    await expect(readHostRelativeFile(command)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("marks missing relative read roots as expected", async () => {
    const parentPath = await makeTempDir("omnyo-host-files-relative-root-");
    const rootPath = path.join(parentPath, "STATUS");

    const thrown = await captureReadHostRelativeFileError({
      type: "host.read_file_relative",
      followRootSymlink: false,
      rootPath,
      path: "index.html",
      dotfiles: "deny",
    });

    expect(thrown).toMatchObject({
      code: "ENOENT",
      message: "Path does not exist: index.html",
      name: "ExpectedCommandDispatchError",
    });
    expect(isExpectedCommandDispatchError(thrown)).toBe(true);
  });

  it("blocks dotfile symlinks and oversized files on relative reads", async () => {
    const rootPath = await makeTempDir("omnyo-host-files-relative-hardening-");
    await fs.writeFile(path.join(rootPath, ".env"), "SECRET=1\n", "utf8");
    await fs.mkdir(path.join(rootPath, "public"), { recursive: true });
    await fs.symlink(
      path.join(rootPath, ".env"),
      path.join(rootPath, "public", "config.txt"),
    );

    const dotfileSymlinkError = await captureReadHostRelativeFileError({
      type: "host.read_file_relative",
      followRootSymlink: false,
      rootPath,
      path: "public/config.txt",
      dotfiles: "deny",
    });

    expect(dotfileSymlinkError).toMatchObject({ code: "ENOENT" });

    const largePath = path.join(rootPath, "huge.txt");
    const handle = await fs.open(largePath, "w");
    await handle.write(Buffer.from("x"), 0, 1, 101 * 1024 * 1024);
    await handle.close();

    const tooLargeError = await captureReadHostRelativeFileError({
      type: "host.read_file_relative",
      followRootSymlink: false,
      rootPath,
      path: "huge.txt",
      dotfiles: "deny",
    });

    expect(tooLargeError).toMatchObject({ code: "file_too_large" });

    if (process.platform !== "win32") {
      const fifo = path.join(rootPath, "pipe.txt");
      await execFileAsync("mkfifo", [fifo]);

      const fifoError = await captureReadHostRelativeFileError({
        type: "host.read_file_relative",
        followRootSymlink: false,
        rootPath,
        path: "pipe.txt",
        dotfiles: "deny",
      });

      expect(fifoError).toMatchObject({ code: "invalid_path" });
    }
  });

  it("rejects rootless directory paths", async () => {
    const repoPath = await initRepo();

    await expect(
      readHostFile({
        type: "host.read_file",
        path: repoPath,
      }),
    ).rejects.toMatchObject({
      code: "invalid_path",
      message: "Path is a directory, not a file",
    });
  });
});

describe("browseHostDirectory", () => {
  it("lists immediate children sorted directories-first, hiding noise", async () => {
    const root = await makeTempDir("omnyo-browse-");
    await fs.mkdir(path.join(root, "beta"));
    await fs.mkdir(path.join(root, "alpha"));
    await fs.mkdir(path.join(root, ".hidden"));
    await fs.mkdir(path.join(root, "node_modules"));
    await fs.writeFile(path.join(root, "readme.md"), "hi", "utf8");
    await fs.writeFile(path.join(root, "alpha", "deep.txt"), "x", "utf8");
    await fs.symlink(path.join(root, "alpha"), path.join(root, "link"));

    const realRoot = await fs.realpath(root);

    const result = await browseHostDirectory({
      type: "host.browse_directory",
      path: root,
    });

    expect(result.directory).toBe(realRoot);
    expect(result.parent).toBe(path.dirname(realRoot));
    expect(result.entries).toEqual([
      {
        kind: "directory",
        name: "alpha",
        path: path.join(realRoot, "alpha"),
      },
      { kind: "directory", name: "beta", path: path.join(realRoot, "beta") },
      { kind: "directory", name: "link", path: path.join(realRoot, "link") },
      {
        kind: "file",
        name: "readme.md",
        path: path.join(realRoot, "readme.md"),
      },
    ]);
  });

  it("defaults to the host home directory when no path is given", async () => {
    const result = await browseHostDirectory({
      type: "host.browse_directory",
    });

    expect(result.directory).toBe(await fs.realpath(os.homedir()));
  });

  it("rejects a relative path", async () => {
    await expect(
      browseHostDirectory({
        type: "host.browse_directory",
        path: "relative/dir",
      }),
    ).rejects.toBeInstanceOf(CommandDispatchError);
  });

  it("rejects a path that is not a directory", async () => {
    const root = await makeTempDir("omnyo-browse-file-");
    const filePath = path.join(root, "file.txt");
    await fs.writeFile(filePath, "x", "utf8");

    await expect(
      browseHostDirectory({
        type: "host.browse_directory",
        path: filePath,
      }),
    ).rejects.toMatchObject({
      code: "invalid_path",
      message: expect.stringContaining("is not a directory"),
    });
  });
});

describe("readHostFile (with ref — git history read)", () => {
  it("rejects ref reads without rootPath", async () => {
    const repoPath = await initRepo();

    await expect(
      readHostFile({
        type: "host.read_file",
        path: path.join(repoPath, "tracked.txt"),
        ref: "HEAD",
      }),
    ).rejects.toMatchObject({
      code: "invalid_path",
      message: "rootPath is required when ref is set",
    });
  });

  it("returns empty content when the file does not exist at the ref", async () => {
    const repoPath = await initRepo();
    await fs.writeFile(path.join(repoPath, "seed.txt"), "seed\n", "utf8");
    await runGit(["add", "seed.txt"], { cwd: repoPath });
    await runGit(["commit", "-m", "seed"], { cwd: repoPath });

    const result = await readHostFile({
      type: "host.read_file",
      path: path.join(repoPath, "missing.txt"),
      rootPath: repoPath,
      ref: "HEAD",
    });

    expect(result.content).toBe("");
    expect(result.sizeBytes).toBe(0);
  });

  it("rejects unsafe refs (path traversal)", async () => {
    const repoPath = await initRepo();
    await fs.writeFile(path.join(repoPath, "f.txt"), "x", "utf8");
    await runGit(["add", "."], { cwd: repoPath });
    await runGit(["commit", "-m", "init"], { cwd: repoPath });

    await expect(
      readHostFile({
        type: "host.read_file",
        path: path.join(repoPath, "f.txt"),
        rootPath: repoPath,
        ref: "HEAD/../foo",
      }),
    ).rejects.toBeInstanceOf(CommandDispatchError);
  });

  it("rejects refs with leading dash", async () => {
    const repoPath = await initRepo();
    await expect(
      readHostFile({
        type: "host.read_file",
        path: path.join(repoPath, "f.txt"),
        rootPath: repoPath,
        ref: "-rf",
      }),
    ).rejects.toBeInstanceOf(CommandDispatchError);
  });

  it("rejects paths outside rootPath", async () => {
    const repoPath = await initRepo();
    await fs.writeFile(path.join(repoPath, "seed.txt"), "x", "utf8");
    await runGit(["add", "."], { cwd: repoPath });
    await runGit(["commit", "-m", "init"], { cwd: repoPath });

    await expect(
      readHostFile({
        type: "host.read_file",
        path: "/etc/passwd",
        rootPath: repoPath,
        ref: "HEAD",
      }),
    ).rejects.toBeInstanceOf(CommandDispatchError);
  });

  it("reads at a commit SHA other than HEAD", async () => {
    const repoPath = await initRepo();
    const filePath = path.join(repoPath, "tracked.txt");
    await fs.writeFile(filePath, "first\n", "utf8");
    await runGit(["add", "."], { cwd: repoPath });
    await runGit(["commit", "-m", "first"], { cwd: repoPath });

    const firstSha = (
      await runGit(["rev-parse", "HEAD"], { cwd: repoPath })
    ).trim();

    await fs.writeFile(filePath, "second\n", "utf8");
    await runGit(["commit", "-am", "second"], { cwd: repoPath });

    const result = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
      ref: firstSha,
    });

    expect(result.content).toBe("first\n");
    expect(result.contentEncoding).toBe("utf8");
    expect(result.sizeBytes).toBe(6);
  });

  it("omits unchanged git-ref content from conditional reads", async () => {
    const repoPath = await initRepo();
    const filePath = path.join(repoPath, "tracked.bin");
    const contents = Buffer.from([0, 1, 2, 255]);
    const sha256 = createHash("sha256").update(contents).digest("hex");
    await fs.writeFile(filePath, contents);
    await runGit(["add", "."], { cwd: repoPath });
    await runGit(["commit", "-m", "init"], { cwd: repoPath });

    const result = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
      ref: "HEAD",
      ifNoneMatch: { kind: "sha256", values: [sha256] },
    });

    expect(result).toMatchObject({
      path: filePath,
      sha256,
      sizeBytes: contents.byteLength,
      notModified: true,
    });
    expect("content" in result).toBe(false);

    const changed = await readHostFile({
      type: "host.read_file",
      path: filePath,
      rootPath: repoPath,
      ref: "HEAD",
      ifNoneMatch: { kind: "sha256", values: ["0".repeat(64)] },
    });

    expect("content" in changed ? changed.content : undefined).toBe(
      contents.toString("base64"),
    );

    const missing = await readHostFile({
      type: "host.read_file",
      path: path.join(repoPath, "missing.bin"),
      rootPath: repoPath,
      ref: "HEAD",
      ifNoneMatch: { kind: "any" },
    });

    expect(missing).toMatchObject({ sizeBytes: 0, notModified: true });
    expect("content" in missing).toBe(false);
  });
});

describe("readHostFileChunk", () => {
  it("reads a tiny range beyond the whole-file size cap", async () => {
    const rootPath = await makeTempDir("omnyo-file-chunks-");
    const filePath = path.join(rootPath, "large.mp4");
    const offset = 32 * 1024 * 1024;
    const file = await fs.open(filePath, "w");
    await file.write(Buffer.from([0, 1, 2, 3]), 0, 4, offset);
    await file.close();

    const base = {
      type: "host.read_file_chunk" as const,
      path: filePath,
      rootPath,
      offset: 0,
      length: 0,
      revision: null,
    };

    const metadata = await readHostFileChunk(base);
    expect(metadata.content.byteLength).toBe(0);
    expect(metadata.sizeBytes).toBe(offset + 4);

    const chunk = await readHostFileChunk({
      ...base,
      offset: offset + 1,
      length: 2,
      revision: metadata.revision,
    });

    expect(Buffer.from(chunk.content)).toEqual(Buffer.from([1, 2]));
    expect(chunk.offset).toBe(offset + 1);
    expect(chunk.revision).toBe(metadata.revision);

    const eof = await readHostFileChunk({
      ...base,
      offset: offset + 3,
      length: 10,
      revision: metadata.revision,
    });

    expect(Buffer.from(eof.content)).toEqual(Buffer.from([3]));
    await expect(
      readHostFile({ type: "host.read_file", path: filePath, rootPath }),
    ).rejects.toThrow("exceeds");
  });

  it.each(["overwrite", "truncate", "replace"])(
    "rejects stale revisions after %s",
    async (change) => {
      const rootPath = await makeTempDir("omnyo-file-chunks-");
      const filePath = path.join(rootPath, "clip.mp4");
      await fs.writeFile(filePath, "original");

      const base = {
        type: "host.read_file_chunk" as const,
        path: filePath,
        rootPath,
        offset: 0,
        length: 0,
        revision: null,
      };

      const metadata = await readHostFileChunk(base);
      const before = await fs.stat(filePath);

      if (change === "replace") {
        await fs.writeFile(path.join(rootPath, "replacement"), "changed!");
        await fs.rename(path.join(rootPath, "replacement"), filePath);
      } else if (change === "truncate") {
        await fs.truncate(filePath, 2);
      } else {
        await fs.writeFile(filePath, "changed!");
        await fs.utimes(filePath, before.atime, before.mtime);
      }

      await expect(
        readHostFileChunk({ ...base, length: 2, revision: metadata.revision }),
      ).rejects.toMatchObject({ code: "file_changed" });
    },
  );

  it("confines reads and rejects non-regular files", async () => {
    const rootPath = await makeTempDir("omnyo-file-chunks-");
    const outside = await makeTempDir("omnyo-file-chunks-outside-");
    await fs.writeFile(path.join(outside, "secret"), "private");
    await fs.symlink(
      path.join(outside, "secret"),
      path.join(rootPath, "escape"),
    );

    const base = {
      type: "host.read_file_chunk" as const,
      rootPath,
      offset: 0,
      length: 1,
      revision: null,
    };

    await expect(
      readHostFileChunk({ ...base, path: path.join(rootPath, "escape") }),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      readHostFileChunk({ ...base, path: rootPath }),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      readHostFileChunk({ ...base, path: path.join(rootPath, "missing") }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readHostFileChunk({ ...base, path: "relative.mp4" }),
    ).rejects.toMatchObject({ code: "invalid_path" });

    if (process.platform !== "win32") {
      const fifo = path.join(rootPath, "fifo");
      await execFileAsync("mkfifo", [fifo]);
      await expect(
        readHostFileChunk({ ...base, path: fifo }),
      ).rejects.toMatchObject({ code: "invalid_path" });
    }
  });

  it("pools open file handles across concurrent chunks and cleans up cleanly", async () => {
    const rootPath = await makeTempDir("omnyo-file-chunks-pool-");
    const filePath = path.join(rootPath, "multi.bin");
    const payload = Buffer.alloc(1024);

    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }

    await fs.writeFile(filePath, payload);

    const meta = await readHostFileChunk({
      type: "host.read_file_chunk",
      path: filePath,
      rootPath,
      offset: 0,
      length: 0,
      revision: null,
    });

    const parts = await Promise.all([
      readHostFileChunk({
        type: "host.read_file_chunk",
        path: filePath,
        rootPath,
        offset: 0,
        length: 256,
        revision: meta.revision,
      }),
      readHostFileChunk({
        type: "host.read_file_chunk",
        path: filePath,
        rootPath,
        offset: 256,
        length: 256,
        revision: meta.revision,
      }),
      readHostFileChunk({
        type: "host.read_file_chunk",
        path: filePath,
        rootPath,
        offset: 512,
        length: 512,
        revision: meta.revision,
      }),
    ]);

    expect(
      Buffer.concat(parts.map((part) => Buffer.from(part.content))),
    ).toEqual(payload);

    await expect(closeCachedChunkHandles()).resolves.toBeUndefined();
  });
});
