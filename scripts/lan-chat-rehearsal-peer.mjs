/**
 * Single-use rehearsal participant. Bundle with esbuild for Node to run outside
 * a checkout. Only a private pipe (or an echo-disabled managed terminal) may
 * supply the coordinator's temporary file grants. Never open a control port.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { hostname } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { volumeSpace } from "../packages/environment-provider-host/src/storage-guard.mjs";
import { stageManagedFile } from "../apps/host-daemon/src/managed-files.ts";
import {
  describeManagedFile,
  managedDownloadSource,
  uploadManagedFile,
} from "../packages/process-utils/src/file-transfer/index.ts";
import {
  connectLan,
  requestLanFile,
  isLanFileTarget,
} from "../packages/process-utils/src/lan-route.ts";

const mib = 1024 ** 2;

const [root, role, scale] = process.argv.slice(2);

assert(isAbsolute(root) && ["sender", "origin", "target"].includes(role));

assert(["smoke", "terminal-smoke", "physical"].includes(scale));

assert(
  !process.stdin.isTTY || process.env.OMNYO_REHEARSAL_PRIVATE_INPUT === "1",
);

const sizeBytes = (scale === "physical" ? 10240 : 320) * mib;

const reserve = 12 * 1024 * mib;

const step = 64 * mib;

async function immediatelyFree() {
  const stat = await fs.statfs(root);

  return stat.bavail * stat.bsize;
}

// SAFETY: Check the entire logical file against managed capacity and bound physical growth below.
const free =
  role === "sender" && scale === "physical"
    ? Number((await volumeSpace(root)).available)
    : await immediatelyFree();

const copies = role === "target" ? 2 : 1;

assert(
  free >= sizeBytes * copies + reserve,
  "Insufficient free space on test volume",
);

const machine = createHash("sha256").update(hostname()).digest("hex");

const directory = await fs.mkdtemp(join(root, "lan-" + role + "-"));

const source = join(directory, "recording.bin");

const actions = createInterface({ input: process.stdin, crlfDelay: Infinity });

let description;

let lastCopy;

let sequence = 0;

let direct;

let unexpectedRequests = 0;

const observed = [];

channel("http.client.request.start").subscribe(({ request }) => {
  const host = request.getHeader("host");

  if (request.protocol !== "https:" || !direct?.has("https://" + host)) {
    unexpectedRequests++;

    return;
  }

  if (isLanFileTarget(request.method, request.path))
    observed.push(request.method);
  else if (request.method !== "HEAD" || request.path !== "/lan/probe")
    unexpectedRequests++;
});

channel("undici:request:create").subscribe(() => {
  unexpectedRequests++;
});

const deadline = setTimeout(() => {
  process.exitCode = 1;
  actions.close();
  process.stdin.pause();
}, 75 * 60_000);

deadline.unref();

function reply(payload) {
  console.log(
    "LAN_RESULT_" +
      sequence++ +
      " " +
      JSON.stringify({ ...payload, maxRSSKiB: process.resourceUsage().maxRSS }),
  );
}

async function act(msg) {
  const signal = AbortSignal.timeout(30 * 60_000);

  if (msg.kind === "generate") {
    assert.equal(role, "sender");
    const file = await fs.open(source, "wx", 0o600);

    try {
      for (let i = 0; i < sizeBytes; i += 8 * mib) {
        if (i % step === 0)
          assert(
            (await immediatelyFree()) >= reserve + step,
            "Insufficient physical headroom",
          );
        const block = randomBytes(4096);

        const { bytesWritten } = await file.write(
          block,
          0,
          block.length,
          i + 8 * mib - block.length,
        );

        assert.equal(bytesWritten, block.length);
      }

      assert((await immediatelyFree()) >= reserve, "File reserve exhausted");
    } finally {
      await file.close();
    }

    description = await describeManagedFile(source, signal);

    assert.equal(description.sizeBytes, sizeBytes);

    return {
      sha256: description.sha256,
      sizeBytes,
      diskBytes: (await fs.stat(source)).blocks * 512,
    };
  }

  if (msg.kind === "edit") {
    assert(role === "target" && lastCopy);
    const file = await fs.open(lastCopy, "r+");

    try {
      await file.write(Buffer.from("edited"), 0, 6, 0);
    } finally {
      await file.close();
    }

    return { edited: true };
  }

  const { endpoint, id, grant } = msg;
  const local = scale === "smoke" || role === "origin";

  const origins = endpoint.origins.filter(
    (origin) => (new URL(origin).hostname === "127.0.0.1") === local,
  );

  assert(origins.length > 0, "No approved endpoint");

  if (msg.kind === "unavailable") {
    // INVARIANT: Simulate an interrupted LAN without disabling the host network.
    await assert.rejects(connectLan({ ...endpoint, origins: [] }));

    return { unavailable: true };
  }

  direct = new Set(origins);
  const start = observed.length;
  const calls = [];
  const connection = await connectLan({ ...endpoint, origins });

  try {
    assert.equal(connection.target.hostname === "127.0.0.1", local);

    let lanBytes = 0;

    function counted(stream) {
      return stream.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            lanBytes += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }),
      );
    }

    const fetch = async (path, options) => {
      const headers = new Headers(options.headers);
      headers.set("x-omnyo-file-grant", grant);
      calls.push(options.method);

      const response = await requestLanFile(connection, path, {
        ...options,
        headers,
        body: options.body ? counted(options.body) : undefined,
      });

      return options.method === "GET" && response.body
        ? new Response(counted(response.body), response)
        : response;
    };

    if (msg.kind === "upload") {
      assert(role === "sender" && description);
      const interruptedAt = sizeBytes / 2 + 4 * mib;

      const partial = await fetch("/internal/managed-files/" + id, {
        method: "PUT",
        duplex: "half",
        signal,
        body: Readable.toWeb(
          createReadStream(source, { end: interruptedAt - 1 }),
        ),
      });

      await partial.body?.cancel();
      assert.equal(partial.status, 409);
      let offset;
      await uploadManagedFile({
        ...description,
        id,
        fetch,
        path: source,
        signal,
        onProgress: (n) => {
          offset ??= n;
        },
      });
      assert.equal(offset, sizeBytes / 2);
      assert.deepEqual(calls, ["PUT", "HEAD", "PUT"]);
      assert.deepEqual(observed.slice(start), calls);
      assert.equal(unexpectedRequests, 0);

      return {
        offset,
        interruptedAt,
        lanBytes,
        diskBytes: (await fs.stat(source)).blocks * 512,
        resentBytes: interruptedAt - offset,
        calls,
      };
    }

    assert(msg.kind === "stage" && role !== "sender");
    assert.equal(msg.sizeBytes, sizeBytes);

    const file = await stageManagedFile({
      id,
      threadId: msg.threadId,
      name: "recording.bin",
      threadStorageRootPath: join(directory, "threads"),
      sizeBytes,
      sha256: msg.sha256,
      openSource: managedDownloadSource(fetch, id, signal),
      signal,
    });

    const check = await describeManagedFile(file, signal);
    assert.equal(check.sha256, msg.sha256);

    if (msg.preserveEdited) {
      assert(lastCopy && file !== lastCopy);
      const prior = await fs.open(lastCopy, "r");

      try {
        const { buffer } = await prior.read(Buffer.alloc(6), 0, 6, 0);
        assert.equal(buffer.toString(), "edited");
      } finally {
        await prior.close();
      }
    }

    const diskBytes =
      ((await fs.stat(file)).blocks +
        (msg.preserveEdited ? (await fs.stat(lastCopy)).blocks : 0)) *
      512;

    assert.deepEqual(observed.slice(start), calls);
    assert.equal(unexpectedRequests, 0);
    lastCopy = file;

    return { path: file, sha256: check.sha256, calls, lanBytes, diskBytes };
  } finally {
    connection.agent.destroy();
    direct = undefined;
  }
}

try {
  reply({ ready: true, role, machine, free });

  for await (const line of actions) {
    assert(Buffer.byteLength(line) <= 16 * 1024);
    const msg = JSON.parse(line);

    if (msg.kind === "finish") break;
    reply(await act(msg));
  }
} catch {
  process.exitCode = 1;
  reply({ failed: true });
} finally {
  clearTimeout(deadline);
  actions.close();
  process.stdin.pause();
  await fs.rm(directory, { recursive: true, force: true });
  await assert.rejects(fs.stat(directory), { code: "ENOENT" });
  reply({ cleaned: true, unexpectedRequests });
}
