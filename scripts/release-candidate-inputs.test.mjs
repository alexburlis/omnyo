import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sha256, verifyCompanions } from "./lib/release-candidate-inputs.mjs";

const commit = "a".repeat(40);

const version = "1.2.3";

const androidCertSha256 = "b".repeat(64);

function executable(tag, arch) {
  const header = Buffer.alloc(96);

  if (tag === "windows") {
    header.write("MZ");
    header.writeUInt32LE(64, 60);
    header.write("PE", 64);
    header.writeUInt16LE(arch === "x64" ? 0x8664 : 0xaa64, 68);
  } else {
    header.write("7f454c4602010100414902", 0, "hex");
    header.writeUInt16LE(arch === "x64" ? 62 : 183, 18);
  }

  return header;
}

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "companion-test-")));
  t.after(() => rm(dir, { recursive: true }));

  const input = {
    commit,
    version,
    companionsDir: dir,
    receiptSha256: {},
    androidCertSha256,
  };

  const save = async (tag, receipt) => {
    const data = JSON.stringify(receipt);
    const path = join(dir, tag + ".json");
    await writeFile(path, data);
    input[tag + "Receipt"] = path;
    input.receiptSha256[tag] = sha256(data);
  };

  const receipts = {};

  for (const tag of ["windows", "linux"]) {
    const windows = tag === "windows";
    const artifacts = {};

    for (const arch of ["x64", "arm64"]) {
      const ext = windows ? ".exe" : ".AppImage";

      const alias =
        "Omnyo-" + (windows ? "Windows" : "Linux") + "-" + arch + ext;

      const name =
        "omnyo-" +
        version +
        "-" +
        (!windows && arch === "x64" ? "x86_64" : arch) +
        ext;

      const feed =
        "public-beta" +
        (windows ? "" : "-linux") +
        (arch === "x64" ? "" : "-arm64") +
        ".yml";

      const payload = executable(tag, arch);

      const file = {
        url: name,
        size: payload.length,
        sha512: createHash("sha512").update(payload).digest("base64"),
      };

      const app = {
        appId: "dev.omnyo.beta",
        platform: tag,
        runtimeVersion: version,
        executableSha256: sha256(payload),
      };

      const body = JSON.stringify({
        version,
        files: [file],
        omnyoPrivate: app,
        omnyoSourceCommit: commit,
      });

      await writeFile(join(dir, name), payload);
      await writeFile(join(dir, feed), body);
      artifacts[arch] = {
        alias,
        name,
        feed,
        sha256: sha256(payload),
        feedSha256: sha256(body),
      };
    }

    receipts[tag] = { version, sourceCommit: commit, artifacts };
    await save(tag, receipts[tag]);
  }

  const apk = "signed apk";

  const meta = {
    asset: "omnyo-1.2.3-arm64.apk",
    alias: "Omnyo-Android.apk",
    size: apk.length,
    sha256: sha256(apk),
    abi: "arm64-v8a",
    packageName: "com.omnyohq.app",
    versionCode: 102003,
    version,
    certSha256: androidCertSha256,
  };

  await writeFile(join(dir, meta.asset), apk);
  receipts.android = { ...meta, sourceCommit: commit };
  await writeFile(join(dir, "latest.json"), JSON.stringify(receipts.android));
  await save("android", receipts.android);

  const effects = {
    inspectApk: async () => meta,
    extract: async (path, tag, arch) => {
      const header = executable(tag, arch);

      return { header, sha256: sha256(header) };
    },
  };

  return { input, effects, receipts, save, dir };
}

test("binds both architectures and the Android app to the exact trusted receipts", async (t) => {
  const { input, effects } = await fixture(t);
  const groups = await verifyCompanions(input, effects);
  assert.deepEqual(
    groups.map((g) => [g.tag, g.artifacts.length]),
    [
      ["windows", 6],
      ["linux", 6],
      ["android", 3],
    ],
  );

  for (const tag of ["windows", "linux", "android"]) {
    const alone = {
      ...input,
      windowsReceipt: undefined,
      linuxReceipt: undefined,
      androidReceipt: undefined,
      [tag + "Receipt"]: input[tag + "Receipt"],
    };

    assert.deepEqual(
      (await verifyCompanions(alone, effects)).map((group) => group.tag),
      [tag],
    );
  }

  await assert.rejects(
    verifyCompanions(
      {
        ...input,
        linuxReceipt: undefined,
        windowsReceipt: undefined,
        androidReceipt: undefined,
      },
      effects,
    ),
    /selection/u,
  );
  await assert.rejects(
    verifyCompanions({ ...input, receiptSha256: {} }, effects),
    /trusted/u,
  );
  await assert.rejects(
    verifyCompanions({ ...input, commit: "b".repeat(40) }, effects),
    /identity/u,
  );
  await assert.rejects(
    verifyCompanions({ ...input, androidCertSha256: "c".repeat(64) }, effects),
    /certificate/u,
  );
});

test("requires the exact source commit in new Android feeds", async (t) => {
  const { input, effects, dir, receipts } = await fixture(t);

  const mobile = {
    ...input,
    linuxReceipt: undefined,
    windowsReceipt: undefined,
  };

  for (const sourceCommit of [undefined, commit.slice(0, 12), "b".repeat(40)]) {
    await writeFile(
      join(dir, "latest.json"),
      JSON.stringify({ ...receipts.android, sourceCommit }),
    );
    await assert.rejects(
      verifyCompanions(mobile, effects),
      /Android feed commit/u,
    );
  }
});

test("rejects absent source and partial architecture inventories even with updated pins", async (t) => {
  const { input, effects, receipts, save } = await fixture(t);
  await save("windows", { ...receipts.windows, sourceCommit: undefined });
  await assert.rejects(verifyCompanions(input, effects), /identity/u);
  await save("windows", receipts.windows);
  delete receipts.linux.artifacts.arm64;
  await save("linux", receipts.linux);
  await assert.rejects(verifyCompanions(input, effects), /architectures/u);
});

test("checks the actual embedded executable and signed APK identity", async (t) => {
  const { input, effects } = await fixture(t);

  const extract = async (path, tag, arch) => ({
    ...(await effects.extract(path, tag, arch)),
    header: executable(tag, "x64"),
  });

  await assert.rejects(
    verifyCompanions(input, { ...effects, extract }),
    /architecture/u,
  );

  for (const patch of [
    { packageName: "com.example.app" },
    { versionCode: 3 },
    { certSha256: "0".repeat(64) },
  ]) {
    const inspectApk = async () => ({
      ...(await effects.inspectApk()),
      ...patch,
    });

    await assert.rejects(
      verifyCompanions(input, { ...effects, inspectApk }),
      /APK identity/u,
    );
  }
});

test("parses metadata independently of trusted hashes and rejects later binary changes and symlinks", async (t) => {
  const { input, effects, dir, receipts, save } = await fixture(t);
  const row = receipts.windows.artifacts.arm64;
  const path = join(dir, row.feed);
  const body = JSON.parse(await readFile(path));
  body.files[0].size++;
  await writeFile(path, JSON.stringify(body));
  row.feedSha256 = sha256(JSON.stringify(body));
  await save("windows", receipts.windows);
  await assert.rejects(verifyCompanions(input, effects), /update metadata/u);

  const mobile = {
    ...input,
    linuxReceipt: undefined,
    windowsReceipt: undefined,
  };

  const apk = join(dir, receipts.android.asset);
  await writeFile(apk, "mutatedapk");
  await assert.rejects(verifyCompanions(mobile, effects), /APK metadata/u);
  await unlink(apk);
  await symlink(path, apk);
  await assert.rejects(verifyCompanions(mobile, effects), /source file/u);
});
