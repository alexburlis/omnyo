/**
 * Run with node --conditions=source --import tsx through scripts/build-queue.mjs.
 * Set OMNYO_LAN_LARGE_FIXTURE=1 only in a managed scratch allocation with at least 42 GiB free.
 */
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { stageManagedFile } from "../apps/host-daemon/src/managed-files.ts";
import { openLanListener } from "../apps/server/src/services/machines/lan-listener.ts";
import { createManagedFileResponse } from "../apps/server/src/services/projects/managed-file-stream.ts";
import {
  describeManagedFile,
  managedDownloadSource,
  uploadManagedFile,
} from "../packages/process-utils/src/file-transfer/index.ts";
import { fetchLanFile } from "../packages/process-utils/src/lan-route.ts";
import { MAX_TOTAL_BUFFERED_BYTES } from "../packages/tunnel-client/src/session.ts";

const mib = 1024 ** 2;

const large = process.env.OMNYO_LAN_LARGE_FIXTURE === "1";

const scratch = large ? process.env.OMNYO_LAN_SCRATCH : os.tmpdir();

assert(
  scratch && path.isAbsolute(scratch),
  "Supply OMNYO_LAN_SCRATCH with the managed verification directory",
);

const sizeBytes = large ? 10 * 1024 * mib : 320 * mib;

assert(
  sizeBytes > MAX_TOTAL_BUFFERED_BYTES,
  "Increase the LAN transfer fixture above the tunnel budget",
);

const space = await fs.statfs(scratch);

assert(
  space.bavail * space.bsize >= sizeBytes * 3 + 12 * 1024 * mib,
  "Insufficient free space for the fixture and guard",
);

const dir = await fs.mkdtemp(path.join(scratch, "lan-files-"));

const id = "attachment_fixture";

const route = "/internal/managed-files/" + id;

const signal = AbortSignal.timeout(large ? 900000 : 120000);

async function verify() {
  const started = Date.now();
  const source = path.join(dir, "source.bin");
  const file = await fs.open(source, "wx", 0o600);

  try {
    await file.truncate(sizeBytes);
    await file.write(Buffer.from("first"), 0, 5, 0);
    await file.write(Buffer.from("middle"), 0, 6, sizeBytes / 2);
    await file.write(Buffer.from("last"), 0, 4, sizeBytes - 4);
  } finally {
    await file.close();
  }

  const meta = await describeManagedFile(source, signal);
  const root = path.join(dir, "coordinator");

  const listener = await openLanListener({
    loopbackOnly: true,
    available: () => true,
    authorize: async () => false,
    dispatch: (req) =>
      createManagedFileResponse(req, {
        id,
        root,
        ...meta,
        authorized: () => new URL(req.url).pathname === route,
      }),
  });

  const calls = [];

  const fetch = async (p, init) => {
    const endpoint = listener.offer(true);
    assert(endpoint);
    calls.push(init.method);

    return fetchLanFile(endpoint, p, { ...init, signal });
  };

  try {
    const truncatedBytes = 12 * mib;

    const partial = await fetch(route, {
      method: "PUT",
      body: Readable.toWeb(
        createReadStream(source, { end: truncatedBytes - 1 }),
      ),
      duplex: "half",
    });

    assert.equal(partial.status, 409);
    await partial.body?.cancel();

    let resumedAt;
    await uploadManagedFile({
      id,
      ...meta,
      path: source,
      signal,
      fetch,
      onProgress: (n) => {
        resumedAt ??= n;
      },
    });
    assert.equal(resumedAt, 8 * mib);
    const original = path.join(root, id, "original");
    assert.equal(
      (await describeManagedFile(original, signal)).sha256,
      meta.sha256,
    );
    await fs.unlink(source);

    const args = {
      threadStorageRootPath: path.join(dir, "thread-storage"),
      threadId: "thr_fixture",
      name: "recording.bin",
      id,
      ...meta,
      signal,
      openSource: managedDownloadSource(fetch, id, signal),
    };

    const worker = await stageManagedFile(args);
    assert.equal(
      (await describeManagedFile(worker, signal)).sha256,
      meta.sha256,
    );
    assert.equal(await stageManagedFile(args), worker);
    assert.deepEqual(calls, ["PUT", "HEAD", "PUT", "GET"]);
    console.log(
      JSON.stringify({
        sizeBytes,
        resumedAt,
        calls,
        sha256: meta.sha256,
        elapsedMs: Date.now() - started,
        maxRSSKiB: process.resourceUsage().maxRSS,
      }),
    );
  } finally {
    await listener.close();
  }
}

try {
  await verify();
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
