import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
  readFile,
  symlink,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { candidate } from "./release-candidate.mjs";
import { macArgs } from "./lib/release-candidate-channels.mjs";
import { readJson, writeJson } from "./lib/release-review.mjs";

async function setup(t) {
  const out = await realpath(await mkdtemp(join(tmpdir(), "candidate-")));
  t.after(() => rm(out, { recursive: true, force: true }));
  const commit = "a".repeat(40);

  const channel = {
    id: "omnyo-landing",
    status: "required",
    baseline: "c".repeat(40),
  };

  const plan = { version: "1.2.3", channels: [channel] };
  const inputs = join(out, "requested.json");

  const source = {
    version: plan.version,
    destinations: [channel.id],
    checkout: out,
  };

  await writeJson(inputs, source);
  const options = { out, inputs, commit, "approve-prepare": true };
  const calls = [];

  const e = {
    now: () => 123,
    checks: async () => {
      calls.push("checks");
    },
    observe: async () => ({ tree: "b".repeat(40), plan }),
    prepare: async ({ dir }) => {
      calls.push("prepare");
      await writeFile(join(dir, "artifact"), "prepared", { flag: "wx" });
    },
    verify: async ({ dir }) => {
      calls.push("verify");

      return { artifact: await readFile(join(dir, "artifact"), "utf8") };
    },
  };

  return { e, calls, options, inputs, source, channel, plan, out };
}

test("revalidates in a fresh driver without any rebuild, rejects changed bytes and missing evidence", async (t) => {
  const { out, e, calls, options } = await setup(t);
  assert.equal((await candidate("status", { out }, e)).phase, "absent");
  const first = await candidate("refresh", options, e);
  assert.equal(first.phase, "ready");
  assert.equal(calls[0], "checks");
  assert.match(first.generation, /^[a-f0-9]{64}$/u);
  const second = await candidate("refresh", options, e);
  assert.equal(second.generation, first.generation);
  const { candidate: fresh } = await import("./release-candidate.mjs?restart");
  assert.equal(
    (await fresh("status", { out }, e)).generation,
    first.generation,
  );
  assert.equal(calls.filter((s) => s === "prepare").length, 1);
  assert.equal(calls.filter((s) => s === "verify").length, 3);
  await writeFile(join(first.directory, "artifact"), "changed");
  const stale = await fresh("status", { out }, e);
  assert.equal(stale.reusable, false);
  assert.match(stale.reason, /bytes/u);
  await unlink(join(first.directory, "generation.json"));
  assert.equal((await fresh("status", { out }, e)).reusable, false);
});

test("in-flight identical request joins before artifact hashes, superseded writer cannot restore old main", async (t) => {
  const { out, e, options } = await setup(t);
  const { promise: started, resolve: signal } = Promise.withResolvers();
  const { promise: held, resolve: release } = Promise.withResolvers();

  const first = candidate("refresh", options, {
    ...e,
    prepare: async (ctx) => {
      signal();
      await held;
      await e.prepare(ctx);
    },
  });

  await started;
  const joined = await candidate("refresh", options, e);
  assert.equal(joined.phase, "preparing");
  assert.match(joined.reason, /Joined/u);

  const next = await candidate(
    "refresh",
    { ...options, commit: "d".repeat(40) },
    e,
  );

  assert.equal(next.phase, "ready");
  release();
  assert.equal((await first).phase, "stale");
  assert.equal((await candidate("status", { out }, e)).commit, next.commit);
});

test("pending scan preserves prepared bytes, unavailable checks and channel drift block reuse", async (t) => {
  const { out, e, calls, options, channel } = await setup(t);

  const pending = await candidate("refresh", options, {
    ...e,
    checks: async () => {
      throw new Error("CodeQL scan missing or pending");
    },
  });

  assert.equal(pending.phase, "awaiting-checks");
  const ready = await candidate("status", { out }, e);
  assert.equal(ready.reusable, true);

  const failed = await candidate(
    "status",
    { out },
    {
      ...e,
      checks: async () => {
        throw new Error("checks failed");
      },
    },
  );

  assert.equal(failed.phase, "blocked");
  channel.baseline = "d".repeat(40);
  assert.equal((await candidate("status", { out }, e)).phase, "stale");
  assert.equal(calls.filter((s) => s === "prepare").length, 1);
  const updated = await candidate("refresh", options, e);
  assert.notEqual(updated.directory, ready.directory);
  channel.status = "skip";
  assert.equal((await candidate("status", { out }, e)).reusable, false);
});

test("resume only same generation after interrupted Apple work and require explicit preparation scope", async (t) => {
  const { out, e, options, source, inputs, plan } = await setup(t);
  await assert.rejects(
    candidate("refresh", { ...options, "approve-prepare": false }, e),
    /approve-prepare/u,
  );
  await assert.rejects(candidate("publish", options, e), /Only refresh/u);

  const wrongTree = await candidate("refresh", options, e, {
    commit: options.commit,
    tree: "e".repeat(40),
    plan,
  });

  assert.equal(wrongTree.phase, "blocked");

  const interrupted = await candidate("refresh", options, {
    ...e,
    prepare: async ({ dir }) => {
      await writeJson(join(dir, "notary-submission.json"), { id: 1 });
      throw new Error("interrupted");
    },
  });

  assert.equal(interrupted.phase, "blocked");
  assert.equal((await candidate("status", { out }, e)).phase, "blocked");

  const resumed = await candidate("refresh", options, {
    ...e,
    prepare: async (ctx) => {
      assert.equal(
        (await readJson(join(ctx.dir, "notary-submission.json"))).id,
        1,
      );
      await e.prepare(ctx);
    },
  });

  assert.equal(resumed.directory, interrupted.directory);
  await writeJson(inputs, { ...source, command: "deploy" });
  assert.equal((await candidate("refresh", options, e)).phase, "blocked");
  const sealed = join(resumed.directory, "generation.json");
  await unlink(sealed);
  await symlink(inputs, sealed);
  assert.equal((await candidate("status", { out }, e)).phase, "blocked");
});

test("mobile-only and hot-only keep exact destinations, missing job or receipt pins fail before work", async (t) => {
  const { source, options, e, inputs, plan, out, calls } = await setup(t);
  source.destinations = ["internal-testflight-ios", "public-android"];
  plan.channels = source.destinations.map((id) => ({ id, status: "required" }));
  await writeJson(inputs, source);
  assert.match(
    (await candidate("refresh", options, e)).reason,
    /android receipt/u,
  );

  const mobile = {
    ...source,
    companionsDir: out,
    androidReceipt: join(out, "android.json"),
    receiptSha256: { android: "f".repeat(64) },
  };

  await writeJson(inputs, mobile);
  assert.match((await candidate("refresh", options, e)).reason, /iOS job/u);
  assert.equal(calls.length, 0);
  mobile.iosJob = join(out, "job.json");
  await writeJson(mobile.iosJob, {
    id: "ios-7",
    iosBuild: 7,
    sourceCommit: options.commit,
  });
  await writeJson(inputs, mobile);
  const result = await candidate("refresh", options, e);
  assert.equal(result.iosBuild, 7);
  assert.deepEqual(result.destinations, source.destinations);
  await writeJson(mobile.iosJob, {
    id: "ios-8",
    iosBuild: 8,
    sourceCommit: options.commit,
  });
  assert.equal((await candidate("status", { out }, e)).phase, "stale");
  source.destinations = ["public-hot"];
  plan.channels = [{ id: "public-hot", status: "required" }];
  await writeJson(inputs, source);

  const hot = await candidate("refresh", options, {
    ...e,
    verify: async () => ({ hotDigest: "a".repeat(64) }),
  });

  assert.deepEqual(hot.destinations, ["public-hot"]);
  assert.notEqual(hot.directory, result.directory);
});

test("compiled preparation and readiness bind the same companion paths and flags, signing only during prepare", () => {
  const inputs = {
    version: "1.2.3",
    credentialOverlay: "/notary",
    hostSigningOverlay: "/signing",
    windowsReceipt: "/windows",
    linuxReceipt: "/linux",
    androidReceipt: "/android",
    iosJob: "/job",
  };

  const ctx = {
    inputs,
    dir: "/private",
    commit: "a".repeat(40),
    plan: {
      channels: [
        { id: "internal-testflight-ios", status: "required" },
        {
          id: "omnyo-relay",
          route: "upload-public-assets",
          status: "required",
        },
      ],
    },
  };

  const ready = macArgs(ctx, "ready");
  const prepare = macArgs(ctx, "prepare");
  assert.deepEqual(prepare.slice(2, -4), ready.slice(2));
  assert.equal(ready[ready.indexOf("--output-dir") + 1], join(ctx.dir, "mac"));

  for (const flag of ["--relay-assets", "/job"])
    assert.ok(ready.includes(flag));
  assert.ok(!ready.includes("/notary"));

  for (const path of ["/android", "/windows", "/linux"])
    assert.ok(!ready.includes(path));
  ctx.plan.channels = [{ id: "public-windows", status: "required" }];
  const windows = macArgs(ctx, "ready");
  assert.ok(
    windows.includes("/windows") &&
      !windows.includes("/linux") &&
      !windows.includes("/job"),
  );
});

test("approved producer joins before receipt hashes exist and wait is prepare-only", async (t) => {
  const { out, inputs, source, plan, options, e } = await setup(t);
  source.destinations = ["public-mac", "public-windows", "public-linux"];
  plan.channels = source.destinations.map((id) => ({ id, status: "required" }));
  Object.assign(source, {
    waitForCompanions: true,
    windowsReceipt: join(out, "windows.json"),
    linuxReceipt: join(out, "linux.json"),
    companionsDir: out,
    credentialOverlay: "/notary",
    hostSigningOverlay: "/host",
  });
  await writeJson(inputs, source);
  assert.match(
    (await candidate("refresh", options, e)).reason,
    /approved desktop companion job/u,
  );
  source.companionJob = "reviewed-job";
  await writeJson(inputs, source);

  const pending = await candidate("refresh", options, {
    ...e,
    prepare: async (ctx) => {
      assert.ok(macArgs(ctx, "prepare").includes("--wait-for-companions"));
      assert.ok(!macArgs(ctx, "ready").includes("--wait-for-companions"));
      throw new Error("awaiting companion producer");
    },
  });

  assert.equal(pending.reason, "awaiting companion producer");
  source.companionJob = "different-job";
  await writeJson(inputs, source);
  assert.equal((await candidate("status", options, e)).phase, "stale");
});

test("existing relay manifest writer and byte readback agree, changed assets block reuse", async (t) => {
  const { mkdir } = await import("node:fs/promises");
  const { run, root } = await import("./lib/release-review.mjs");

  const { verifyLiveAssets } =
    await import("./lib/release-candidate-channels.mjs");

  const { out } = await setup(t);
  await mkdir(join(out, "assets"));
  await writeFile(join(out, "assets/app.js"), "test");
  await writeFile(
    join(out, "index.html"),
    '<script type="module" src="/assets/app.js"></script>',
  );
  await run(root, process.execPath, [
    "scripts/write-public-asset-manifest.mjs",
    "--dist",
    out,
  ]);
  const baseline = "e".repeat(40);

  const ctx = {
    inputs: {
      relayManifest: join(out, "manifest.json"),
      relayBaseline: baseline,
    },
    plan: { channels: [{ id: "omnyo-relay", baseline, status: "required" }] },
  };

  assert.match(
    await verifyLiveAssets(ctx, async () => new Response("test")),
    /^[a-f0-9]{64}$/u,
  );
  await assert.rejects(
    verifyLiveAssets(ctx, async () => new Response("drift")),
    /mismatch/u,
  );
});

test("build-only routing does not run release plan strings or dispatch a Mac build for hosted, mobile or hot", async (t) => {
  const { mkdir } = await import("node:fs/promises");

  const { prepareChannels } =
    await import("./lib/release-candidate-channels.mjs");

  const { out, source, options } = await setup(t);
  const calls = [];

  const io = {
    companions: async () => [],
    ensureReleaseScan: async () => calls.push("scan"),
    queue: async (_cwd, fn) => fn(),
    ios: async (_ctx, verifyOnly) => calls.push(["ios", verifyOnly]),
    heavy: async (_cwd, _bin, args) => calls.push(args.slice(0, 2)),
    stage: async (_ctx, id, dir) => {
      calls.push(id);
      await mkdir(dir);
      await writeFile(join(dir, "dist"), "staged");
    },
  };

  const ctx = { inputs: source, dir: out, commit: options.commit };

  const run = (ids) =>
    prepareChannels(
      {
        ...ctx,
        plan: {
          channels: ids.map((id) => ({
            id,
            status: "required",
            command: "deploy",
          })),
        },
      },
      io,
    );

  await run(["internal-testflight-ios", "public-android"]);
  await run(["public-hot"]);
  await run(["omnyo-landing", "omnyo-demo", "omnyo-relay"]);
  assert.deepEqual(calls, [
    "scan",
    ["ios", false],
    ["scripts/public-hot.mjs", "--prepare"],
    "scan",
    "omnyo-landing",
    "omnyo-demo",
    "omnyo-relay",
  ]);
  assert.throws(() => macArgs(ctx, "publish"), /cannot publish/u);
});

test("rejects pointer-only version spoofing and live plan drift during verification", async (t) => {
  const { out, channel, options, e } = await setup(t);

  const changed = await candidate("refresh", options, {
    ...e,
    verify: async (ctx) => {
      channel.baseline = "f".repeat(40);

      return e.verify(ctx);
    },
  });

  assert.equal(changed.phase, "stale");
  assert.equal(changed.reusable, false);
  const pointer = join(out, "current.json");
  await writeJson(pointer, { ...(await readJson(pointer)), version: "9.9.9" });
  await assert.rejects(
    candidate("status", { out }, e),
    /input record changed/u,
  );
});

test("status --inspect-only never mutates current.json, creates writer.lock, or runs hooks", async (t) => {
  const { out, options, e } = await setup(t);
  let hookCalls = 0;

  const noHooks = {
    now: () => 0,
    observe: async () => {
      hookCalls++;
      throw new Error("must not call observe");
    },
    checks: async () => {
      hookCalls++;
      throw new Error("must not call checks");
    },
    prepare: async () => {
      hookCalls++;
      throw new Error("must not call prepare");
    },
    verify: async () => {
      hookCalls++;
      throw new Error("must not call verify");
    },
  };

  const absent = await candidate(
    "status",
    { out, "inspect-only": true },
    noHooks,
  );

  assert.equal(absent.phase, "absent");
  assert.equal(absent.inspectOnly, true);
  await assert.rejects(stat(join(out, "writer.lock")), /ENOENT/);

  const first = await candidate("refresh", options, e);
  assert.equal(first.phase, "ready");
  const pointer = join(out, "current.json");
  const beforeStat = await stat(pointer);
  const beforeText = await readFile(pointer, "utf8");

  await mkdir(join(first.directory, "mac"), { recursive: true });
  await writeFile(
    join(first.directory, "mac", "notary-submission.json"),
    JSON.stringify({ state: "submitting", id: "notary-123" }),
  );

  const inspected = await candidate(
    "status",
    { out, commit: options.commit, "inspect-only": true },
    noHooks,
  );

  assert.equal(inspected.inspectOnly, true);
  assert.equal(inspected.phase, "ready");
  assert.equal(inspected.reusable, true);
  assert.equal(inspected.producerActive, false);
  assert.equal(inspected.notaryState, "submitting");
  assert.equal(inspected.notaryId, "notary-123");

  const genPath = join(first.directory, "generation.json");
  const originalGen = await readFile(genPath, "utf8");
  const parsedGen = JSON.parse(originalGen);
  await writeFile(
    genPath,
    JSON.stringify({ ...parsedGen, proof: { artifact: "tampered" } }),
  );
  assert.equal(
    (
      await candidate(
        "status",
        { out, commit: options.commit, "inspect-only": true },
        noHooks,
      )
    ).reusable,
    false,
  );
  await writeFile(genPath, JSON.stringify({ ...parsedGen, proof: null }));
  assert.equal(
    (
      await candidate(
        "status",
        { out, commit: options.commit, "inspect-only": true },
        noHooks,
      )
    ).reusable,
    false,
  );
  await writeFile(genPath, originalGen);

  const stale = await candidate(
    "status",
    { out, commit: "e".repeat(40), "inspect-only": true },
    noHooks,
  );

  assert.equal(stale.phase, "stale");
  assert.equal(stale.reusable, false);
  assert.equal(stale.notaryState, "submitting");

  assert.equal(hookCalls, 0);
  await assert.rejects(stat(join(out, "writer.lock")), /ENOENT/);
  assert.equal(await readFile(pointer, "utf8"), beforeText);
  assert.equal((await stat(pointer)).mtimeMs, beforeStat.mtimeMs);

  await assert.rejects(
    candidate("refresh", { ...options, "inspect-only": true }, noHooks),
    /only supported with status/u,
  );
});
