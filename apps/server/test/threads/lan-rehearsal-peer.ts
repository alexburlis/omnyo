import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { createServer, type TLSSocket } from "node:tls";
import { lanInterfaces, onLocalNetwork } from "@omnyo/process-utils/lan-route";
import { once } from "node:events";
import { z } from "zod";

export type Role = "sender" | "origin" | "target";

type Input = { kind: string; [key: string]: unknown };

const result = z.object({
  ready: z.boolean().optional(),
  role: z.string().optional(),
  machine: z.string().optional(),
  free: z.number().optional(),
  path: z.string().optional(),
  sizeBytes: z.number().optional(),
  sha256: z.string().optional(),
  calls: z.array(z.string()).optional(),
  interruptedAt: z.number().optional(),
  offset: z.number().optional(),
  lanBytes: z.number().optional(),
  stagingMs: z.number().positive().optional(),
  prepareMs: z.number().nonnegative().optional(),
  transferMs: z.number().positive().optional(),
  headersMs: z.number().nonnegative().optional(),
  verificationMs: z.number().positive().optional(),
  diskBytes: z.number().optional(),
  resentBytes: z.number().optional(),
  unavailable: z.boolean().optional(),
  edited: z.boolean().optional(),
  failed: z.boolean().optional(),
  cleaned: z.boolean().optional(),
  unexpectedRequests: z.number().optional(),
  maxRSSKiB: z.number(),
});

export type Peer = {
  receive: (input?: Input) => Promise<z.infer<typeof result>>;
  finish: () => Promise<void>;
};

function decode(line: string, sequence: number) {
  const marker = "LAN_RESULT_" + sequence + " ";

  if (!line.startsWith(marker)) throw new Error("Missing peer receipt");
  const parsed = result.parse(JSON.parse(line.slice(marker.length)));

  if (parsed.failed)
    throw new Error("Rehearsal peer failed at step " + sequence);

  return parsed;
}

export function localPeer(
  bundle: string,
  root: string,
  role: Role,
  physical: boolean,
): Peer {
  const child = spawn(
    process.execPath,
    [bundle, root, role, physical ? "physical" : "smoke"],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: { PATH: process.env.PATH },
      timeout: 80 * 60_000,
    },
  );

  const exit = once(child, "close");

  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();

  let sequence = 0;

  async function receive(input?: Input) {
    if (input) child.stdin.write(JSON.stringify(input) + "\n");
    const line = await lines.next();

    if (line.done) throw new Error("Peer exited without a receipt");

    return decode(line.value, sequence++);
  }

  return {
    receive,
    async finish() {
      child.stdin.end();
      const [last, exited] = await Promise.allSettled([receive(), exit]);

      if (exited.status !== "fulfilled" || exited.value[0] !== 0)
        throw new Error("Peer exited unsuccessfully");

      if (
        last.status !== "fulfilled" ||
        !last.value.cleaned ||
        last.value.unexpectedRequests !== 0
      )
        throw new Error("Peer cleanup incomplete");
    },
  };
}

type Participant = "sender" | "target";

const pin = z.string().regex(/^[0-9a-f]{64}$/u);

function participant(socket: TLSSocket): Peer {
  const lines = createInterface({ input: socket, crlfDelay: Infinity })[
    Symbol.asyncIterator
  ]();

  let sequence = 0;
  let received = 0;
  socket.on("data", (bytes: Buffer) => {
    received += bytes.length;

    if (received > 32 * 1024) socket.destroy();
  });

  async function receive(input?: Input) {
    if (input) {
      const line = JSON.stringify(input) + "\n";

      if (Buffer.byteLength(line) > 16384 || socket.destroyed)
        throw new Error("Cannot deliver test metadata");
      socket.write(line);
    }

    const next = await lines.next();

    if (next.done) throw new Error("Missing test receipt");

    return decode(next.value, sequence++);
  }

  return {
    receive,
    async finish() {
      try {
        const receipt = await receive({ kind: "finish" });

        if (!receipt.cleaned || receipt.unexpectedRequests !== 0)
          throw new Error("Missing clean exit receipt");

        if (!(await lines.next()).done)
          throw new Error("Unexpected message after cleanup");
      } finally {
        socket.end();
      }
    },
  };
}

export async function nativeParticipants(
  root: string,
  bundle: string,
  physical: boolean,
) {
  const local = lanInterfaces();
  const host = process.env.OMNYO_LAN_ADDRESS ?? local[0]?.address;

  if (!host || !local.some((i) => i.address === host))
    throw new Error("Select an eligible private interface");
  const roles = ["sender", "target"] as const;
  const pins = new Map<string, Participant>();
  const peerCerts: string[] = [];

  for (const role of roles) {
    let value: string | undefined;
    let certPem: string;

    if (physical) {
      value = process.env["OMNYO_LAN_" + role.toUpperCase() + "_PIN"];
      const rawCert = process.env["OMNYO_LAN_" + role.toUpperCase() + "_CERT"];

      if (!rawCert) {
        throw new Error(`Missing certificate for ${role}`);
      }

      certPem = rawCert.includes("BEGIN CERTIFICATE")
        ? rawCert
        : Buffer.from(rawCert, "base64").toString("utf8");
    } else {
      const output = execFileSync(
        process.execPath,
        [bundle, root, role, "pair"],
        {
          encoding: "utf8",
          timeout: 10000,
        },
      ).trim();

      const pinLine = output
        .split(/\r?\n/u)
        .find((line) => line.startsWith(`LAN_PUBLIC_PIN ${role} `));

      const certLine = output
        .split(/\r?\n/u)
        .find((line) => line.startsWith(`LAN_PUBLIC_CERT ${role} `));

      value = pinLine?.split(" ").at(-1);
      const certB64 = certLine?.split(" ").at(-1);

      if (!certB64) {
        throw new Error(`Missing public certificate for ${role}`);
      }

      certPem = Buffer.from(certB64, "base64").toString("utf8");
    }

    const parsedPin = pin.parse(value);

    const actualPin = new X509Certificate(certPem).fingerprint256
      .replaceAll(":", "")
      .toLowerCase();

    if (actualPin !== parsedPin) {
      throw new Error(`Certificate pin mismatch for ${role}`);
    }

    pins.set(parsedPin, role);
    peerCerts.push(certPem);
  }

  if (pins.size !== 2) throw new Error("Use different identities for each Mac");

  const key = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  }).privateKey.export({ format: "pem", type: "pkcs8" });

  const opensslConfigPath = join(root, "coordinator-openssl.cnf");
  await writeFile(
    opensslConfigPath,
    [
      "[req]",
      "distinguished_name = req_distinguished_name",
      "x509_extensions = v3_req",
      "prompt = no",
      "[req_distinguished_name]",
      "CN = coordinator.rehearsal.invalid",
      "[v3_req]",
      `subjectAltName = DNS:coordinator.rehearsal.invalid,IP:${host}`,
      "",
    ].join("\n"),
    { mode: 0o600, flag: "wx" },
  );

  let cert: string;

  try {
    cert = execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-new",
        "-x509",
        "-key",
        "/dev/stdin",
        "-days",
        "1",
        "-extensions",
        "v3_req",
        "-config",
        opensslConfigPath,
      ],
      { input: key, encoding: "utf8", timeout: 5000 },
    );
  } finally {
    await unlink(opensslConfigPath).catch(() => undefined);
  }

  const publicPin = new X509Certificate(cert).fingerprint256
    .replaceAll(":", "")
    .toLowerCase();

  const publicCertB64 = Buffer.from(cert, "utf8").toString("base64");

  const peers = new Map<Participant, Peer>();
  const addresses = new Set<string>();
  const connected = new Set<TLSSocket>();
  const children: Promise<number>[] = [];

  const server = createServer({
    key,
    cert,
    ca: peerCerts,
    minVersion: "TLSv1.3",
    requestCert: true,
    rejectUnauthorized: true,
    handshakeTimeout: 5000,
  });

  server.maxConnections = 6;
  const started = once(server, "listening");
  server.listen(0, host);
  await started;
  const address = server.address();

  if (!address || typeof address === "string")
    throw new Error("Missing test listener");
  const { port } = address;

  const arrivals = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error("Native participants did not check in")),
      physical ? 15 * 60_000 : 25_000,
    );

    deadline.unref();
    server.once("close", () => clearTimeout(deadline));
    server.on("secureConnection", (socket) => {
      socket.on("error", () => socket.destroy());

      const id = socket
        .getPeerCertificate()
        ?.fingerprint256?.replaceAll(":", "")
        .toLowerCase();

      const role = id && pins.get(id);
      const source = socket.remoteAddress;

      // SAFETY: Accept exactly the two pre-registered certificate pins before exchanging any metadata.
      if (
        !role ||
        peers.has(role) ||
        !source ||
        !onLocalNetwork(
          source,
          local.filter((i) => i.address === host),
        ) ||
        (physical && (source === host || addresses.has(source)))
      ) {
        socket.destroy();

        return;
      }

      connected.add(socket);
      socket.setTimeout(32 * 60000, () => socket.destroy());
      addresses.add(source);
      peers.set(role, participant(socket));

      if (peers.size === 2) {
        clearTimeout(deadline);
        resolve();
      }
    });
  });

  let paired = false;

  try {
    if (physical) {
      await writeFile(
        join(root, "pairing.json"),
        JSON.stringify({ host, port, publicPin, cert: publicCertB64 }),
        { mode: 0o600, flag: "wx" },
      );
      console.log("LAN_WAITING", host, port, publicPin, publicCertB64);
    } else
      for (const role of roles) {
        const child = spawn(
          process.execPath,
          [
            bundle,
            root,
            role,
            "native-smoke",
            host,
            String(port),
            publicPin,
            publicCertB64,
          ],
          {
            env: { PATH: process.env.PATH },
            stdio: ["ignore", "ignore", "inherit"],
            timeout: 110000,
          },
        );

        children.push(once(child, "close").then(([code]) => Number(code ?? 1)));
      }

    await arrivals;
    paired = true;
  } finally {
    server.close();

    if (!paired) for (const socket of connected) socket.destroy();
  }

  return {
    addressCount: addresses.size,
    get: (role: Participant) => peers.get(role)!,
    async stop() {
      for (const socket of connected) socket.destroy();

      if ((await Promise.all(children)).some((code) => code !== 0))
        throw new Error("Native participant did not exit cleanly");
    },
  };
}
