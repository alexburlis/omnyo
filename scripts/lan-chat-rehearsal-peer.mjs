/** Single-use participant. Accept only the fixed rehearsal sequence on a pinned TLS session or local child pipe. */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:tls";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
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
  onLocalNetwork,
  requestLanFile,
  isLanFileTarget,
} from "../packages/process-utils/src/lan-route.ts";

const mib = 1024 ** 2;

const [root, role, scale, host, port, coordinatorPin] = process.argv.slice(2);

assert(isAbsolute(root) && ["sender", "origin", "target"].includes(role));

const identityPath = join(root, "lan-" + role + ".pem");

if (scale === "pair") {
  assert(role !== "origin");

  const key = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  }).privateKey.export({ format: "pem", type: "pkcs8" });

  const cert = execFileSync(
    "/usr/bin/openssl",
    [
      "req",
      "-new",
      "-x509",
      "-key",
      "/dev/stdin",
      "-subj",
      "/CN=" + role + ".rehearsal.invalid",
      "-days",
      "1",
    ],
    { input: key, encoding: "utf8", timeout: 5000 },
  );

  await fs.writeFile(identityPath, key + cert, { flag: "wx", mode: 0o600 });
  console.log(
    "LAN_PUBLIC_PIN",
    role,
    new X509Certificate(cert).fingerprint256.replaceAll(":", "").toLowerCase(),
  );
  console.log(
    "LAN_PUBLIC_CERT",
    role,
    Buffer.from(cert, "utf8").toString("base64"),
  );
  process.exit(0);
}

assert(["smoke", "native-smoke", "physical"].includes(scale));

const native = scale !== "smoke" && role !== "origin";

async function pair() {
  assert(host !== "127.0.0.1" && onLocalNetwork(host));
  assert(/^[a-f0-9]{64}$/u.test(coordinatorPin));
  assert(Number.isInteger(Number(port)) && +port >= 1024 && +port <= 65535);
  const coordinatorCertB64 = process.argv[8];
  assert(
    typeof coordinatorCertB64 === "string" && coordinatorCertB64.length > 0,
  );

  const coordinatorCert = Buffer.from(coordinatorCertB64, "base64").toString(
    "utf8",
  );

  const expectedCoordinatorPin = new X509Certificate(
    coordinatorCert,
  ).fingerprint256
    .replaceAll(":", "")
    .toLowerCase();

  assert(expectedCoordinatorPin === coordinatorPin);
  const info = await fs.lstat(identityPath);
  assert(info.isFile() && info.nlink === 1 && !(info.mode & 0o077));
  const pem = await fs.readFile(identityPath);

  // SAFETY: The self-signed coordinator is trusted strictly via its pinned certificate PEM.
  const socket = connect({
    host,
    port: Number(port),
    minVersion: "TLSv1.3",
    key: pem,
    cert: pem,
    ca: coordinatorCert,
    rejectUnauthorized: true,
  });

  socket.setTimeout(15000, () => socket.destroy());
  await once(socket, "secureConnect", { signal: AbortSignal.timeout(15000) });

  const pin = socket
    .getPeerCertificate()
    .fingerprint256?.replaceAll(":", "")
    .toLowerCase();

  if (pin !== coordinatorPin || socket.remoteAddress !== host) {
    socket.destroy();
    throw new Error("Unrecognized rehearsal coordinator");
  }

  socket.setTimeout(0);
  await fs.unlink(identityPath);

  return socket;
}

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

const session = native ? await pair() : undefined;

session?.on("error", () => {
  process.exitCode = 1;
});

let metadataBytes = 0;

session?.on("data", (bytes) => {
  metadataBytes += bytes.length;

  if (metadataBytes > 96 * 1024) session.destroy();
});

const directory = await fs.mkdtemp(join(root, "lan-" + role + "-"));

const source = join(directory, "recording.bin");

const actions = createInterface({
  input: session ?? process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});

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
  session?.destroy();
  process.stdin.pause();
}, 75 * 60_000);

deadline.unref();

function reply(payload) {
  const receipt = { ...payload, maxRSSKiB: process.resourceUsage().maxRSS };
  const line = "LAN_RESULT_" + sequence++ + " " + JSON.stringify(receipt);
  assert(Buffer.byteLength(line) < 4096);

  if (session) {
    session.write(line + "\n");

    const {
      role: participant,
      sha256,
      sizeBytes,
      offset,
      lanBytes,
      stagingMs,
      cleaned,
      failed,
    } = receipt;

    console.log(
      "LAN_PEER",
      JSON.stringify({
        participant,
        sha256,
        sizeBytes,
        offset,
        lanBytes,
        stagingMs,
        cleaned,
        failed,
      }),
    );
  } else console.log(line);
}

function milliseconds(duration) {
  return Number(duration.toFixed(3));
}

async function act(msg) {
  const signal = AbortSignal.timeout(30 * 60_000);

  if (msg.kind === "generate") {
    assert.equal(role, "sender");
    const file = await fs.open(source, "wx", 0o600);

    try {
      for (let i = 0; i < sizeBytes; i += step) {
        assert(
          (await immediatelyFree()) >= reserve + step,
          "Insufficient physical headroom",
        );
        const block = randomBytes(4096);

        const { bytesWritten } = await file.write(
          block,
          0,
          block.length,
          i + step - block.length,
        );

        assert.equal(bytesWritten, block.length);
      }

      assert((await immediatelyFree()) >= reserve, "File reserve exhausted");
    } finally {
      await file.close();
    }

    const hashStart = performance.now();
    description = await describeManagedFile(source, signal);
    const verificationMs = milliseconds(performance.now() - hashStart);

    assert.equal(description.sizeBytes, sizeBytes);

    return {
      sha256: description.sha256,
      verificationMs,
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

  const origins = endpoint.origins.filter((origin) =>
    native
      ? new URL(origin).hostname === host
      : (new URL(origin).hostname === "127.0.0.1") === local,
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
    let transferMs = 0;
    let headFinished;
    let downloadStarted;
    let headersMs;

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

      const started = performance.now();

      if (options.method === "GET") downloadStarted = started;

      const response = await requestLanFile(connection, path, {
        ...options,
        headers,
        body: options.body ? counted(options.body) : undefined,
      });

      const received = performance.now();

      if (options.method === "HEAD") headFinished = received;

      if (options.method === "GET")
        headersMs = milliseconds(received - started);

      if (options.method !== "GET") transferMs += received - started;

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
      let prefixMs;
      await uploadManagedFile({
        ...description,
        id,
        fetch,
        path: source,
        signal,
        onProgress: (n) => {
          if (offset === undefined) {
            assert(headFinished !== undefined);
            prefixMs = milliseconds(performance.now() - headFinished);
            offset = n;
          }
        },
      });
      assert.equal(offset, sizeBytes / 2);
      assert.deepEqual(calls, ["PUT", "HEAD", "PUT"]);
      assert.deepEqual(observed.slice(start), calls);
      assert.equal(unexpectedRequests, 0);

      return {
        offset,
        interruptedAt,
        transferMs: milliseconds(transferMs),
        verificationMs: prefixMs,
        lanBytes,
        diskBytes: (await fs.stat(source)).blocks * 512,
        resentBytes: interruptedAt - offset,
        calls,
      };
    }

    const reuse = msg.kind === "reuse";
    assert((msg.kind === "stage" || reuse) && role !== "sender");
    assert.equal(msg.sizeBytes, sizeBytes);

    const download = {
      id,
      threadId: msg.threadId,
      name: "recording.bin",
      threadStorageRootPath: join(directory, "threads"),
      sizeBytes,
      sha256: msg.sha256,
    };

    const stageStarted = performance.now();

    const file = await stageManagedFile({
      ...download,
      openSource: reuse
        ? async () => {
            throw new Error("Unexpected download on return move");
          }
        : managedDownloadSource(fetch, id, signal),
      signal,
    });

    // INVARIANT: A GET resolves at the headers. Include body consumption and durable publication.
    const published = performance.now();
    const check = await describeManagedFile(file, signal);
    const verificationMs = milliseconds(performance.now() - published);
    assert.equal(check.sha256, msg.sha256);

    if (downloadStarted === undefined) {
      if (reuse) assert.equal(file, lastCopy);
      else assert(role === "target" && msg.preserveEdited);
      assert.deepEqual(calls, []);
      assert.equal(lanBytes, 0);
    } else {
      assert.deepEqual(calls, ["GET"]);
      assert.equal(lanBytes, sizeBytes);
    }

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

    return {
      path: file,
      sha256: check.sha256,
      calls,
      lanBytes,
      diskBytes,
      stagingMs: milliseconds(published - stageStarted),
      ...(downloadStarted === undefined
        ? {}
        : {
            prepareMs: milliseconds(downloadStarted - stageStarted),
            transferMs: milliseconds(published - downloadStarted),
            headersMs,
          }),
      verificationMs,
    };
  } finally {
    connection.agent.destroy();
    direct = undefined;
  }
}

try {
  reply({ ready: true, role, machine, free });

  const steps =
    role === "sender"
      ? ["generate", "upload", "finish"]
      : ["unavailable", "stage", "reuse", "edit", "stage", "finish"];

  let finished = false;

  for await (const line of actions) {
    assert(Buffer.byteLength(line) <= 16 * 1024);
    const msg = JSON.parse(line);

    if (session) assert.equal(msg.kind, steps.shift());

    if (msg.kind === "finish") {
      finished = true;
      break;
    }

    reply(await act(msg));
  }

  if (session) assert(finished && !steps.length);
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
  session?.end();
}
