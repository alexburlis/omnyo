import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import {
  hotAssetName,
  hotPointerName,
  hotDigest,
  hotMessage,
  verifyHotManifest,
} from "../packages/host-daemon-contract/src/public-hot-update.ts";
import {
  composeHotManifest,
  publishHotAssets,
  packageWeb,
  readPluginFiles,
  validatePrepared,
} from "./public-hot.mjs";
import { signPublicHot } from "./sign-public-hot.mjs";

const plan = {
  baseCommit: "a".repeat(40),
  commit: "b".repeat(40),
  sequence: 1,
  compatibilityHash: "1".repeat(64),
  web: true,
  plugins: [],
};

const web = { sourceCommit: plan.commit, digest: "2".repeat(64), size: 5 };

const manifest = composeHotManifest(plan, web, []);

const approval = hotDigest(hotMessage(manifest));

test("approval and pinned signature bind the web payload, runtime, plugins and sequence", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  const signed = signPublicHot(manifest, approval, pem, [publicKey]);
  assert.deepEqual(
    verifyHotManifest(signed, plan.baseCommit, [publicKey]),
    manifest,
  );
  assert.throws(() => signPublicHot(manifest, "bad", pem, [publicKey]));
  assert.throws(() => signPublicHot(manifest, approval, pem));
  assert.throws(() => verifyHotManifest(signed, plan.commit, [publicKey]));

  for (const change of [
    { sequence: 2 },
    { compatibilityHash: "0".repeat(64) },
    { web: null },
    { plugins: [{ id: "canvas", ...web }] },
  ]) {
    assert.throws(() =>
      verifyHotManifest(
        { ...signed, manifest: { ...manifest, ...change } },
        plan.baseCommit,
        [publicKey],
      ),
    );
  }
});

test("incremental publication retains skipped generations and cannot replace unplanned bytes", () => {
  const next = {
    ...plan,
    commit: "c".repeat(40),
    sequence: 3,
    web: false,
    plugins: ["standalone-plugins/chat-topics"],
    previous: manifest,
  };

  const plugin = {
    id: "chat-topics",
    sourceCommit: next.commit,
    digest: "3".repeat(64),
    size: 12,
  };

  const update = composeHotManifest(next, null, [plugin]);
  assert.deepEqual(update.web, web);
  assert.deepEqual(
    validatePrepared(next, update, hotDigest(hotMessage(update))).changed,
    [plugin],
  );
  const changed = { ...update, web: null };
  assert.throws(() =>
    validatePrepared(next, changed, hotDigest(hotMessage(changed))),
  );
  assert.throws(() => validatePrepared(next, update, approval));
  const later = composeHotManifest({ ...next, previous: update }, web, []);
  assert.deepEqual(later.plugins, [plugin]);
});

test("web output is pinned to the compiled runtime hash and excludes source maps", async (t) => {
  const dist = await mkdtemp(join(tmpdir(), "hot-assets-"));
  const out = await mkdtemp(join(tmpdir(), "hot-output-"));
  t.after(() =>
    Promise.all(
      [dist, out].map((path) => rm(path, { recursive: true, force: true })),
    ),
  );
  await writeFile(
    join(dist, "index.html"),
    '<meta name="omnyo-web-source" content="' + plan.commit + '">',
  );
  await writeFile(join(dist, "shell.js.map"), "source map");
  const ref = await packageWeb(plan, out, dist);
  const bytes = await readFile(join(out, hotAssetName(ref.digest)));
  assert.equal(hotDigest(bytes), ref.digest);
  const payload = JSON.parse(gunzipSync(bytes));
  assert.equal(payload.build.compatibilityHash, plan.compatibilityHash);
  assert.equal(payload.build.sourceCommit, plan.commit);
  assert.equal(payload.contents.length, 1);
  assert.equal(
    payload.build.files[0].sha256,
    hotDigest(Buffer.from(payload.contents[0], "base64")),
  );
});

test("plugin packaging rejects symbolic links and files outside the bundle", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hot-plugin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "package.json"), "{}");
  assert.equal((await readPluginFiles(dir)).length, 1);
  await symlink(dir, join(dir, "link"), "junction");
  await assert.rejects(readPluginFiles(dir), /Unsafe bundled/u);
});

test("publication verifies all uploads before pointer replacement and requires signed readback", async () => {
  const out = "/output";

  const first = {
    plan: { ...plan, previous: null },
    approval,
    changed: [web],
    out,
  };

  const name = hotPointerName(plan.baseCommit);
  const asset = hotAssetName(web.digest);
  const writes = [];
  let live = null;

  const effects = {
    releaseAssets: () => new Set(),
    gh: (...args) => {
      writes.push(args);

      if (args[2] === join(out, name)) live = manifest;
    },
    requireBaseline: () => {},
    fetchHotAsset: () => {
      throw new Error("Unverified asset");
    },
    fetchManifest: () => live,
  };

  await assert.rejects(publishHotAssets(first, effects), /Unverified asset/u);
  assert.deepEqual(writes, [["upload", "public-hot", join(out, asset)]]);
  effects.releaseAssets = () => new Set([asset]);
  effects.fetchHotAsset = () => {};

  const result = await publishHotAssets(first, effects);
  assert.equal(result.published, approval);
  assert.deepEqual(writes[1], ["upload", "public-hot", join(out, name)]);
  const second = { ...first, plan: { ...plan, previous: manifest } };
  effects.releaseAssets = () => new Set([asset, name]);
  effects.fetchManifest = () => ({ ...manifest, sequence: 9 });
  await assert.rejects(
    publishHotAssets(second, effects),
    /generation changed/u,
  );
  assert.equal(writes.length, 2);
  effects.fetchManifest = () => live;
  await assert.rejects(
    publishHotAssets({ ...second, approval: "different" }, effects),
    /readback failed/u,
  );
  assert.deepEqual(writes.at(-1), [
    "upload",
    "public-hot",
    join(out, name),
    "--clobber",
  ]);
});
