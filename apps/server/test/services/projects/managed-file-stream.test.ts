import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  describeManagedFile,
  managedDownloadSource,
  offsetHeader,
  prefixHeader,
  uploadManagedFile,
  type ManagedFetch,
} from "@omnyo/process-utils/file-transfer";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManagedFileResponse } from "../../../src/services/projects/managed-file-stream.js";

let dir: string;

let allowed: boolean;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-managed-"));
  allowed = true;
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function setup(bytes: Buffer) {
  const source = path.join(dir, "source");
  await fs.writeFile(source, bytes);
  const meta = await describeManagedFile(source);
  const root = path.join(dir, "records");
  const id = "attachment_123";
  const original = path.join(root, id, "original");
  const calls: string[] = [];

  const fetch: ManagedFetch = async (route, init) => {
    expect(route).toBe("/internal/managed-files/" + id);
    calls.push(init.method!);

    return createManagedFileResponse(
      new Request("https://example.test" + route, init),
      { root, id, ...meta, authorized: () => allowed },
    );
  };

  return {
    meta,
    original,
    fetch,
    calls,
    upload: { ...meta, id, path: source, fetch },
    request: (init: RequestInit & { duplex?: "half" }) =>
      fetch("/internal/managed-files/" + id, init),
  };
}

describe("authorized attachment streams", () => {
  it("uses one resumable PUT and no repeat upload after a lost reply", async () => {
    const bytes = Buffer.alloc(10 * 1024 * 1024 + 53, 47);
    const fx = await setup(bytes);
    const boundary = 8 * 1024 * 1024;
    const prefix = bytes.subarray(0, boundary);
    expect(
      (
        await fx.request({
          method: "PUT",
          body: bytes.subarray(0, boundary + 2),
        })
      ).status,
    ).toBe(409);
    await expect(fs.stat(fx.original)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const progress: number[] = [];
    await uploadManagedFile({
      ...fx.upload,
      onProgress: (n) => progress.push(n),
    });
    expect(progress[0]).toBe(boundary);
    expect(progress.at(-1)).toBe(bytes.length);
    await uploadManagedFile(fx.upload);
    expect(fx.calls).toEqual(["PUT", "HEAD", "PUT", "HEAD"]);

    const stream = await managedDownloadSource(fx.fetch, fx.upload.id)(
      boundary,
      digest(prefix),
    );

    const hash = createHash("sha256").update(prefix);

    for await (const part of stream) hash.update(part);
    expect(hash.digest("hex")).toBe(fx.meta.sha256);
    expect(await fs.readdir(path.dirname(fx.original))).toEqual(["original"]);
    expect((await fx.request({ method: "DELETE" })).status).toBe(204);
    expect((await fs.stat(fx.original)).size).toBe(bytes.length);
  });
  it("discards corrupted checkpoints and refuses stale offsets or changed bytes", async () => {
    const bytes = Buffer.alloc(9 * 1024 * 1024, 73);
    const fx = await setup(bytes);
    const prefix = bytes.subarray(0, 8 * 1024 * 1024);
    await fx.request({ method: "PUT", body: prefix });
    const partial = path.join(path.dirname(fx.original), "partial");
    await fs.writeFile(partial, Buffer.alloc(prefix.length));
    const status = await fx.request({ method: "HEAD" });
    expect(status.headers.get(offsetHeader)).toBe("0");

    const stale = await fx.request({
      method: "PUT",
      headers: {
        [offsetHeader]: String(prefix.length),
        [prefixHeader]: digest(prefix),
      },
      body: bytes.subarray(prefix.length),
    });

    expect(stale.status).toBe(409);
    expect(
      (await fx.request({ method: "PUT", body: Buffer.alloc(bytes.length) }))
        .status,
    ).toBe(409);
    await expect(fs.stat(fx.original)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await uploadManagedFile(fx.upload);
    expect(digest(await fs.readFile(fx.original))).toBe(fx.meta.sha256);
  });
  it("never publishes on size overflow, revision change or revoked access", async () => {
    const fx = await setup(Buffer.from("image"));
    expect((await fx.request({ method: "PUT", body: "images" })).status).toBe(
      409,
    );
    await fs.writeFile(fx.upload.path, "updated");
    await expect(uploadManagedFile(fx.upload)).rejects.toThrow("changed");

    const body = new ReadableStream({
      pull(controller) {
        allowed = false;
        controller.enqueue(new TextEncoder().encode("image"));
        controller.close();
      },
    });

    expect(
      (await fx.request({ method: "PUT", duplex: "half", body })).status,
    ).toBe(403);

    for (const method of ["HEAD", "GET", "DELETE"])
      expect((await fx.request({ method })).status).toBe(403);
    await expect(fs.stat(fx.original)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("cancels a stalled upload without allowing a late publish", async () => {
    const fx = await setup(Buffer.from("abc"));
    let entering!: () => void;

    const started = new Promise<void>((resolve) => {
      entering = resolve;
    });

    const body = new ReadableStream(
      {
        pull(controller) {
          if (controller.desiredSize !== null) entering();

          return new Promise<void>(() => {});
        },
      },
      { highWaterMark: 0 },
    );

    const first = fx.request({ method: "PUT", body, duplex: "half" });
    await started;
    expect((await fx.request({ method: "PUT", body: "abc" })).status).toBe(409);
    expect((await fx.request({ method: "DELETE" })).status).toBe(204);
    expect((await first).ok).toBe(false);
    expect(await fs.readdir(path.dirname(fx.original))).toEqual([]);
  });
});
