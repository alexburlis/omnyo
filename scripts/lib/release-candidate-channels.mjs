import {
  DEFAULT_MAC_PREPARE_LOCAL_MINUTES,
  macPrepareTimeoutMs,
} from "./release-workers.mjs";

export { DEFAULT_MAC_PREPARE_LOCAL_MINUTES };

import { requireDailyProof } from "../daily-native.mjs";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withBuildQueue } from "../build-queue.mjs";
import { prepareIos } from "../prepared-ios.mjs";
import { readReleaseIdentity } from "../public-mac-release.mjs";
import { validatePrepared } from "../public-hot.mjs";
import { readWebSourceCommit } from "../web-build-manifest.mjs";
import {
  hotAssetName,
  hotDigest,
  hotMessage,
} from "../../packages/host-daemon-contract/src/public-hot-update.ts";
import { planPublicHot } from "./public-hot-plan.mjs";
import { ensureReleaseScan } from "./release-codeql.mjs";
import {
  hashAsset,
  sha256,
  verifyCompanions,
} from "./release-candidate-inputs.mjs";
import { assertPreparedVersionParity } from "./release-version-parity.mjs";
import { digest, readJson, runManaged, writeJson } from "./release-review.mjs";

const heavy = (
  cwd,
  command,
  args,
  env = process.env,
  timeoutMs = 30 * 60_000,
  group = undefined,
) => runManaged(cwd, command, args, timeoutMs, env, { group });

const selected = (ctx, id) =>
  ctx.plan.channels.find((c) => c.id === id && c.status === "required");

const hosted = (ctx) =>
  ctx.plan.channels.filter(
    (c) => c.status === "required" && c.id.startsWith("omnyo-"),
  );

const queue = (cwd, fn) =>
  withBuildQueue(
    { label: "candidate-preflight", build: true, cwd },
    (_ticket, _signal, group) => fn(group),
  );

const relayAssets = (ctx) =>
  selected(ctx, "omnyo-relay")?.route === "upload-public-assets";

export function macArgs(ctx, mode) {
  if (!["prepare", "ready"].includes(mode))
    throw new Error("Candidate commands cannot publish");
  const { commit, dir, inputs: i } = ctx;

  const args = [
    "scripts/prepared-release.mjs",
    mode,
    "--commit",
    commit,
    "--version",
    i.version,
    "--output-dir",
    join(dir, "mac"),
  ];

  for (const tag of ["windows", "linux", "android"]) {
    if (selected(ctx, "public-" + tag))
      args.push("--" + tag + "-receipt", i[tag + "Receipt"]);
  }

  if (selected(ctx, "internal-testflight-ios"))
    args.push("--ios-job", i.iosJob);

  if (relayAssets(ctx)) args.push("--relay-assets");

  if (mode === "prepare") {
    if (i.waitForCompanions) args.push("--wait-for-companions");

    if (!i.credentialOverlay || !i.hostSigningOverlay)
      throw new Error("Missing authorized signing overlay references");
    args.push(
      "--credential-overlay",
      i.credentialOverlay,
      "--host-signing-overlay",
      i.hostSigningOverlay,
    );
  }

  return args;
}

async function ios(ctx, verifyOnly) {
  const { inputs, commit } = ctx;

  const identity = await readReleaseIdentity({
    root: inputs.checkout,
    effects: { readText: (path) => readFile(path, "utf8") },
  });

  return prepareIos({
    jobPath: inputs.iosJob,
    identity: { ...identity, sourceCommit: commit },
    verifyOnly,
  });
}

export async function fingerprints(dir) {
  if ((await realpath(dir)) !== dir)
    throw new Error("Expected direct staged directory");
  const files = {};

  for (const entry of await readdir(dir, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (entry.isDirectory()) continue;

    if (!entry.isFile()) throw new Error("Unexpected hosted asset");
    const path = join(entry.parentPath, entry.name);
    files[path.slice(dir.length + 1)] = sha256(await readFile(path));
  }

  if (!Object.keys(files).length) throw new Error("Missing hosted assets");

  return files;
}

export async function stage(ctx, id, directory, group = undefined) {
  const cwd = ctx.inputs.checkout;

  const pnpm = (...args) =>
    heavy(cwd, "pnpm", args, undefined, undefined, group);

  const copy = (from, to) =>
    cp(join(cwd, from), join(directory, to), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("VITE_")),
  );

  const appEnv = { ...cleanEnv, OMNYO_WEB_SOURCE_REVISION: ctx.commit };
  await mkdir(directory, { mode: 0o700 });

  if (id === "omnyo-landing") {
    await heavy(
      cwd,
      "pnpm",
      ["--filter", "@omnyo/web", "exec", "vite", "build"],
      {
        ...cleanEnv,
        VITE_OMNYO_WEBSITE_SENTRY_DSN:
          "https://74e386708d0e3e948b81b18e2786f03f@o4510702759706624.ingest.de.sentry.io/4512400759849040",
      },
      undefined,
      group,
    );
    await copy("apps/web/dist", "dist");
    await copy("apps/web/server.mjs", "server.mjs");
    await heavy(
      cwd,
      process.execPath,
      ["apps/landing/scripts/chibistack-test.mjs"],
      { ...process.env, SITE_TEST_ROOT: directory, SITE_TEST_PORT: "18197" },
      undefined,
      group,
    );
  } else if (id === "omnyo-demo") {
    await pnpm(
      "exec",
      "turbo",
      "run",
      "@omnyo/plugin-build#generate",
      "@omnyo/plugin-sdk#build",
      "--concurrency=2",
      "--env-mode=loose",
    );
    await heavy(
      cwd,
      process.execPath,
      ["apps/demo-server/build-app.mjs"],
      appEnv,
      undefined,
      group,
    );
    await pnpm("exec", "tsx", "apps/demo-server/build-thread-list.mjs");
    await copy("apps/app/dist", "public");

    if ((await readWebSourceCommit(join(directory, "public"))) !== ctx.commit)
      throw new Error("Demo web source mismatch");

    for (const name of ["app.js", "app.css", "app.meta.json"])
      await copy(
        "standalone-plugins/chat-topics/dist/" + name,
        "public/demo-plugins/chat-topics/" + name,
      );

    for (const name of [
      "server",
      "fixtures",
      "reviewer",
      "reviewer.test",
      "test",
    ])
      await copy("apps/demo-server/" + name + ".mjs", name + ".mjs");
    await heavy(
      directory,
      process.execPath,
      ["test.mjs"],
      undefined,
      undefined,
      group,
    );
  } else if (id === "omnyo-relay") {
    await pnpm("--filter", "@omnyo/relay", "test");

    if (relayAssets(ctx)) {
      if (selected(ctx, "public-mac"))
        await cp(
          join(ctx.dir, "mac/runtime/app/dist"),
          join(directory, "dist"),
          {
            recursive: true,
          },
        );
      else {
        await pnpm("exec", "turbo", "run", "topo", "--filter=@omnyo/app");
        await heavy(
          cwd,
          "pnpm",
          ["--filter", "@omnyo/app", "run", "build"],
          appEnv,
          undefined,
          group,
        );
        await copy("apps/app/dist", "dist");

        if ((await readWebSourceCommit(join(directory, "dist"))) !== ctx.commit)
          throw new Error("Relay web source mismatch");
      }

      await heavy(
        cwd,
        process.execPath,
        [
          "scripts/write-public-asset-manifest.mjs",
          "--dist",
          join(directory, "dist"),
        ],
        undefined,
        undefined,
        group,
      );
    } else {
      await pnpm("--filter", "@omnyo/relay", "build");
      await copy("apps/relay/dist", "dist");
    }
  } else throw new Error("No hosted verifier for " + id);
}

export async function verifyLiveAssets(ctx, request = fetch) {
  const path = ctx.inputs.relayManifest;
  const { entryAsset, files } = await readJson(path);

  if (
    ctx.inputs.relayBaseline !== selected(ctx, "omnyo-relay").baseline ||
    !Array.isArray(files) ||
    !files.includes(entryAsset) ||
    !entryAsset.endsWith(".js") ||
    new Set(files).size !== files.length
  )
    throw new Error("Missing relay baseline assets");
  const hashes = {};
  const signal = AbortSignal.timeout(180000);

  for (let offset = 0; offset < files.length; offset += 6) {
    await Promise.all(
      files.slice(offset, offset + 6).map(async (name) => {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(name))
          throw new Error("Invalid relay asset evidence");
        const expected = await hashAsset(join(dirname(path), "assets", name));

        const response = await request(
          "https://assets.omnyo.link/assets/" + name,
          {
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          },
        );

        if (
          !response.ok ||
          sha256(Buffer.from(await response.arrayBuffer())) !== expected.sha256
        )
          throw new Error("Live relay asset mismatch");
        hashes[name] = expected.sha256;
      }),
    );
  }

  return digest(hashes);
}

async function verifyHosted(ctx) {
  const channels = hosted(ctx).map((c) => c.id);

  if (!channels.length) return [];
  const { readHostedBaselines } = await import("./hosted-targets.mjs");
  const live = await readHostedBaselines({ channels });
  const liveAssets = relayAssets(ctx) ? await verifyLiveAssets(ctx) : undefined;

  return Promise.all(
    channels.map(async (id) => {
      if (live[id] !== selected(ctx, id).baseline)
        throw new Error("Hosted baseline changed for " + id);
      const record = await readJson(join(ctx.dir, id + ".json"));

      if (
        !/^[a-f0-9-]{36}$/u.test(record.nonce) ||
        record.stage !== id + "-" + record.nonce
      )
        throw new Error("Invalid staged directory");
      const files = await fingerprints(join(ctx.dir, record.stage));

      if (record.commit !== ctx.commit || digest(files) !== record.digest)
        throw new Error("Staged content changed for " + id);

      return {
        id,
        commit: ctx.commit,
        digest: record.digest,
        baseline: live[id],
        liveAssets: id === "omnyo-relay" ? liveAssets : undefined,
        scope: "local-preflight",
      };
    }),
  );
}

async function exists(path) {
  try {
    await realpath(path);

    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

async function companions(ctx) {
  const tags = ["windows", "linux", "android"].filter((tag) =>
    selected(ctx, "public-" + tag),
  );

  if (!tags.length) return [];
  const { inputs: i, commit } = ctx;

  const groups = await verifyCompanions({
    commit,
    version: i.version,
    companionsDir: i.companionsDir,
    receiptSha256: i.receiptSha256,
    ...Object.fromEntries(
      tags.map((tag) => [tag + "Receipt", i[tag + "Receipt"]]),
    ),
  });

  await requireDailyProof({ commit, version: i.version }, groups);

  return groups;
}

const production = { heavy, ensureReleaseScan, queue, ios, stage, companions };

export async function prepareChannels(ctx, io = production) {
  const {
    inputs: { checkout: cwd },
    dir,
    commit,
  } = ctx;

  const mac = selected(ctx, "public-mac");
  const hot = selected(ctx, "public-hot");

  if (!ctx.inputs.waitForCompanions) await io.companions(ctx);

  if (mac) {
    await io.heavy(
      cwd,
      process.execPath,
      macArgs(ctx, "prepare"),
      undefined,
      macPrepareTimeoutMs(DEFAULT_MAC_PREPARE_LOCAL_MINUTES),
    );

    if (ctx.inputs.waitForCompanions)
      await writeJson(
        join(dir, "companions.json"),
        await io.companions(ctx),
        true,
      );
  } else {
    if (hot) {
      if (!(await exists(join(dir, "manifest.json"))))
        await io.heavy(cwd, process.execPath, [
          "scripts/public-hot.mjs",
          "--prepare",
          "--base",
          hot.compiledBaseline,
          "--commit",
          commit,
          "--out",
          dir,
        ]);
    } else await io.ensureReleaseScan(cwd, commit);

    if (selected(ctx, "internal-testflight-ios"))
      await io.queue(cwd, () => io.ios(ctx, false));
  }

  await stageHosted(
    ctx,
    hosted(ctx).map((c) => c.id),
    io,
  );
}

export async function stageHosted(ctx, targets, io = production) {
  const {
    commit,
    dir,
    inputs: { checkout: cwd },
  } = ctx;

  for (const id of targets) {
    const path = join(dir, id + ".json");

    if (await exists(path)) continue;
    const nonce = randomUUID();
    const name = id + "-" + nonce;
    const directory = join(dir, name);
    await io.queue(cwd, (group) => io.stage(ctx, id, directory, group));
    await writeJson(
      path,
      {
        stage: name,
        nonce,
        commit,
        digest: digest(await fingerprints(directory)),
      },
      true,
    );
  }
}

async function verifyHot(ctx, hot) {
  const plan = await planPublicHot({
    repoRoot: ctx.inputs.checkout,
    baseCommit: hot.compiledBaseline,
    commit: ctx.commit,
    offline: false,
  });

  if (plan.kind !== "hot") throw new Error("Hot plan changed");
  const manifest = await readJson(join(ctx.dir, "manifest.json"));
  const approval = hotDigest(hotMessage(manifest));
  const { changed } = validatePrepared(plan, manifest, approval);

  for (const ref of changed) {
    const file = await hashAsset(join(ctx.dir, hotAssetName(ref.digest)));

    if (file.sha256 !== ref.digest || file.size !== ref.size)
      throw new Error("Hot artifact bytes changed");
  }

  return approval;
}

export async function verifyChannels(ctx) {
  const { dir, inputs: i, commit } = ctx;

  const proof = {
    companions: await companions(ctx),
    hosted: await verifyHosted(ctx),
  };

  if (
    i.waitForCompanions &&
    digest(await readJson(join(dir, "companions.json"))) !==
      digest(proof.companions)
  )
    throw new Error("Delayed companion inventory changed");
  const hot = selected(ctx, "public-hot");

  if (hot) proof.hotDigest = await verifyHot(ctx, hot);

  if (selected(ctx, "public-mac")) {
    await heavy(i.checkout, process.execPath, macArgs(ctx, "ready"));

    const { archive, feed, runtimeManifestSha256, pipeline } = await readJson(
      join(dir, "mac/prepared-release.json"),
    );

    proof.mac = {
      archive,
      feed,
      runtimeManifestSha256,
      checksSha256: pipeline.checksSha256,
    };
  }

  if (selected(ctx, "internal-testflight-ios")) {
    proof.ios = await ios(ctx, true);
    assertPreparedVersionParity({
      expectedVersion: i.version,
      expectedCommit: commit,
      ios: proof.ios,
    });
  }

  return proof;
}
