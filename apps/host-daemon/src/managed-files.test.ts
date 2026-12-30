import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneManagedPartials, stageManagedFile } from "./managed-files.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-managed-stage-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const content = Buffer.from("selected version");

const sha256 = createHash("sha256").update(content).digest("hex");

function fixture() {
  return {
    threadStorageRootPath: path.join(dir, "thread-storage"),
    threadId: "thr_private",
    id: "upload_ab",
    name: "../../original.mov",
    sizeBytes: content.length,
    sha256,
    openSource: vi.fn(async () =>
      (async function* () {
        yield content;
      })(),
    ),
  };
}

describe("worker managed attachments", () => {
  it("prunes only stale private partials before daemon admission", async () => {
    const parent = path.join(dir, "managed-incoming", "c".repeat(64));
    const old = path.join(parent, "old");
    const fresh = path.join(parent, "fresh");
    await fs.mkdir(old, { recursive: true });
    await fs.mkdir(fresh, { recursive: true });

    for (const location of [old, fresh])
      await fs.writeFile(path.join(location, "partial"), "recover");
    await fs.utimes(path.join(old, "partial"), 0, 0);
    await fs.utimes(old, 0, 0);
    await pruneManagedPartials(dir);
    expect(await fs.readdir(parent)).toEqual(["fresh"]);
  });
  it("verifies the actual cache and preserves changes without overwriting", async () => {
    const args = fixture();
    const first = await stageManagedFile(args);
    expect(path.relative(args.threadStorageRootPath, first)).toBe(
      path.join(args.threadId, "Attachments", args.id, "file-original.mov"),
    );
    expect(await stageManagedFile(args)).toBe(first);
    expect(args.openSource).toHaveBeenCalledTimes(1);
    await fs.writeFile(first, Buffer.alloc(content.length, 0));
    const second = await stageManagedFile(args);
    expect(second).not.toEqual(first);
    expect(await fs.readFile(second)).toEqual(content);
    expect(await fs.readFile(first)).toEqual(Buffer.alloc(content.length, 0));
    expect(await stageManagedFile(args)).toEqual(second);
    expect(args.openSource).toHaveBeenCalledTimes(2);
  });
  it("never traverses a symlink or an untrusted ID", async () => {
    const args = fixture();
    await expect(
      stageManagedFile({ ...args, threadId: ".." }),
    ).rejects.toThrow();
    await expect(
      stageManagedFile({ ...args, id: "../file" }),
    ).rejects.toThrow();
    await fs.mkdir(args.threadStorageRootPath);
    await fs.symlink(
      dir,
      path.join(args.threadStorageRootPath, args.threadId),
      "junction",
    );
    await expect(stageManagedFile(args)).rejects.toThrow();
    expect(args.openSource).not.toHaveBeenCalled();
  });
  it("rejects a swapped destination even when the stream verifies", async () => {
    const args = fixture();

    const out = path.join(
      args.threadStorageRootPath,
      args.threadId,
      "Attachments",
      args.id,
    );

    args.openSource.mockImplementationOnce(async () => {
      await fs.rename(out, out + "-renamed");
      await fs.mkdir(out);

      return (async function* () {
        yield content;
      })();
    });
    await expect(stageManagedFile(args)).rejects.toThrow("directory changed");
    expect(await fs.readdir(out)).toEqual([]);
  });
  it("cannot use an empty file, an invalid digest or an aborted request", async () => {
    const args = fixture();
    await expect(stageManagedFile({ ...args, sizeBytes: 0 })).rejects.toThrow();
    await expect(
      stageManagedFile({ ...args, sha256: "bad" }),
    ).rejects.toThrow();
    await expect(
      stageManagedFile({ ...args, signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(args.openSource).not.toHaveBeenCalled();
  });
});
