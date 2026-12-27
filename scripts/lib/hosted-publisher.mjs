import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, isAbsolute, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import {
  bundleName,
  checksum,
  decodeFiles,
  downloadBundle,
  hostedTag,
} from "./hosted-bundle.mjs";
import {
  digest,
  gitAt,
  privateDirectory,
  readJson,
  repo,
  root,
  run,
} from "./release-review.mjs";
import { fingerprints, stageHosted } from "./release-candidate-channels.mjs";
import { pruneReleaseStagingDir } from "./release-retention.mjs";

export async function pack(directory, app) {
  const snapshot = await fingerprints(directory);
  const files = [];

  for (const name of Object.keys(snapshot).sort()) {
    const data = await readFile(join(directory, name));

    if (checksum(data) !== snapshot[name])
      throw new Error("Hosted asset changed during packaging");
    files.push([name, data.toString("base64")]);
  }

  const bytes = gzipSync(JSON.stringify(files), { level: 1 });
  decodeFiles(bytes, app);

  return bytes;
}

async function inventory({ out, targets, commit }) {
  await privateDirectory(out);

  return Promise.all(
    targets.map(async (app) => {
      const record = await readJson(join(out, app + ".json"));

      if (
        record.commit !== commit ||
        !/^[-a-f0-9]{36}$/u.test(record.nonce) ||
        record.stage !== app + "-" + record.nonce
      )
        throw new Error("Invalid hosted stage");
      const dir = join(out, record.stage);

      const bytes = await pack(
        join(dir, app === "omnyo-landing" ? "dist" : "public"),
        app,
      );

      if (record.digest !== digest(await fingerprints(dir)))
        throw new Error("Staged content changed for " + app);

      return {
        app,
        commit,
        bytes,
        sha256: checksum(bytes),
        name: bundleName(app, commit),
      };
    }),
  );
}

function approval(items) {
  return digest(
    items.map(({ app, commit, sha256 }) => ({ app, commit, sha256 })),
  );
}

async function checkSource(commit) {
  const git = gitAt(root);

  if (
    (await git("status", "--porcelain")) ||
    (await git("rev-parse", "HEAD")) !== commit
  )
    throw new Error("Use a clean checkout of the exact hosted commit");
}

export async function prepareHosted(opts) {
  const { out, commit, targets } = opts;
  await checkSource(commit);
  await privateDirectory(out, true);
  await stageHosted({ commit, dir: out, inputs: { checkout: root } }, targets);
  await checkSource(commit);
  const items = await inventory(opts);
  await pruneReleaseStagingDir(dirname(resolve(out)), {
    protectPaths: [resolve(out)],
  }).catch(() => null);

  return {
    commit,
    targets,
    digest: approval(items),
    assets: items.map(({ name, sha256, bytes }) => ({
      name,
      sha256,
      size: bytes.length,
    })),
  };
}

const gh = (...args) => run(root, "gh", [...args, "--repo", repo], 180000);

async function publish(items, out, overlay) {
  const tag = await gitAt(root)(
    "ls-remote",
    "--tags",
    "origin",
    "refs/tags/" + hostedTag,
  );

  if (!tag)
    await gh(
      "release",
      "create",
      hostedTag,
      "--prerelease",
      "--target",
      items[0].commit,
      "--title",
      "Hosted web assets",
      "--notes",
      "Signed static assets for the website and demo.",
    );

  const { assets } = JSON.parse(
    await gh("release", "view", hostedTag, "--json", "assets"),
  );

  const temp = await mkdtemp(join(out, ".hosted-"));

  try {
    for (const { app, commit, name, bytes, sha256 } of items) {
      if (assets.some((a) => a.name === name)) continue;

      const input = join(temp, name + ".unsigned"),
        output = join(temp, name);

      await writeFile(input, bytes, { flag: "wx", mode: 0o600 });

      try {
        await run(
          root,
          "/Users/alex/bin/op",
          [
            "run",
            "--env-file",
            overlay,
            "--",
            process.execPath,
            "scripts/sign-hosted.mjs",
            app,
            commit,
            sha256,
            input,
            output,
          ],
          120000,
        );
      } catch {
        throw new Error("Protected hosted signing failed");
      }

      await gh("release", "upload", hostedTag, output);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function publishHosted(
  opts,
  effects = { publish, downloadBundle, checkSource },
) {
  const { commit, out, expect, overlay } = opts;

  if (!out || !expect || !overlay || !isAbsolute(overlay))
    throw new Error(
      "Hosted deploy needs --out, --expect and --host-signing-overlay",
    );
  await effects.checkSource(commit);
  const items = await inventory(opts);

  if (approval(items) !== expect)
    throw new Error("Hosted approval digest mismatch");
  await effects.publish(items, out, overlay);
  await Promise.all(
    items.map(async ({ app, sha256 }) => {
      if (checksum(await effects.downloadBundle(app, commit)) !== sha256)
        throw new Error("Hosted download mismatch for " + app);
    }),
  );
  await effects.checkSource(commit);
  await pruneReleaseStagingDir(dirname(resolve(out)), {
    protectPaths: [resolve(out)],
  }).catch(() => null);
}
