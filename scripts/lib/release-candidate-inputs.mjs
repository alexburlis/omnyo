import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import {
  ANDROID_ALIAS_ASSET_NAME,
  ANDROID_METADATA_NAME,
  ANDROID_PACKAGE_NAME,
  ANDROID_RELEASE_TAG,
  LINUX_ALIAS_ASSET_NAMES,
  LINUX_FEED_NAMES,
  LINUX_RELEASE_TAG,
  WINDOWS_ALIAS_ASSET_NAMES,
  WINDOWS_FEED_NAMES,
  WINDOWS_RELEASE_TAG,
} from "../../packages/config/src/public-mac-release.mjs";
import {
  deriveAndroidVersionCode,
  parseReleaseVersion,
} from "../../packages/config/src/release-version.mjs";
import { privateDirectory } from "./release-review.mjs";
import { REQUIRED_DESKTOP_ARCHES } from "./release-version-parity.mjs";

const desktopRequire = createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);

const { parse } = desktopRequire("yaml");

const { Open: zip } = desktopRequire("unzipper");

const execute = promisify(execFile);

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function requireMatch(ok, label) {
  if (!ok) throw new Error("Missing or mismatched companion " + label);
}

async function sourceFile(path) {
  const info = await lstat(path);
  requireMatch(
    info.isFile() &&
      info.uid === process.getuid() &&
      !(info.mode & 0o022) &&
      (await realpath(path)) === path &&
      info.size > 0,
    "source file",
  );

  return info;
}

async function metadata(path) {
  requireMatch((await sourceFile(path)).size <= 64 * 1024, "metadata size");

  return readFile(path);
}

export async function hashAsset(path) {
  const info = await sourceFile(path);
  const digest = createHash("sha256");
  const checksum = createHash("sha512");
  const header = Buffer.alloc(20);
  let size = 0;

  for await (const chunk of createReadStream(path)) {
    if (size < header.length) chunk.copy(header, size);
    digest.update(chunk);
    checksum.update(chunk);
    size += chunk.length;
  }

  requireMatch(size === info.size, "asset size");

  return {
    size,
    sha256: digest.digest("hex"),
    sha512: checksum.digest("base64"),
    header,
  };
}

async function extract(path, tag, arch) {
  const windows = tag === WINDOWS_RELEASE_TAG;

  const args = windows
    ? [
        "-tNsis",
        path,
        "$PLUGINSDIR/app-" + (arch === "x64" ? "64" : "arm64") + ".zip",
      ]
    : ["-tSquashFS", path, "omnyo"];

  const archive = spawn("7zz", ["x", "-so", ...args], {
    timeout: 120_000,
    stdio: ["ignore", "pipe", "ignore"],
  });

  const digest = createHash("sha256");
  const header = Buffer.alloc(4096);
  let size = 0;

  async function readApp(stream) {
    for await (const chunk of stream) {
      if (size < header.length) chunk.copy(header, size);
      size += chunk.length;
      digest.update(chunk);
    }
  }

  async function readZip() {
    const { files } = await zip.buffer(await buffer(archive.stdout));
    const entries = files.filter((entry) => entry.path === "Omnyo.exe");
    requireMatch(entries.length === 1, "unique Windows executable");
    await readApp(entries[0].stream());
  }

  try {
    const [[code]] = await Promise.all([
      once(archive, "close"),
      windows ? readZip() : readApp(archive.stdout),
    ]);

    requireMatch(code === 0 && size > 0, tag + " extraction");
  } finally {
    if (archive.exitCode === null) archive.kill();
  }

  return { header: header.subarray(0, size), sha256: digest.digest("hex") };
}

function elf(header, arch) {
  return (
    header.length >= 20 &&
    header.subarray(0, 6).toString("hex") === "7f454c460201" &&
    header.readUInt16LE(18) === (arch === "arm64" ? 183 : 62)
  );
}

function pe(header, arch) {
  if (header.length < 64 || header.readUInt16LE(0) !== 0x5a4d) return false;
  const offset = header.readUInt32LE(60);

  return (
    offset + 6 <= header.length &&
    header.readUInt32LE(offset) === 0x4550 &&
    header.readUInt16LE(offset + 4) === (arch === "arm64" ? 0xaa64 : 0x8664)
  );
}

function certificate(value) {
  const normalized = value?.replaceAll(":", "").toLowerCase();
  requireMatch(
    /^[a-f0-9]{64}$/u.test(normalized),
    "Android signing certificate (OMNYO_ANDROID_CERT_SHA256)",
  );

  return normalized;
}

async function inspectApk(path) {
  const options = { timeout: 60_000 };

  const [signature, badging] = await Promise.all([
    execute("apksigner", ["verify", "--print-certs", path], options),
    execute("aapt", ["dump", "badging", path], options),
  ]);

  const signers = [
    ...signature.stdout.matchAll(
      /^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$/gimu,
    ),
  ];

  const identity =
    /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/mu.exec(
      badging.stdout,
    );

  requireMatch(
    signers.length === 1 &&
      identity &&
      /^native-code: 'arm64-v8a'\s*$/mu.test(badging.stdout),
    "signed arm64 APK",
  );

  return {
    certSha256: signers[0][1],
    packageName: identity[1],
    versionCode: Number(identity[2]),
    version: identity[3],
  };
}

function assets(name, alias, feed, bytes, body) {
  const { size, sha256: digest } = bytes;

  return [
    { kind: "immutable", name, size, sha256: digest },
    { kind: "alias", name: alias, size, sha256: digest, source: name },
    { kind: "feed", name: feed, size: body.length, sha256: sha256(body) },
  ];
}

async function android(
  { companionsDir, version, androidCertSha256 },
  receipt,
  effects,
) {
  const name = "omnyo-" + version + "-arm64.apk";
  const path = join(companionsDir, name);

  const expected = certificate(
    androidCertSha256 ?? process.env.OMNYO_ANDROID_CERT_SHA256,
  );

  const versionCode = deriveAndroidVersionCode(version);

  const [body, bytes] = await Promise.all([
    metadata(join(companionsDir, ANDROID_METADATA_NAME)),
    hashAsset(path),
  ]);

  const apk = await effects.inspectApk(path);
  const feed = JSON.parse(body);

  for (const entry of [receipt, feed, apk]) {
    requireMatch(
      entry.version === version &&
        entry.versionCode === versionCode &&
        entry.packageName === ANDROID_PACKAGE_NAME &&
        certificate(entry.certSha256) === expected,
      "APK identity or certificate",
    );
  }

  for (const entry of [receipt, feed]) {
    requireMatch(
      entry.asset === name &&
        entry.alias === ANDROID_ALIAS_ASSET_NAME &&
        entry.abi === "arm64-v8a" &&
        entry.size === bytes.size &&
        entry.sha256 === bytes.sha256,
      "APK metadata",
    );
  }

  if (feed.sourceCommit !== undefined)
    requireMatch(
      feed.sourceCommit === receipt.sourceCommit,
      "Android feed commit",
    );

  return assets(
    name,
    ANDROID_ALIAS_ASSET_NAME,
    ANDROID_METADATA_NAME,
    bytes,
    body,
  );
}

async function desktop(
  { companionsDir, version, commit },
  tag,
  arch,
  row,
  effects,
) {
  const windows = tag === WINDOWS_RELEASE_TAG;

  const alias = (windows ? WINDOWS_ALIAS_ASSET_NAMES : LINUX_ALIAS_ASSET_NAMES)[
    arch
  ];

  const feed = (windows ? WINDOWS_FEED_NAMES : LINUX_FEED_NAMES)[arch];
  const suffix = !windows && arch === "x64" ? "x86_64" : arch;

  const name =
    "omnyo-" + version + "-" + suffix + (windows ? ".exe" : ".AppImage");

  requireMatch(
    row?.name === name && row.alias === alias && row.feed === feed,
    tag + " " + arch + " inventory",
  );
  const path = join(companionsDir, name);

  const [body, bytes] = await Promise.all([
    metadata(join(companionsDir, feed)),
    hashAsset(path),
  ]);

  requireMatch(
    row.sha256 === bytes.sha256 &&
      row.feedSha256 === sha256(body) &&
      (row.size === undefined || row.size === bytes.size),
    name + " digest or size",
  );
  const update = parse(body.toString(), { maxAliasCount: 0 });
  const file = update.files?.[0];
  const app = update.omnyoPrivate;
  requireMatch(
    update.version === version &&
      update.omnyoSourceCommit === commit &&
      Array.isArray(update.files) &&
      update.files.length === 1 &&
      file.url === name &&
      file.sha512 === bytes.sha512 &&
      file.size === bytes.size &&
      app?.platform === tag &&
      app.appId === "dev.omnyo.beta" &&
      app.runtimeVersion === version &&
      (update.path === undefined || update.path === name) &&
      (update.sha512 === undefined || update.sha512 === bytes.sha512),
    feed + " update metadata",
  );

  if (!windows)
    requireMatch(
      elf(bytes.header, arch) &&
        bytes.header.subarray(8, 11).toString("hex") === "414902",
      name + " AppImage architecture",
    );
  const executable = await effects.extract(path, tag, arch);
  requireMatch(
    executable.sha256 === app.executableSha256 &&
      (windows ? pe : elf)(executable.header, arch),
    name + " executable hash or architecture",
  );

  return assets(name, alias, feed, bytes, body);
}

export async function verifyCompanions(
  input,
  effects = { extract, inspectApk },
) {
  const {
    commit,
    version,
    companionsDir,
    windowsReceipt,
    linuxReceipt,
    androidReceipt,
    receiptSha256,
  } = input;

  requireMatch(
    /^[0-9a-f]{40}$/u.test(commit) &&
      parseReleaseVersion(version)?.revision === null,
    "public version or commit",
  );
  requireMatch(
    Boolean(windowsReceipt) === Boolean(linuxReceipt) &&
      (androidReceipt || windowsReceipt),
    "receipt selection (both desktops and/or Android)",
  );
  await privateDirectory(companionsDir);

  const selected = [
    [WINDOWS_RELEASE_TAG, windowsReceipt],
    [LINUX_RELEASE_TAG, linuxReceipt],
    [ANDROID_RELEASE_TAG, androidReceipt],
  ].filter(([, path]) => path);

  return Promise.all(
    selected.map(async ([tag, path]) => {
      requireMatch(dirname(path) === companionsDir, tag + " receipt location");
      const body = await metadata(path);
      const digest = sha256(body);

      if (receiptSha256 !== undefined)
        requireMatch(
          receiptSha256?.[tag] === digest,
          tag + " trusted receipt digest",
        );
      const receipt = JSON.parse(body);
      requireMatch(
        receipt.sourceCommit === commit && receipt.version === version,
        tag + " receipt identity",
      );
      let artifacts;

      if (tag === ANDROID_RELEASE_TAG)
        artifacts = await android(input, receipt, effects);
      else {
        const inventory = Object.keys(receipt.artifacts ?? {});

        for (const arches of [inventory, receipt.arches ?? inventory])
          requireMatch(
            Array.isArray(arches) &&
              arches.length === REQUIRED_DESKTOP_ARCHES.length &&
              REQUIRED_DESKTOP_ARCHES.every((arch) => arches.includes(arch)),
            tag + " architectures",
          );
        artifacts = (
          await Promise.all(
            REQUIRED_DESKTOP_ARCHES.map((arch) =>
              desktop(input, tag, arch, receipt.artifacts[arch], effects),
            ),
          )
        ).flat();
      }

      return { tag, receiptSha256: digest, artifacts };
    }),
  );
}
