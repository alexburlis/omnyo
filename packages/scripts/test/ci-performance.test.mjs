import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { affectedPluginForks } from "../../../scripts/lib/ci-plugin-forks.mjs";
import {
  computePluginForkCacheKey,
  readPluginForkCache,
  sortPreparedPluginsHeaviestFirst,
  writePluginForkCache,
} from "../../../scripts/lib/plugin-fork-cache.mjs";

it("checks both sides of plugin renames and falls back to full coverage for shared or unavailable changes", () => {
  const root = mkdtempSync(join(tmpdir(), "omnyo-ci-selection-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  const write = (path, value) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), value);
  };

  git("init", "--quiet");
  git("config", "user.name", "CI test");
  git("config", "user.email", "ci@example.com");
  git("config", "commit.gpgsign", "false");

  const commit = () => {
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture");

    return git("rev-parse", "HEAD");
  };

  const plugins = ["plugins/alpha", "plugins/beta", "plugins/gamma"];
  write("plugins/alpha/file.ts", "export const value = 1;");
  write("plugins/beta/keep.ts", "export const keep = true;");
  const base = commit();
  expect(affectedPluginForks(root, base, plugins)).toEqual([]);
  git("mv", "plugins/alpha/file.ts", "plugins/beta/renamed.ts");
  commit();
  expect(affectedPluginForks(root, base, plugins)).toEqual([
    "plugins/alpha",
    "plugins/beta",
  ]);
  write("packages/plugin-sdk/source.ts", "export const shared = true;");
  commit();
  expect(affectedPluginForks(root, base, plugins)).toEqual(plugins);
  expect(affectedPluginForks(root, "0".repeat(40), plugins)).toEqual(plugins);
  expect(affectedPluginForks(root, undefined, plugins)).toEqual(plugins);
});

it("ignores unrelated app, doc, and non-forkable plugin changes while catching shared fork inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "omnyo-ci-unrelated-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  const write = (path, value) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), value);
  };

  git("init", "--quiet");
  git("config", "user.name", "CI test");
  git("config", "user.email", "ci@example.com");
  git("config", "commit.gpgsign", "false");

  const commit = () => {
    git("add", ".");
    git("commit", "--quiet", "-m", "fixture");

    return git("rev-parse", "HEAD");
  };

  const plugins = ["plugins/alpha", "plugins/beta"];
  write("plugins/alpha/file.ts", "export const value = 1;");
  const base = commit();

  write("docs/notes.md", "# notes");
  write("apps/web/src/page.tsx", "export const page = 1;");
  write("apps/app/src/view.tsx", "export const view = 1;");
  write("apps/server/src/index.ts", "export const server = 1;");
  write("standalone-plugins/other/app.tsx", "export const other = 1;");
  write("plugins/non-forkable/index.ts", "export const nonForkable = 1;");
  commit();

  expect(affectedPluginForks(root, base, plugins)).toEqual([]);

  write("plugins/beta/file.ts", "export const beta = 1;");
  commit();
  expect(affectedPluginForks(root, base, plugins)).toEqual(["plugins/beta"]);

  for (const sharedPath of [
    "apps/app/package.json",
    "apps/cli/src/index.ts",
    "scripts/check-plugin-forks.mjs",
    "packages/plugin-sdk/source.ts",
  ]) {
    const sharedBase = git("rev-parse", "HEAD");
    write(sharedPath, `changed-${sharedPath}`);
    commit();
    expect(affectedPluginForks(root, sharedBase, plugins)).toEqual(plugins);
  }
});

it("keys plugin fork cache deterministically and preserves full test passes across --skip-tests", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "omnyo-fork-cache-"));
  onTestFinished(() => rmSync(cacheDir, { recursive: true, force: true }));

  const baseInput = {
    sharedHash: "shared-1",
    pluginDir: "plugins/alpha",
    pluginTreeHash: "tree-1",
    registryItems: [
      { name: "button", files: [{ target: "button.tsx", content: "x" }] },
    ],
    forkedManifest: {
      name: "alpha",
      dependencies: { "@omnyo/plugin-sdk": "file:omnyo-plugin-sdk" },
    },
    forkedTsconfig: { compilerOptions: { paths: { "@/*": ["./*"] } } },
    installer: "pnpm",
  };

  const keyA = computePluginForkCacheKey(baseInput);
  const keyB = computePluginForkCacheKey({ ...baseInput });
  expect(keyA).toBe(keyB);

  expect(
    computePluginForkCacheKey({ ...baseInput, pluginTreeHash: "tree-2" }),
  ).not.toBe(keyA);
  expect(
    computePluginForkCacheKey({ ...baseInput, sharedHash: "shared-2" }),
  ).not.toBe(keyA);
  expect(
    computePluginForkCacheKey({ ...baseInput, installer: "npm" }),
  ).not.toBe(keyA);
  expect(
    computePluginForkCacheKey({
      ...baseInput,
      forkedManifest: { name: "alpha", version: "2.0.0" },
    }),
  ).not.toBe(keyA);

  await writePluginForkCache(cacheDir, "plugins/alpha", keyA, {
    testsPassed: false,
  });
  expect(await readPluginForkCache(cacheDir, "plugins/alpha", keyA)).toEqual({
    hit: false,
    testsPassed: false,
  });
  expect(
    await readPluginForkCache(cacheDir, "plugins/alpha", keyA, {
      skipTests: true,
    }),
  ).toEqual({
    hit: true,
    testsPassed: false,
  });

  await writePluginForkCache(cacheDir, "plugins/alpha", keyA, {
    testsPassed: true,
  });
  expect(await readPluginForkCache(cacheDir, "plugins/alpha", keyA)).toEqual({
    hit: true,
    testsPassed: true,
  });
  expect(
    await readPluginForkCache(cacheDir, "plugins/alpha", keyA, {
      skipTests: true,
    }),
  ).toEqual({
    hit: true,
    testsPassed: true,
  });

  await writePluginForkCache(cacheDir, "plugins/alpha", keyA, {
    testsPassed: false,
  });
  expect(await readPluginForkCache(cacheDir, "plugins/alpha", keyA)).toEqual({
    hit: true,
    testsPassed: true,
  });

  const sorted = sortPreparedPluginsHeaviestFirst([
    {
      pluginDir: "plugins/light",
      registry: { items: [] },
      sourceFileCount: 1,
      forkedForHash: { manifest: { dependencies: {}, devDependencies: {} } },
    },
    {
      pluginDir: "plugins/heavy",
      registry: { items: [{ name: "a" }, { name: "b" }] },
      sourceFileCount: 10,
      forkedForHash: {
        manifest: { dependencies: { react: "19" }, devDependencies: {} },
      },
    },
  ]);

  expect(sorted.map((entry) => entry.pluginDir)).toEqual([
    "plugins/heavy",
    "plugins/light",
  ]);
});

it("partitions fork checks without losing plugins and rejects invalid shards", () => {
  const script = fileURLToPath(
    new URL("../../../scripts/check-plugin-forks.mjs", import.meta.url),
  );

  const list = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [script, "--list", ...args], {
        encoding: "utf8",
      }),
    );

  const plugins = list();

  for (const count of [1, 3, plugins.length + 1]) {
    const shards = Array.from({ length: count }, (_, index) =>
      list(`--shard=${index + 1}/${count}`),
    );

    const combined = shards.flat();
    expect(combined.toSorted()).toEqual(plugins.toSorted());
    expect(new Set(combined).size).toBe(combined.length);
    expect(
      Math.max(...shards.map((shard) => shard.length)) -
        Math.min(...shards.map((shard) => shard.length)),
    ).toBeLessThanOrEqual(1);
  }

  const selected = plugins.slice(0, 2);
  expect(list(...selected, "--shard=1/3")).toEqual([selected[0]]);
  expect(list(...selected, "--shard=2/3")).toEqual([selected[1]]);
  expect(list(...selected, "--shard=3/3")).toEqual([]);

  for (const shard of [
    "0/3",
    "4/3",
    "1/0",
    "1.5/3",
    "1/3junk",
    "1/9007199254740992",
  ]) {
    const result = spawnSync(
      process.execPath,
      [script, "--list", `--shard=${shard}`],
      { encoding: "utf8" },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--shard requires an index/count");
  }

  const invalidPlugin = spawnSync(
    process.execPath,
    [script, "--list", "plugins/not-forkable", "--shard=2/3"],
    { encoding: "utf8" },
  );

  expect(invalidPlugin.status).not.toBe(0);
  expect(invalidPlugin.stderr).toContain(
    "is not listed in scripts/forkable-plugins.json",
  );

  const invalidInstaller = spawnSync(
    process.execPath,
    [script, "--list", "--installer=invalid"],
    { encoding: "utf8" },
  );

  expect(invalidInstaller.status).not.toBe(0);
  expect(invalidInstaller.stderr).toContain(
    "Invalid --installer value: invalid",
  );
}, 30_000);

it("drops Turbo cache entries the job's run summaries do not name, and keeps everything when there is no summary", () => {
  const root = mkdtempSync(join(tmpdir(), "omnyo-turbo-prune-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cache = join(root, "cache");
  const runs = join(root, "runs");
  mkdirSync(cache);
  mkdirSync(runs);

  const writeEntry = (hash) => {
    writeFileSync(join(cache, `${hash}.tar.zst`), "archive");
    writeFileSync(join(cache, `${hash}-meta.json`), "{}");
  };

  const entryFiles = (hash) =>
    [`${hash}.tar.zst`, `${hash}-meta.json`].map((name) =>
      existsSync(join(cache, name)),
    );

  const prune = (...args) =>
    execFileSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../../scripts/prune-turbo-cache.mjs", import.meta.url),
        ),
        "--dir",
        cache,
        ...args,
      ],
      { encoding: "utf8" },
    );

  for (const hash of ["aaaa1111", "bbbb2222", "cccc3333"]) writeEntry(hash);

  prune("--keep-run-summaries", runs);
  expect(["aaaa1111", "bbbb2222", "cccc3333"].flatMap(entryFiles)).toEqual(
    Array.from({ length: 6 }, () => true),
  );

  writeFileSync(
    join(runs, "first.json"),
    JSON.stringify({ tasks: [{ hash: "aaaa1111" }] }),
  );
  writeFileSync(
    join(runs, "second.json"),
    JSON.stringify({ tasks: [{ hash: "cccc3333" }, { hash: "dddd4444" }] }),
  );
  expect(prune("--keep-run-summaries", runs)).toContain(
    "removed 1 entries this job did not use",
  );
  expect(entryFiles("aaaa1111")).toEqual([true, true]);
  expect(entryFiles("bbbb2222")).toEqual([false, false]);
  expect(entryFiles("cccc3333")).toEqual([true, true]);
});
