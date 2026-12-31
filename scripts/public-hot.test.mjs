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
  checkHotCodeql,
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

test("automatic hot preparation and publication never dispatch a missing scan", async () => {
  const calls = [];

  const github = async (_, args) => {
    calls.push(args);

    if (args.at(-1).endsWith("/status"))
      return { sha: plan.commit, total_count: 0 };

    if (args.at(-1).includes("/check-runs?")) return [{ check_runs: [] }];

    return { workflow_runs: [] };
  };

  for (const options of [
    { prepare: true, "use-codeql-baseline": true },
    { publish: true },
  ]) {
    await assert.rejects(
      checkHotCodeql(plan.commit, options, github),
      /baseline missing/u,
    );
  }

  assert.ok(calls.every((args) => !args.includes("-f")));
  await assert.rejects(
    checkHotCodeql(plan.commit, { prepare: true }, github),
    /Missing CodeQL dispatch ID/u,
  );
  assert.ok(calls.at(-1).includes("ref=main"));
});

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
    { slot: 1 },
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
    fetchPointers: () => [live, null],
  };

  await assert.rejects(publishHotAssets(first, effects), /Unverified asset/u);
  assert.deepEqual(writes, [["upload", "public-hot", join(out, asset)]]);
  effects.releaseAssets = () => new Set([asset]);
  effects.fetchHotAsset = () => {};

  const result = await publishHotAssets(first, effects);
  assert.equal(result.published, approval);
  assert.deepEqual(writes[1], ["upload", "public-hot", join(out, name)]);

  const second = {
    ...first,
    plan: { ...plan, sequence: 2, previous: manifest },
  };

  effects.releaseAssets = () => new Set([asset, name]);
  effects.fetchPointers = () => [{ ...manifest, sequence: 9 }, null];
  await assert.rejects(
    publishHotAssets(second, effects),
    /generation changed/u,
  );
  assert.equal(writes.length, 2);
  effects.fetchPointers = () => [live, null];
  await assert.rejects(
    publishHotAssets({ ...second, approval: "different" }, effects),
    /readback failed/u,
  );
  assert.deepEqual(writes.at(-1), [
    "upload",
    "public-hot",
    join(out, hotPointerName(plan.baseCommit, 1)),
  ]);
});

test("a failed pointer upload leaves the last signed generation readable", async () => {
  const liveName = hotPointerName(plan.baseCommit);
  const names = new Set([liveName, hotAssetName(web.digest)]);
  const secondPlan = { ...plan, sequence: 2, previous: manifest };
  const second = composeHotManifest(secondPlan, web, []);

  const effects = {
    releaseAssets: () => new Set(names),
    requireBaseline: () => {},
    fetchHotAsset: () => {},
    fetchPointers: () => [manifest, null],
    gh: (...args) => {
      if (args.includes("--clobber")) names.delete(args[2].split("/").at(-1));
      throw new Error("interrupted upload");
    },
  };

  await assert.rejects(
    publishHotAssets(
      {
        plan: secondPlan,
        out: "/output",
        approval: hotDigest(hotMessage(second)),
        changed: [],
      },
      effects,
    ),
    /interrupted upload/u,
  );
  assert.ok(names.has(liveName));
});

test("a third publication only replaces the verified inactive pointer", async () => {
  const old = hotPointerName(plan.baseCommit);
  const current = hotPointerName(plan.baseCommit, 1);

  const live = composeHotManifest(
    { ...plan, previous: manifest, sequence: 4 },
    web,
    [],
  );

  const nextPlan = { ...plan, previous: live, sequence: 7 };
  const next = composeHotManifest(nextPlan, web, []);
  const names = new Set([current, old]);
  const stale = [manifest, live];

  const options = {
    plan: nextPlan,
    out: "/output",
    approval: hotDigest(hotMessage(next)),
    changed: [],
  };

  const effects = {
    releaseAssets: () => new Set(names),
    requireBaseline: () => {},
    fetchPointers: () => stale,
    gh: (...args) => {
      assert.deepEqual(args, [
        "upload",
        "public-hot",
        join("/output", old),
        "--clobber",
      ]);
      names.delete(old);
      stale[0] = null;
      throw new Error("interrupted upload");
    },
  };

  await assert.rejects(
    publishHotAssets(options, effects),
    /interrupted upload/u,
  );
  assert.equal(stale[1], live);
  assert.ok(names.has(current));
  effects.gh = (...args) => {
    assert.deepEqual(args, ["upload", "public-hot", join("/output", old)]);
    stale[0] = next;
  };

  const result = await publishHotAssets(options, effects);
  assert.equal(result.sequence, 7);
  assert.equal(stale[1], live);
});

test("inconsistent signed pointer and release listings stop publication", async () => {
  const current = hotPointerName(plan.baseCommit);
  const nextPlan = { ...plan, previous: manifest, sequence: 7 };
  const next = composeHotManifest(nextPlan, web, []);

  const opts = {
    plan: nextPlan,
    out: "/output",
    approval: hotDigest(hotMessage(next)),
    changed: [],
  };

  await assert.rejects(
    publishHotAssets(opts, {
      releaseAssets: () =>
        new Set([current, hotPointerName(plan.baseCommit, 1)]),
      requireBaseline: () => {},
      fetchPointers: () => [manifest, null],
      gh: () => assert.fail("must not write pointers"),
    }),
    /pointer state changed/u,
  );
});

test("schema 2 manifest signs, verifies, retains runtime overlay, and keeps schema 1 valid", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });

  const runtime = {
    sourceCommit: plan.commit,
    digest: "4".repeat(64),
    size: 1024,
    nodeAbi: "137",
    protocolVersion: 274,
    runtimeCompatHash: "5".repeat(64),
  };

  const v2 = composeHotManifest({ ...plan, runtime: true }, null, [], runtime);

  assert.equal(v2.schema, 2);
  assert.deepEqual(v2.runtime, runtime);
  assert.ok(
    hotMessage(v2).toString("utf8").startsWith("omnyo-public-hot-v2\n"),
  );
  assert.ok(
    hotMessage(manifest).toString("utf8").startsWith("omnyo-public-hot-v1\n"),
  );

  const v2Approval = hotDigest(hotMessage(v2));
  const signedV2 = signPublicHot(v2, v2Approval, pem, [publicKey]);
  assert.deepEqual(
    verifyHotManifest(signedV2, plan.baseCommit, [publicKey]),
    v2,
  );

  const validated = validatePrepared(
    { ...plan, web: false, runtime: true, plugins: [] },
    v2,
    v2Approval,
  );

  assert.deepEqual(validated.changed, [runtime]);

  const retained = composeHotManifest(
    { ...plan, sequence: 2, previous: v2, web: true, runtime: false },
    web,
    [],
    null,
  );

  assert.equal(retained.schema, 2);
  assert.deepEqual(retained.runtime, runtime);
  assert.deepEqual(retained.web, web);
});
