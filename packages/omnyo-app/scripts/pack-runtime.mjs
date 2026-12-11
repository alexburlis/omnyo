import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream, existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PassThrough, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { createGzip } from "node:zlib";
import { z } from "zod";
import { mapLimit } from "../../../scripts/lib/build-cache.mjs";

const execute = promisify(execFile);

function createPaxPathRecord(fullPath) {
  const suffix = Buffer.from(` path=${fullPath}\n`, "utf8");
  let length = suffix.length + String(suffix.length).length;

  while (true) {
    const candidate = Buffer.from(`${length} path=${fullPath}\n`, "utf8");

    if (candidate.length === length) return candidate;
    length = candidate.length;
  }
}

function createTarHeader({ nameBytes, mode, size, typeFlag }) {
  const header = Buffer.alloc(512);
  nameBytes.subarray(0, 100).copy(header, 0);
  header.write(
    (mode & 0o7777).toString(8).padStart(7, "0") + "\0",
    100,
    "ascii",
  );
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  header.write("03560136244\0", 136, "ascii");
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");

  let checksum = 0;

  for (let index = 0; index < 512; index += 1) {
    checksum += header[index];
  }

  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");

  return header;
}

function writeChunk(stream, chunk) {
  if (stream.destroyed || stream.errored) {
    throw stream.errored ?? new Error("Tar stream closed before write");
  }

  if (stream.write(chunk)) return null;

  return new Promise((resolveDrain, rejectDrain) => {
    const cleanup = () => {
      stream.off("error", onError);
      stream.off("drain", onDrain);
      stream.off("close", onClose);
    };

    const onError = (error) => {
      cleanup();
      rejectDrain(error);
    };

    const onClose = () => {
      cleanup();
      rejectDrain(
        stream.errored ?? new Error("Tar stream closed before draining"),
      );
    };

    const onDrain = () => {
      cleanup();
      resolveDrain();
    };

    stream.once("error", onError);
    stream.once("close", onClose);
    stream.once("drain", onDrain);
  });
}

const { values } = parseArgs({
  options: {
    package: { type: "string" },
    "pack-destination": { type: "string" },
  },
});

if (!values.package || !values["pack-destination"]) {
  throw new Error("Expected --package and --pack-destination");
}

const packageRoot = resolve(values.package);

const destination = resolve(values["pack-destination"]);

function validatePackagePaths(paths) {
  const schema = z
    .array(
      z
        .string()
        .min(1)
        .refine(
          (value) =>
            !isAbsolute(value) &&
            !value.includes("\\") &&
            !value.includes("\0") &&
            !value
              .split("/")
              .some((part) => part === "" || part === "." || part === ".."),
          "Invalid runtime package inventory path",
        ),
    )
    .min(1);

  return schema.parse(paths);
}

async function resolvePackFileList(rootDir) {
  const candidates = [
    resolve(dirname(process.execPath), "../lib/node_modules/npm/node_modules"),
    "/opt/homebrew/lib/node_modules/npm/node_modules",
    "/usr/local/lib/node_modules/npm/node_modules",
  ];

  const req = createRequire(import.meta.url);
  const pkg = JSON.parse(await readFile(join(rootDir, "package.json"), "utf8"));

  const hasBundledDeps =
    pkg.bundleDependencies === true ||
    pkg.bundledDependencies === true ||
    (Array.isArray(pkg.bundleDependencies) &&
      pkg.bundleDependencies.length > 0) ||
    (Array.isArray(pkg.bundledDependencies) &&
      pkg.bundledDependencies.length > 0);

  if (!hasBundledDeps) {
    for (const base of candidates) {
      const modPath = join(base, "npm-packlist/lib/index.js");

      if (!existsSync(modPath)) continue;

      const packlist = req(modPath);

      const list = await packlist({
        path: rootDir,
        package: pkg,
        isProjectRoot: true,
        edgesOut: new Map(),
      });

      return validatePackagePaths(list);
    }
  }

  const listed = await execute(
    "npm",
    ["pack", rootDir, "--dry-run", "--json", "--ignore-scripts"],
    { maxBuffer: 10_000_000 },
  );

  process.stderr.write(listed.stderr);

  const [packed] = z
    .array(z.object({ files: z.array(z.object({ path: z.string() })) }))
    .length(1)
    .parse(JSON.parse(listed.stdout));

  return validatePackagePaths(packed.files.map((file) => file.path));
}

const filePaths = await resolvePackFileList(packageRoot);

const scratch = join(tmpdir(), `omnyo-runtime-pack-${randomUUID()}`);

const stage = join(scratch, "package");

process.stderr.write(
  JSON.stringify({
    event: "runtime-package-stage",
    stage,
    disposition: "disposable after npm pack exits",
  }) + "\n",
);

await mkdir(stage, { recursive: true });

try {
  const uniqueDirs = [
    ...new Set(filePaths.map((filePath) => dirname(join(stage, filePath)))),
  ];

  await mapLimit(uniqueDirs, 32, (dir) => mkdir(dir, { recursive: true }));

  await mapLimit(filePaths, 32, (filePath) =>
    copyFile(
      join(packageRoot, filePath),
      join(stage, filePath),
      constants.COPYFILE_FICLONE,
    ),
  );

  const { createRuntimeIdentity, readRuntimeIdentity } = await import(
    pathToFileURL(join(stage, "dist/runtime-identity-verifier.js")).href
  );

  const originalIdentity = await readRuntimeIdentity(stage);
  const manifestPath = join(stage, "package.json");

  const manifest = z
    .looseObject({
      name: z.literal("omnyo-app"),
      version: z.string().min(1),
      bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
      devDependencies: z.record(z.string(), z.string()).optional(),
    })
    .parse(JSON.parse(await readFile(manifestPath, "utf8")));

  delete manifest.devDependencies;

  const updatedManifestBytes = Buffer.from(
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );

  await writeFile(manifestPath, updatedManifestBytes);

  const updatedIdentity = await createRuntimeIdentity(stage, {
    runtimeVersion: originalIdentity.runtimeVersion,
    hostDaemonProtocolVersion: originalIdentity.hostDaemonProtocolVersion,
  });

  await writeFile(
    join(stage, "dist/runtime-identity.json"),
    JSON.stringify(updatedIdentity) + "\n",
  );

  const binPaths = new Set();

  if (typeof manifest.bin === "string") {
    binPaths.add(manifest.bin.replace(/^\.\//u, ""));
  } else if (manifest.bin && typeof manifest.bin === "object") {
    for (const value of Object.values(manifest.bin)) {
      if (typeof value === "string") binPaths.add(value.replace(/^\.\//u, ""));
    }
  }

  await mkdir(destination, { recursive: true });
  const filename = `${manifest.name}-${manifest.version}.tgz`;
  const targetTarball = join(destination, filename);
  const sortedPaths = [...filePaths].sort();

  const fileStats = await mapLimit(sortedPaths, 32, async (filePath) => {
    const info = await stat(join(stage, filePath));
    const mode = binPaths.has(filePath) ? info.mode | 0o111 : info.mode;

    return { path: filePath, size: info.size, mode };
  });

  const unpackedSize = fileStats.reduce((sum, entry) => sum + entry.size, 0);
  const tarInput = new PassThrough();
  const gzip = createGzip({ level: 1 });
  const shasumHash = createHash("sha1");
  const integrityHash = createHash("sha512");
  let compressedSize = 0;

  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      compressedSize += chunk.length;
      shasumHash.update(chunk);
      integrityHash.update(chunk);
      callback(null, chunk);
    },
  });

  const writePipeline = pipeline(
    tarInput,
    gzip,
    meter,
    createWriteStream(targetTarball, { mode: 0o644 }),
  );

  writePipeline.catch(() => undefined);

  const zeroPadBlocks = Array.from({ length: 512 }, (_, pad) =>
    Buffer.alloc(pad),
  );

  try {
    for (let offset = 0; offset < fileStats.length; offset += 32) {
      const batch = fileStats.slice(offset, offset + 32);

      const contents = await Promise.all(
        batch.map((entry) => readFile(join(stage, entry.path))),
      );

      for (let index = 0; index < batch.length; index += 1) {
        const entry = batch[index];
        const body = contents[index];
        const archiveName = `package/${entry.path}`;
        const nameBytes = Buffer.from(archiveName, "utf8");

        const needsPax =
          nameBytes.length > 100 || /[^\x20-\x7e]/u.test(archiveName);

        if (needsPax) {
          const paxBody = createPaxPathRecord(archiveName);

          const paxName = Buffer.from(
            `PaxHeader/${entry.path}`.slice(0, 100),
            "ascii",
          );

          const paxHeader = createTarHeader({
            nameBytes: paxName,
            mode: 0o644,
            size: paxBody.length,
            typeFlag: "x",
          });

          const paxDrain = writeChunk(tarInput, paxHeader);

          if (paxDrain !== null) await paxDrain;
          const paxBodyDrain = writeChunk(tarInput, paxBody);

          if (paxBodyDrain !== null) await paxBodyDrain;
          const paxRem = paxBody.length % 512;

          if (paxRem !== 0) {
            const padDrain = writeChunk(tarInput, zeroPadBlocks[512 - paxRem]);

            if (padDrain !== null) await padDrain;
          }
        }

        const header = createTarHeader({
          nameBytes: needsPax ? nameBytes.subarray(0, 100) : nameBytes,
          mode: entry.mode,
          size: body.length,
          typeFlag: "0",
        });

        const headerDrain = writeChunk(tarInput, header);

        if (headerDrain !== null) await headerDrain;

        if (body.length > 0) {
          const bodyDrain = writeChunk(tarInput, body);

          if (bodyDrain !== null) await bodyDrain;
          const bodyRem = body.length % 512;

          if (bodyRem !== 0) {
            const padDrain = writeChunk(tarInput, zeroPadBlocks[512 - bodyRem]);

            if (padDrain !== null) await padDrain;
          }
        }
      }
    }

    const endDrain = writeChunk(tarInput, Buffer.alloc(1024));

    if (endDrain !== null) await endDrain;
    tarInput.end();
  } catch (error) {
    tarInput.destroy(error);
    await writePipeline.catch(() => undefined);
    throw error;
  }

  await writePipeline;

  const packResult = [
    {
      id: `${manifest.name}@${manifest.version}`,
      name: manifest.name,
      version: manifest.version,
      size: compressedSize,
      unpackedSize,
      shasum: shasumHash.digest("hex"),
      integrity: `sha512-${integrityHash.digest("base64")}`,
      filename,
      files: fileStats.map(({ path, size }) => ({ path, size })),
      entryCount: fileStats.length,
      bundled: [],
    },
  ];

  process.stdout.write(JSON.stringify(packResult, null, 2) + "\n");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
