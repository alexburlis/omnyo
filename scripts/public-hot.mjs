import { execFile } from "node:child_process";
import {
  lstat,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { gzip } from "node:zlib";
import { BUNDLED_PLUGINS } from "../apps/server/src/services/plugins/builtin-registry.ts";
import { pruneReleaseStagingDir } from "./lib/release-retention.mjs";
import { hostArtifactVerificationKeys } from "../packages/host-daemon-contract/src/host-artifact-signature.ts";
import {
  fetchHotAsset,
  currentHotManifest,
  fetchHotPointers,
  nextHotSlot,
  hotAssetName,
  hotCommit,
  hotDigest,
  hotMessage,
  hotPointerName,
  publicHotManifest,
  publicHotRepository,
  publicHotTag,
  verifyHotManifest,
} from "../packages/host-daemon-contract/src/public-hot-update.ts";
import { withBuildQueue } from "./build-queue.mjs";
import { ensureReleaseScan, checkGithub } from "./lib/release-codeql.mjs";
import { mapLimit } from "./lib/build-cache.mjs";
import { planPublicHot } from "./lib/public-hot-plan.mjs";
import { requirePublicHotDesktopBaseline } from "./release-channel-plan.mjs";
import { writeWebBuildManifest } from "./web-build-manifest.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const execute = promisify(execFile);

const compress = promisify(gzip);

const keys = hostArtifactVerificationKeys();

const json = async (path) => JSON.parse(await readFile(path, "utf8"));

const run = async (bin, args, timeout = 60_000) =>
  (
    await execute(bin, args, {
      cwd: root,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    })
  ).stdout.trim();

const gh = (...args) =>
  run("gh", ["release", ...args, "--repo", publicHotRepository], 180_000);

const build = (...args) => run("pnpm", args, 15 * 60_000);

function requireOutsideCheckout(path) {
  const rel = relative(root, path);

  if (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
    throw new Error("Use a directory outside the source checkout");
}

async function requireMain(commit) {
  const [head, status, remote] = await Promise.all([
    run("git", ["rev-parse", "HEAD"]),
    run("git", ["status", "--porcelain", "--untracked-files=all"]),
    run("git", [
      "ls-remote",
      "https://github.com/" + publicHotRepository + ".git",
      "refs/heads/main",
    ]),
  ]);

  if (status || head !== commit || remote.split(/\s+/u)[0] !== commit)
    throw new Error("A clean checkout of current public main is required");
}

export async function writeHotAsset(out, sourceCommit, payload) {
  const bytes = await compress(JSON.stringify(payload));
  const ref = { sourceCommit, digest: hotDigest(bytes), size: bytes.length };
  const path = join(out, hotAssetName(ref.digest));

  try {
    await writeFile(path, bytes, { flag: "wx" });
  } catch (error) {
    if (
      error.code !== "EEXIST" ||
      hotDigest(await readFile(path)) !== ref.digest
    )
      throw error;
  }

  return ref;
}

export async function readPluginFiles(directory) {
  const files = [];
  let total = 0;

  async function visit(prefix) {
    for (const name of (await readdir(join(directory, prefix))).sort()) {
      const path = prefix + name;
      const absolute = join(directory, path);
      const info = await lstat(absolute);

      if (
        info.isSymbolicLink() ||
        name === "node_modules" ||
        name === ".git" ||
        path.startsWith("dist/host.") ||
        name.includes("\\")
      )
        throw new Error("Unsafe bundled plugin path " + path);

      if (info.isDirectory()) {
        await visit(path + "/");
        continue;
      }

      total += info.size;

      if (!info.isFile() || total > 32 * 1024 * 1024 || files.length >= 4096)
        throw new Error("Unsupported bundled plugin file or size");
      const bytes = await readFile(absolute);
      files.push({
        path,
        sha256: hotDigest(bytes),
        base64: bytes.toString("base64"),
      });
    }
  }

  if (!(await lstat(directory)).isDirectory())
    throw new Error("Expected a bundled plugin directory");
  await visit("");

  return files;
}

function pluginId(directory) {
  const plugin = BUNDLED_PLUGINS.find(
    ({ name, repoDir = "plugins" }) => repoDir + "/" + name === directory,
  );

  if (!plugin) throw new Error("Expected a bundled plugin");

  return plugin.pluginId;
}

export async function readPureJsRuntimeFiles(packageRoot) {
  const roots = ["server/dist", "host-daemon/dist", "dist"];

  const files = [];
  let total = 0;

  async function visit(relPrefix) {
    const absDir = join(packageRoot, relPrefix);
    let entries;

    try {
      entries = (await readdir(absDir)).sort();
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }

    for (const name of entries) {
      const rel = relPrefix ? relPrefix + "/" + name : name;

      if (
        name === "node_modules" ||
        name === ".git" ||
        name === "builtin-plugins" ||
        name === "plugin-sdk" ||
        name === "stall-resource-sampler" ||
        name === "OmnyoLocalVoice" ||
        name === "host-artifact.tgz" ||
        name === "host-artifact-signature.json" ||
        name === "host-artifact.json" ||
        name === "runtime-identity.json" ||
        name.endsWith(".map") ||
        name.endsWith(".d.ts") ||
        /\.(?:node|dylib|so|dll|exe|framework|xcframework)$/iu.test(name) ||
        name.includes("\\")
      ) {
        continue;
      }

      const absolute = join(packageRoot, rel);
      const info = await lstat(absolute);

      if (info.isSymbolicLink()) {
        throw new Error("Unsafe hot runtime symlink " + rel);
      }

      if (info.isDirectory()) {
        await visit(rel);
        continue;
      }

      if (!info.isFile()) continue;
      total += info.size;

      if (total > 96 * 1024 * 1024 || files.length >= 4096) {
        throw new Error("Hot runtime overlay exceeds size or file count limit");
      }

      const bytes = await readFile(absolute);
      files.push({
        path: rel,
        sha256: hotDigest(bytes),
        base64: bytes.toString("base64"),
      });
    }
  }

  for (const relRoot of roots) {
    await visit(relRoot);
  }

  return files;
}

export async function packageHotRuntime(plan, out, packageRoot) {
  const pkg = await json(join(packageRoot, "package.json"));
  const hostDesc = await json(join(packageRoot, "dist", "host-artifact.json"));
  const files = await readPureJsRuntimeFiles(packageRoot);

  if (
    !files.some((f) => f.path === "server/dist/index.js") ||
    !files.some((f) => f.path === "host-daemon/dist/daemon-bundle.mjs")
  ) {
    throw new Error(
      "Hot runtime overlay is missing required server or daemon entrypoints",
    );
  }

  const asset = await writeHotAsset(out, plan.commit, {
    version: pkg.version,
    protocolVersion: hostDesc.protocolVersion,
    files,
  });

  return {
    ...asset,
    nodeAbi: process.versions.modules,
    protocolVersion: hostDesc.protocolVersion,
    runtimeCompatHash: plan.runtimeCompatHash,
  };
}

export function composeHotManifest(plan, web, plugins, runtime = null) {
  const previous = plan.previous;
  const byId = new Map(previous?.plugins.map((plugin) => [plugin.id, plugin]));

  for (const plugin of plugins) byId.set(plugin.id, plugin);

  const retainedRuntime =
    runtime ?? (previous?.schema === 2 ? previous.runtime : null);

  const useV2 = retainedRuntime !== null || previous?.schema === 2;

  const base = {
    baseCommit: plan.baseCommit,
    sourceCommit: plan.commit,
    sequence: plan.sequence,
    slot: nextHotSlot(previous),
    compatibilityHash: plan.compatibilityHash,
    web: web ?? previous?.web ?? null,
    plugins: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id, "en")),
  };

  return publicHotManifest.parse(
    useV2
      ? { schema: 2, ...base, runtime: retainedRuntime }
      : { schema: 1, ...base },
  );
}

export async function packageWeb(plan, out, distDirectory) {
  const manifest = await writeWebBuildManifest({
    repoRoot: root,
    distDirectory,
    compatibilityHash: plan.compatibilityHash,
    compatibilityHashCommit: plan.commit,
  });

  if (
    manifest.sourceCommit !== plan.commit ||
    manifest.compatibilityHash !== plan.compatibilityHash
  )
    throw new Error("Unexpected web build stamp");

  const contents = await mapLimit(manifest.files, 16, async (file) => {
    const bytes = await readFile(join(distDirectory, file.path));

    if (hotDigest(bytes) !== file.sha256)
      throw new Error("Web output changed during preparation");

    return bytes.toString("base64");
  });

  return writeHotAsset(out, plan.commit, { build: manifest, contents });
}

async function prepare(plan, out) {
  const plugins = [];
  let web = null;
  let runtime = null;

  if (plan.web) {
    await build("exec", "turbo", "run", "topo", "--filter=@omnyo/app");
    await build("--filter", "@omnyo/app", "run", "build");
    web = await packageWeb(plan, out, join(root, "apps", "app", "dist"));
  }

  if (plan.runtime) {
    await build(
      "exec",
      "turbo",
      "run",
      "build",
      "--filter=@omnyo/server",
      "--filter=@omnyo/host-daemon",
      "--filter=omnyo-app",
    );
    runtime = await packageHotRuntime(
      plan,
      out,
      join(root, "packages", "omnyo-app"),
    );
  }

  if (plan.plugins.length) {
    await build(
      "exec",
      "turbo",
      "run",
      "prepare:bundled",
      ...plan.plugins.map((dir) => "--filter=./" + dir),
    );

    for (const dir of plan.plugins) {
      const directory = join(root, dir, ".bundled-runtime");
      const files = await readPluginFiles(directory);
      const id = pluginId(dir);
      const pkg = await json(join(directory, "package.json"));
      const source = await json(join(root, dir, "package.json"));

      if (
        pkg.name !== source.name ||
        pkg.version !== source.version ||
        pkg.omnyo.host !== undefined ||
        !files.some((file) => file.path === "dist/server.js")
      )
        throw new Error("Invalid bundled plugin output for " + dir);
      plugins.push({
        id,
        ...(await writeHotAsset(out, plan.commit, { files })),
      });
    }
  }

  const manifest = composeHotManifest(plan, web, plugins, runtime);
  await requireMain(plan.commit);
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx" },
  );

  return { manifest, approval: hotDigest(hotMessage(manifest)) };
}

export function validatePrepared(plan, input, approval) {
  const manifest = publicHotManifest.parse(input);
  const expectedIds = new Set(plan.plugins.map(pluginId));

  const plugins = manifest.plugins.filter((plugin) =>
    expectedIds.has(plugin.id),
  );

  const web = plan.web ? manifest.web : null;

  const runtime =
    plan.runtime && manifest.schema === 2 ? manifest.runtime : null;

  const changed = [
    ...plugins,
    ...(web ? [web] : []),
    ...(runtime ? [runtime] : []),
  ];

  const expected = composeHotManifest(plan, web, plugins, runtime);

  if (
    (plan.web && !web) ||
    (plan.runtime && !runtime) ||
    plugins.length !== expectedIds.size ||
    changed.some((ref) => ref.sourceCommit !== plan.commit) ||
    !hotMessage(expected).equals(hotMessage(manifest)) ||
    hotDigest(hotMessage(manifest)) !== approval
  )
    throw new Error("Hot publication differs from the approved live plan");

  return { manifest, changed };
}

async function releaseAssets(commit) {
  let release;

  try {
    release = JSON.parse(
      await gh("view", publicHotTag, "--json", "assets,isDraft,isPrerelease"),
    );
  } catch (error) {
    if (!/release not found/iu.test(error.stderr ?? "")) throw error;
    await gh(
      "create",
      publicHotTag,
      "--prerelease",
      "--latest=false",
      "--target",
      commit,
      "--title",
      "Omnyo UI and bundled plugin updates",
      "--notes",
      "Signed updates for compatible public Omnyo coordinators.",
    );

    return new Set();
  }

  if (release.isDraft || !release.isPrerelease)
    throw new Error("Unexpected public hot release");

  return new Set(release.assets.map((asset) => asset.name));
}

async function publish(plan, out, approval, overlay) {
  const input = join(out, "manifest.json");

  const { manifest, changed } = validatePrepared(
    plan,
    await json(input),
    approval,
  );

  for (const ref of changed) {
    const path = join(out, hotAssetName(ref.digest));

    if (
      !(await lstat(path)).isFile() ||
      (await lstat(path)).size !== ref.size ||
      hotDigest(await readFile(path)) !== ref.digest
    )
      throw new Error("Prepared asset changed");
  }

  const signing = await realpath(overlay);
  requireOutsideCheckout(signing);
  const slot = nextHotSlot(plan.previous);
  const name = hotPointerName(plan.baseCommit, slot);
  const pointer = join(out, name);

  try {
    if (!(await lstat(pointer)).isFile())
      throw new Error("Expected a regular signed pointer file");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await run("op", [
      "run",
      "--env-file",
      signing,
      "--",
      "node",
      "scripts/sign-public-hot.mjs",
      input,
      approval,
      pointer,
    ]);
  }

  const signed = verifyHotManifest(await json(pointer), plan.baseCommit, keys);

  if (!hotMessage(signed).equals(hotMessage(manifest)))
    throw new Error("Prepared signature differs");

  return publishHotAssets(
    { plan, out, approval, changed },
    {
      releaseAssets,
      gh,
      fetchHotAsset,
      fetchPointers: (base) => fetchHotPointers(base, keys),
      async requireBaseline() {
        await requireMain(plan.commit);
        await requirePublicHotDesktopBaseline(root, plan.baseCommit);
      },
    },
  );
}

export async function publishHotAssets(
  { plan, out, approval, changed },
  effects,
) {
  const slot = nextHotSlot(plan.previous);
  const name = hotPointerName(plan.baseCommit, slot);
  const pointer = join(out, name);
  const names = await effects.releaseAssets(plan.commit);

  if (plan.previous && plan.sequence <= plan.previous.sequence)
    throw new Error("The new generation must advance");

  for (const ref of changed) {
    const asset = hotAssetName(ref.digest);

    if (!names.has(asset)) {
      await effects.gh("upload", publicHotTag, join(out, asset));
      names.add(asset);
    }

    await effects.fetchHotAsset(ref);
  }

  await effects.requireBaseline();
  const pointers = await effects.fetchPointers(plan.baseCommit);
  const live = currentHotManifest(pointers);

  if (JSON.stringify(live) !== JSON.stringify(plan.previous))
    throw new Error("The live generation changed");

  if (
    pointers.length !== 2 ||
    pointers.some(
      (pointer, index) =>
        names.has(hotPointerName(plan.baseCommit, index)) !== Boolean(pointer),
    )
  )
    throw new Error("Live pointer state changed");

  if (live?.slot === slot) throw new Error("Cannot replace the active pointer");
  await effects.gh(
    "upload",
    publicHotTag,
    pointer,
    ...(pointers[slot] ? ["--clobber"] : []),
  );

  const verified = currentHotManifest(
    await effects.fetchPointers(plan.baseCommit),
  );

  if (!verified || hotDigest(hotMessage(verified)) !== approval)
    throw new Error(
      "Public hot readback failed. Inspect the live pointer before retrying.",
    );

  return {
    published: approval,
    base: plan.baseCommit,
    sequence: verified.sequence,
    sourceCommit: verified.sourceCommit,
    installedNativeVerified: false,
  };
}

export function checkHotCodeql(commit, values, invoke) {
  if (values.prepare && !values["use-codeql-baseline"])
    return ensureReleaseScan(root, commit, invoke);

  return checkGithub(root, commit, invoke, {
    requireExact: Boolean(values["require-exact-codeql"]),
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      prepare: { type: "boolean" },
      publish: { type: "boolean" },
      commit: { type: "string" },
      base: { type: "string" },
      out: { type: "string" },
      approve: { type: "string" },
      "host-signing-overlay": { type: "string" },
      "use-codeql-baseline": { type: "boolean" },
      "require-exact-codeql": { type: "boolean" },
    },
  });

  if (
    Boolean(values.prepare) === Boolean(values.publish) ||
    !values.out ||
    !isAbsolute(values.out) ||
    (values.publish && (!values.approve || !values["host-signing-overlay"]))
  )
    throw new Error(
      "Use --prepare or --publish --approve DIGEST --host-signing-overlay PATH with --base SHA --commit SHA --out ABSOLUTE_DIR",
    );

  const baseCommit = hotCommit.parse(values.base),
    commit = hotCommit.parse(values.commit);

  const out = await realpath(resolve(values.out));
  requireOutsideCheckout(out);
  await withBuildQueue(
    {
      label: "public-hot",
      cwd: root,
      build: Boolean(values.prepare),
      preemptible: !values.publish,
    },
    async () => {
      await requireMain(commit);
      await requirePublicHotDesktopBaseline(root, baseCommit);

      const plan = await planPublicHot({
        repoRoot: root,
        baseCommit,
        commit,
        offline: false,
      });

      if (plan.kind !== "hot") throw new Error(plan.reason);

      await checkHotCodeql(commit, values);

      const result = values.prepare
        ? await prepare(plan, out)
        : await publish(
            plan,
            out,
            values.approve,
            values["host-signing-overlay"],
          );

      await pruneReleaseStagingDir(dirname(out), {
        protectPaths: [out],
      }).catch(() => null);

      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    },
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  delete process.env.OMNYO_HOST_ARTIFACT_SIGNING_KEY;

  try {
    await main();
  } catch (error) {
    process.stderr.write(
      (error.cmd
        ? "Public hot command failed: " + error.cmd.split(" ")[0]
        : error.message) + "\n",
    );
    process.exitCode = 1;
  }
}
