import assert from "node:assert/strict";
import { planPublicHot } from "./lib/public-hot-plan.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ANDROID_METADATA_NAME,
  ANDROID_RELEASE_TAG,
  FEED_NAME,
  LINUX_FEED_NAMES,
  LINUX_RELEASE_TAG,
  RELEASE_TAG,
  WINDOWS_FEED_NAMES,
  WINDOWS_RELEASE_TAG,
} from "../packages/config/src/public-mac-release.mjs";
import {
  classifyPublicChannels,
  formatSummaryTable,
  parseArgs,
  planReleaseChannels,
  requirePublicHotDesktopBaseline,
} from "./release-channel-plan.mjs";

function createRepoFixture() {
  const root = mkdtempSync(join(tmpdir(), "omnyo-release-plan-test-"));

  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Omnyo Test"]);
  git(["config", "user.email", "test@omnyo.local"]);
  git(["config", "commit.gpgsign", "false"]);

  const save = (files, message = "update") => {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = join(root, relPath);
      mkdirSync(join(absPath, ".."), { recursive: true });
      writeFileSync(
        absPath,
        typeof content === "string" || Buffer.isBuffer(content)
          ? content
          : `${JSON.stringify(content, null, 2)}\n`,
      );
    }

    git(["add", "-A"]);
    git(["commit", "-m", message]);

    return git(["rev-parse", "HEAD"]);
  };

  const base = save(
    {
      "package.json": { name: "omnyo-monorepo", private: true },
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "apps/app/package.json": {
        name: "@omnyo/app",
        dependencies: { "@omnyo/shared-ui": "workspace:*" },
      },
      "apps/app/src/index.ts": "export const app = 1;\n",
      "apps/desktop/package.json": {
        name: "@omnyo/desktop",
        devDependencies: { "@omnyo/desktop-contract": "workspace:*" },
      },
      "apps/server/package.json": {
        name: "@omnyo/server",
        dependencies: { "@omnyo/db": "workspace:*" },
      },
      "apps/cli/package.json": { name: "@omnyo/cli" },
      "apps/host-daemon/package.json": { name: "@omnyo/host-daemon" },
      "packages/bundled-plugins/package.json": {
        name: "@omnyo/bundled-plugins",
      },
      "packages/db/package.json": { name: "@omnyo/db" },
      "packages/desktop-contract/package.json": {
        name: "@omnyo/desktop-contract",
      },
      "packages/omnyo-app/package.json": {
        name: "omnyo-app",
        version: "1.0.344",
      },
      "apps/web/package.json": { name: "@omnyo/web" },
      "apps/web/src/index.ts": "export const web = 1;\n",
      "apps/demo-server/package.json": { name: "@omnyo/demo-server" },
      "apps/demo-server/server.mjs": "export const demo = 1;\n",
      "apps/relay/package.json": {
        name: "@omnyo/relay",
        dependencies: {
          "@omnyo/domain": "workspace:*",
          "@omnyo/tunnel-client": "workspace:*",
        },
      },
      "apps/relay/src/main.ts": "export const relay = 1;\n",
      "apps/mobile/package.json": { name: "@omnyo/mobile" },
      "apps/mobile/src/App.tsx": "export const mobile = 1;\n",
      "apps/mobile/scripts/testflight-distribute.mjs": "export const tf = 1;\n",
      "packages/shared-ui/package.json": {
        name: "@omnyo/shared-ui",
        optionalDependencies: { "@omnyo/thread-view": "workspace:*" },
      },
      "packages/shared-ui/src/button.tsx": "export const btn = 1;\n",
      "packages/thread-view/package.json": { name: "@omnyo/thread-view" },
      "packages/thread-view/nested/package.json": { name: "@omnyo/shared-ui" },
      "packages/tunnel-client/package.json": { name: "@omnyo/tunnel-client" },
      "packages/domain/package.json": { name: "@omnyo/domain" },
      "packages/domain/src/site-usage.ts": "export const siteUsage = 1;\n",
      "packages/domain/src/other.ts": "export const other = 1;\n",
      "standalone-plugins/chat-topics/src/index.ts":
        "export const topics = 1;\n",
    },
    "Release Omnyo 1.0.344",
  );

  git(["update-ref", "refs/remotes/origin/main", base]);

  const channelMap = (plan) =>
    Object.fromEntries(plan.channels.map((channel) => [channel.id, channel]));

  return {
    root,
    base,
    save,
    plan(head, overrides = {}) {
      return classifyPublicChannels({
        repository: root,
        head,
        baselines: {
          publicMac: base,
          landing: base,
          demo: base,
          relay: base,
          ios: base,
          ...overrides.baselines,
        },
        ...overrides,
      });
    },
    channelMap,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function privateIosPlan(sourceCommit, baseline, paths) {
  return {
    schema: 1,
    status: "ready",
    sourceCommit,
    unresolved: [],
    nativeBaselines: { ios: { status: "current", sourceCommit: baseline } },
    nativeImpact:
      paths.length > 0 ? [{ platform: "ios", baseline, paths }] : [],
  };
}

test("parseArgs parses summary, offline, and opt-in flags cleanly", () => {
  const parsed = parseArgs([
    "--offline",
    "--summary",
    "--json",
    "--allow-external-testflight",
    "--allow-public-app-store",
    "--source-directory",
    "/tmp/omnyo",
  ]);

  assert.equal(parsed.offline, true);
  assert.equal(parsed.summary, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.allowExternalTestflight, true);
  assert.equal(parsed.allowPublicAppStore, true);
  assert.equal(parsed.sourceDirectory, "/tmp/omnyo");
});

test("live discovery overlaps GitHub tags and stops a pair on a failed first feed", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const release = repo.save(
    { "README.md": "Release notes\n" },
    "Release Omnyo 1.0.344",
  );

  execFileSync("git", ["update-ref", "refs/remotes/origin/main", release], {
    cwd: repo.root,
  });

  const gates = new Map(
    [
      [RELEASE_TAG, FEED_NAME],
      [WINDOWS_RELEASE_TAG, WINDOWS_FEED_NAMES.x64],
      [LINUX_RELEASE_TAG, LINUX_FEED_NAMES.x64],
      [ANDROID_RELEASE_TAG, ANDROID_METADATA_NAME],
    ].map(([tag, asset]) => [tag, { asset, ...Promise.withResolvers() }]),
  );

  const calls = [];

  const planPromise = planReleaseChannels(
    {
      sourceDirectory: repo.root,
      platforms: "all",
      relayBase: release,
      iosBase: release,
    },
    (command, args) => {
      const tag = args[2];
      const asset = args[6];
      calls.push([command, tag, asset]);

      if (tag === LINUX_RELEASE_TAG && asset === LINUX_FEED_NAMES.arm64) {
        return "version: 1.0.345\n";
      }

      const gate = gates.get(tag);
      assert.equal(asset, gate?.asset);

      return gate.promise;
    },
  );

  assert.deepEqual(
    calls,
    [...gates].map(([tag, gate]) => ["gh", tag, gate.asset]),
  );

  gates.get(RELEASE_TAG).resolve("version: 1.0.344\n");
  gates.get(WINDOWS_RELEASE_TAG).reject(new Error("feed unavailable"));
  gates.get(LINUX_RELEASE_TAG).resolve("version: 1.0.344\n");
  gates
    .get(ANDROID_RELEASE_TAG)
    .resolve(JSON.stringify({ version: "1.0.344" }));

  const channels = repo.channelMap(await planPromise);
  assert.deepEqual(calls.slice(gates.size), [
    ["gh", LINUX_RELEASE_TAG, LINUX_FEED_NAMES.arm64],
  ]);
  assert.equal(channels["public-mac"].baseline, release);
  assert.equal(channels["public-windows"].baseline, null);
  assert.equal(channels["public-windows"].liveVersion, null);
  assert.equal(channels["public-linux"].baseline, null);
  assert.equal(channels["public-linux"].liveVersion, "1.0.344/1.0.345");
  assert.equal(channels["public-android"].baseline, release);
});

test("CLI can emit JSON and its Markdown summary from the same plan", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  for (const app of ["landing", "demo"]) {
    execFileSync(
      "git",
      ["update-ref", `refs/remotes/origin/${app}-release`, repo.base],
      {
        cwd: repo.root,
      },
    );
  }

  const script = fileURLToPath(
    new URL("./release-channel-plan.mjs", import.meta.url),
  );

  const result = spawnSync(
    process.execPath,
    [
      script,
      "--source-directory",
      repo.root,
      "--offline",
      "--summary",
      "--json",
    ],
    { encoding: "utf8", timeout: 10_000 },
  );

  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.candidate, repo.base);
  const channels = repo.channelMap(plan);
  assert.equal(channels["omnyo-landing"].baseline, repo.base);
  assert.equal(channels["omnyo-demo"].baseline, repo.base);
  assert.equal(result.stderr, `${formatSummaryTable(plan)}\n`);

  const missing = await planReleaseChannels({
    ...parseArgs(["--offline", "--source-directory", repo.root]),
    landingBase: null,
    demoBase: null,
  });

  const unconfirmed = repo.channelMap(missing);
  assert.equal(unconfirmed["omnyo-landing"].baseline, null);
  assert.equal(unconfirmed["omnyo-demo"].baseline, null);
});

async function planWithHot(repo, base, head, overrides = {}) {
  return repo.channelMap(
    await planReleaseChannels(
      {
        sourceDirectory: repo.root,
        head,
        platforms: "all",
        publicMacBase: base,
        publicWindowsBase: base,
        publicLinuxBase: base,
        publicAndroidBase: base,
        iosBase: base,
        landingBase: base,
        demoBase: base,
        relayBase: base,
        ...overrides,
      },
      () => assert.fail("no external feeds"),
      (input) => planPublicHot(input, async () => null),
    ),
  );
}

const builderPath = "apps/desktop/electron-builder.config.json";

const readSource = (path) =>
  readFileSync(new URL("../" + path, import.meta.url));

test("Electron Builder compares platform sections against each desktop feed", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const config = JSON.parse(readSource(builderPath));

  const base = repo.save({
    [builderPath]: config,
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const mac = repo.save({
    [builderPath]: {
      ...config,
      mac: { ...config.mac, minimumSystemVersion: "14.0.0" },
    },
  });

  const desktops = ["public-mac", "public-windows", "public-linux"];

  const check = (rows, required) => {
    for (const id of desktops) {
      assert.equal(
        rows[id].status,
        required.includes(id) ? "required" : "skip",
        id,
      );
      assert.deepEqual(
        rows[id].changedPaths,
        required.includes(id) ? [builderPath] : [],
        id,
      );
    }
  };

  check(
    repo.channelMap(
      repo.plan(mac, {
        platforms: "all",
        baselines: { publicMac: base, publicWindows: base, publicLinux: base },
      }),
    ),
    ["public-mac"],
  );
  check(await planWithHot(repo, base, mac), ["public-mac"]);

  const web = "apps/app/src/index.ts";

  const winConfig = {
    ...config,
    nsis: { ...config.nsis, oneClick: false },
    win: { ...config.win, icon: "windows.ico" },
  };

  const win = repo.save({
    [builderPath]: winConfig,
    [web]: "export const app=2;",
  });

  const windows = await planWithHot(repo, base, win);
  check(windows, ["public-windows"]);
  assert.deepEqual(windows["public-hot"].changedPaths, [web]);
  assert.equal(windows["public-hot"].status, "required");

  const linux = repo.save({
    [builderPath]: {
      ...winConfig,
      linux: { ...config.linux, category: "Utility" },
    },
  });

  check(await planWithHot(repo, base, linux), [
    "public-windows",
    "public-linux",
  ]);
  check(await planWithHot(repo, base, linux, { publicWindowsBase: win }), [
    "public-linux",
  ]);

  const tool = repo.save({
    [builderPath]: { ...config, toolsets: { appimage: "1.0.4" } },
  });

  check(await planWithHot(repo, base, tool), ["public-linux"]);
  const shared = repo.save({ [builderPath]: { ...config, asar: false } });
  check(await planWithHot(repo, base, shared), desktops);
  const invalid = repo.save({ [builderPath]: "{" });
  check(await planWithHot(repo, base, invalid), desktops);
});

test("Chime WAV changes rebuild Mac and iOS even when plugin updates are hot-compatible", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const config = JSON.parse(readSource(builderPath));
  const { expo } = JSON.parse(readSource("apps/mobile/app.json"));
  assert.ok(expo.plugins.includes("./plugins/with-ios-chime-sounds"));
  const directory = "standalone-plugins/chime/assets/sounds";
  assert.ok(
    config.mac.extraResources.some(
      ({ from, filter }) =>
        from === "../../" + directory && filter.includes("*.wav"),
    ),
  );
  const path = directory + "/omnyo-approval.wav";
  const sound = readSource(path);
  const registry = "apps/server/src/services/plugins/builtin-registry.ts";
  const plugin = "standalone-plugins/chime/package.json";

  const base = repo.save({
    [builderPath]: config,
    [registry]: readSource(registry),
    [plugin]: readSource(plugin),
    "packages/bundled-plugins/package.json": {
      name: "@omnyo/bundled-plugins",
      dependencies: { "omnyo-plugin-chime-local": "workspace:*" },
    },
    [path]: sound,
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  sound[sound.length - 1] ^= 1;
  const head = repo.save({ [path]: sound });
  const hot = await planWithHot(repo, base, head);

  const saved = repo.channelMap(
    repo.plan(head, {
      platforms: "all",
      baselines: {
        publicMac: base,
        publicWindows: base,
        publicLinux: base,
        publicAndroid: base,
      },
      privatePlan: privateIosPlan(head, base, []),
    }),
  );

  for (const rows of [hot, saved]) {
    for (const id of ["public-mac", "internal-testflight-ios"]) {
      assert.equal(rows[id].status, "required", id);
      assert.deepEqual(rows[id].changedPaths, [path]);
    }

    for (const id of ["public-windows", "public-linux", "public-android"])
      assert.equal(rows[id].status, "skip", id);
  }

  assert.equal(hot["public-hot"].status, "skip");
  const drift = await planWithHot(repo, base, head, { publicMacBase: head });
  assert.equal(drift["public-mac"].status, "skip");
  assert.equal(drift["internal-testflight-ios"].status, "required");
  const reverted = repo.save({ [path]: readSource(path) });
  const restored = await planWithHot(repo, head, reverted, { iosBase: base });
  assert.equal(restored["public-mac"].status, "required");
  assert.equal(restored["internal-testflight-ios"].status, "skip");

  const icon = "standalone-plugins/chime/assets/icon.svg";

  const pluginOnly = await planWithHot(
    repo,
    base,
    repo.save({ [icon]: "<svg/>" }),
  );

  assert.equal(pluginOnly["public-mac"].status, "skip");
  assert.equal(pluginOnly["internal-testflight-ios"].status, "skip");
  assert.equal(pluginOnly["public-hot"].status, "required");
  assert.deepEqual(pluginOnly["public-hot"].changedPaths, [icon]);
});

const nativeChannels = [
  "public-mac",
  "public-windows",
  "public-linux",
  "internal-testflight-ios",
  "public-android",
];

for (const tool of [
  ".gitignore",
  ".tldrignore",
  "scripts/prepared-ios.mjs",
  "scripts/oxlint-plugin.mjs",
  "scripts/public-mac-notary.mjs",
]) {
  test(
    tool + " alone skips native builds and preserves compatible UI delivery",
    async (t) => {
      const repo = createRepoFixture();
      t.after(repo.cleanup);
      const source = readSource(tool).toString("utf8");

      const base = repo.save({
        [tool]: source,
        "apps/server/src/services/system/public-hot-update.ts": "export {};",
      });

      const edit = tool.endsWith("ignore")
        ? "local-report.tmp"
        : "export const toolRevision = 2;";

      const head = repo.save({ [tool]: source + "\n" + edit + "\n" });

      const channels = await planWithHot(repo, base, head);

      const baselines = {
        publicMac: base,
        publicWindows: base,
        publicLinux: base,
        publicAndroid: base,
      };

      const direct = repo.channelMap(
        repo.plan(head, {
          platforms: "all",
          baselines,
          privatePlan: {
            ...privateIosPlan(head, base, []),
            status: "blocked",
            unresolved: [tool],
          },
        }),
      );

      for (const id of [
        ...nativeChannels,
        "public-hot",
        "omnyo-relay",
        "omnyo-demo",
        "omnyo-landing",
      ]) {
        assert.equal(channels[id].status, "skip", id);
        assert.deepEqual(channels[id].changedPaths, [], id);
      }

      for (const id of nativeChannels)
        assert.equal(direct[id].status, "skip", id);
      const web = "apps/app/src/index.ts";

      const mixed = await planWithHot(
        repo,
        base,
        repo.save({ [web]: "export const app = 2;" }),
        { publicLinuxBase: head },
      );

      for (const id of nativeChannels)
        assert.equal(mixed[id].status, "skip", id);
      assert.equal(mixed["public-hot"].status, "required");
      assert.deepEqual(mixed["public-hot"].changedPaths, [web]);
    },
  );
}

test("repository metadata excludes local tooling and credits but preserves the shipped license", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const paths = execFileSync(
    "git",
    ["ls-tree", "--format=%(objecttype) %(path)", "HEAD"],
    { cwd: new URL("../", import.meta.url), encoding: "utf8" },
  )
    .trim()
    .split("\n");

  const metadata = paths.flatMap((entry) => {
    if (!entry.startsWith("blob ")) return [];
    const path = entry.slice(5);

    return [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
      ".gitattributes",
      "LICENSE",
    ].includes(path)
      ? []
      : [path];
  });

  const head = repo.save(
    Object.fromEntries(metadata.map((path) => [path, readSource(path)])),
  );

  const ignored = await planWithHot(repo, base, head);

  for (const id of [...nativeChannels, "public-hot"])
    assert.equal(
      ignored[id].status,
      "skip",
      id + " " + ignored[id].changedPaths.join(", "),
    );

  const packaged = repo.save({ LICENSE: readSource("LICENSE") });

  const direct = repo.channelMap(
    repo.plan(packaged, {
      platforms: "all",
      baselines: { publicMac: base, publicWindows: base, publicLinux: base },
    }),
  );

  for (const rows of [direct, await planWithHot(repo, base, packaged)]) {
    for (const id of ["public-mac", "public-windows", "public-linux"])
      assert.deepEqual(rows[id].changedPaths, ["LICENSE"], id);
  }
});

test("repository and workspace ignore files skip releases while packaged files remain inputs", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const ignores = execFileSync(
    "git",
    ["ls-files", "--", ":(glob)**/.gitignore", ":(glob)**/.tldrignore"],
    { cwd: new URL("../", import.meta.url), encoding: "utf8" },
  )
    .trim()
    .split("\n");

  assert.ok(ignores.includes("apps/mobile/.gitignore"));
  assert.ok(ignores.includes("standalone-plugins/sentry/.tldrignore"));

  const head = repo.save(
    Object.fromEntries(ignores.map((path) => [path, "local-report.tmp\n"])),
  );

  const ignored = await planWithHot(repo, base, head);

  const saved = repo.channelMap(
    repo.plan(head, {
      platforms: "all",
      baselines: {
        publicMac: base,
        publicWindows: base,
        publicLinux: base,
        publicAndroid: base,
      },
      privatePlan: privateIosPlan(head, base, ["apps/mobile/.gitignore"]),
    }),
  );

  for (const id of nativeChannels) assert.equal(saved[id].status, "skip", id);

  for (const id of [
    ...nativeChannels,
    "public-hot",
    "omnyo-relay",
    "omnyo-demo",
    "omnyo-landing",
  ]) {
    assert.equal(ignored[id].status, "skip", id);
    assert.deepEqual(ignored[id].changedPaths, [], id);
  }

  const template = "packages/templates/src/templates/example/.gitignore";
  const packaged = repo.save({ [template]: "dist/\n" });

  const direct = repo.channelMap(
    repo.plan(packaged, {
      platforms: "all",
      baselines: { publicMac: base, publicWindows: base, publicLinux: base },
    }),
  );

  for (const rows of [direct, await planWithHot(repo, base, packaged)]) {
    for (const id of ["public-mac", "public-windows", "public-linux"]) {
      assert.deepEqual(rows[id].changedPaths, [template], id);
    }
  }
});

test("tracked root scripts select only the builds that consume their output", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const paths = execFileSync(
    "git",
    [
      "ls-tree",
      "-r",
      "--name-only",
      "HEAD",
      "--",
      "scripts/",
      "tools/oxlint/",
      ".oxlintrc.json",
      ".oxlintrc-advisory.json",
      ".oxfmtrc.json",
    ],
    {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n");

  for (const path of paths) {
    const target = join(repo.root, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(new URL("../" + path, import.meta.url), target);
  }

  const head = repo.save({});
  const channels = await planWithHot(repo, base, head);

  const shared = [
    "scripts/build-node-entry.mjs",
    "scripts/build-package.mjs",
    "scripts/build-utils.mjs",
    "scripts/forkable-plugins.json",
    "scripts/lib/build-cache.mjs",
    "scripts/lib/precompress-worker.mjs",
    "scripts/precompress-app-dist.mjs",
    "scripts/prepare-web-sourcemaps.mjs",
    "scripts/public-beta-collection.mjs",
    "scripts/web-build-manifest.mjs",
  ];

  const peers = ["scripts/build-desktop-companions.mjs", ...shared];

  const mac = [
    "scripts/public-mac-release.mjs",
    "scripts/public-runtime-checkpoint.mjs",
    "scripts/sign-host-artifact.mjs",
  ];

  const direct = repo.channelMap(
    repo.plan(head, {
      platforms: "all",
      baselines: { publicMac: base, publicLinux: base, publicWindows: base },
    }),
  );

  for (const rows of [channels, direct]) {
    assert.deepEqual(rows["public-windows"].changedPaths, peers);
    assert.deepEqual(rows["public-linux"].changedPaths, peers);
    assert.deepEqual(
      rows["public-mac"].changedPaths,
      [...shared, ...mac].sort(),
    );
  }

  assert.equal(channels["internal-testflight-ios"].status, "skip");
  assert.equal(channels["public-android"].status, "skip");
  assert.deepEqual(channels["omnyo-relay"].changedPaths, [
    "scripts/build-node-entry.mjs",
    "scripts/write-public-asset-manifest.mjs",
  ]);
});

test("the companion builder selects both desktop peers without blocking a hot update", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const builder = "scripts/build-desktop-companions.mjs";
  const source = readSource(builder).toString("utf8");
  const web = "apps/app/src/index.ts";

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
    [builder]: source,
  });

  const head = repo.save({
    [builder]: source + "\nexport const revision = 2;\n",
    [web]: "export const app = 2;",
  });

  const rows = await planWithHot(repo, base, head);
  assert.equal(rows["public-hot"].status, "required");
  assert.deepEqual(rows["public-hot"].changedPaths, [web]);
  assert.equal(rows["public-mac"].status, "skip");

  for (const id of ["public-windows", "public-linux"]) {
    assert.equal(rows[id].status, "required", id);
    assert.deepEqual(rows[id].changedPaths, [builder], id);
  }
});

test("relay packaging and desktop build inputs remain scoped alongside delivery changes", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  repo.save({ "scripts/prepared-ios.mjs": "export const revision = 2;" });
  const relay = "scripts/write-public-asset-manifest.mjs";

  const relayOnly = await planWithHot(
    repo,
    base,
    repo.save({
      [relay]: "export const assets = 2;",
    }),
  );

  assert.equal(relayOnly["omnyo-relay"].status, "required");
  assert.deepEqual(relayOnly["omnyo-relay"].changedPaths, [relay]);

  for (const id of nativeChannels)
    assert.equal(relayOnly[id].status, "skip", id);

  const runtime = "scripts/build-node-entry.mjs";

  const compiled = await planWithHot(
    repo,
    base,
    repo.save({ [runtime]: "export const build = 2;" }),
  );

  for (const id of ["public-mac", "public-windows", "public-linux"]) {
    assert.equal(compiled[id].status, "required", id);
    assert.deepEqual(compiled[id].changedPaths, [runtime]);
  }
});

test("unpackaged smoke checks never select a native build or suppress compatible web changes", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const lifecycle = "apps/desktop/scripts/smoke-linux-appimage-lifecycle.mjs";

  const source = readFileSync(
    new URL("../" + lifecycle, import.meta.url),
    "utf8",
  );

  const base = repo.save({
    [lifecycle]: source,
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const smoke = repo.save({
    [lifecycle]: source + '\nconsole.log("Lifecycle check complete");\n',
  });

  const baselines = {
    publicMac: base,
    publicWindows: base,
    publicLinux: base,
    ios: base,
    publicAndroid: base,
    relay: base,
    demo: base,
    landing: base,
  };

  const direct = repo.channelMap(
    repo.plan(smoke, { platforms: "all", baselines }),
  );

  const plan = (head) => planWithHot(repo, base, head);
  const live = await plan(smoke);
  const desktops = ["public-mac", "public-windows", "public-linux"];

  for (const rows of [direct, live]) {
    for (const id of [
      ...desktops,
      "internal-testflight-ios",
      "public-android",
    ]) {
      assert.equal(rows[id].status, "skip", id);
      assert.deepEqual(rows[id].changedPaths, []);
    }
  }

  assert.equal(live["public-hot"].status, "skip");
  const web = "apps/app/src/index.ts";

  const mixed = await plan(
    repo.save({
      "apps/desktop/scripts/smoke-output.mjs": "export {};",
      "apps/desktop/scripts/smoke-packaged-npm.mjs": "export {};",
      "apps/desktop/scripts/measure-packaged-startup.mjs": "export {};",
      "apps/desktop/workflow-installer/PublicReleaseTests.swift":
        "precondition(true)",
      "apps/relay/scripts/bench-upload.ts": "export {};",
      "apps/server/scripts/dev-supervisor.mjs": "export {};",
      "apps/server/scripts/key-store-selftest.mjs": "export {};",
      "apps/server/scripts/desktop-browser-broker-smoke.mjs": "export {};",
      "packages/omnyo-app/scripts/smoke-boot.mjs": "export {};",
      "apps/relay/scripts/load-smoke.mjs": "export {};",
      [web]: "export const app=2;",
    }),
  );

  assert.equal(mixed["public-hot"].status, "required");
  assert.deepEqual(mixed["public-hot"].changedPaths, [web]);
  assert.equal(mixed["omnyo-relay"].route, "upload-public-assets");

  for (const id of desktops) assert.equal(mixed[id].status, "skip", id);
  const hook = "apps/desktop/scripts/prepare-native-modules.cjs";

  const packaging = await plan(
    repo.save({ [hook]: "module.exports = ()=>{};" }),
  );

  for (const id of desktops) {
    assert.equal(packaging[id].status, "required", id);
    assert.deepEqual(packaging[id].changedPaths, [hook]);
  }
});

test("docs and tests-only diffs skip required public channels and exclude external TestFlight + App Store", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "README.md": "updated docs\n",
      "apps/app/src/index.test.ts": "test('noop', () => {});\n",
      "apps/mobile/scripts/testflight-distribute.test.mjs":
        "test('tf', () => {});\n",
    });

    const plan = repo.plan(head);
    const byId = repo.channelMap(plan);

    for (const id of [
      "internal-testflight-ios",
      "public-mac",
      "omnyo-landing",
      "omnyo-demo",
      "omnyo-relay",
    ]) {
      assert.equal(byId[id].status, "skip", id);
    }

    assert.equal(byId["external-testflight-ios"].status, "opt-in-excluded");
    assert.equal(
      byId["external-testflight-ios"].skipAscComplianceValidation,
      true,
    );
    assert.equal(byId["public-app-store-ios"].status, "opt-in-excluded");
    assert.equal(
      byId["public-app-store-ios"].skipAscComplianceValidation,
      true,
    );
  } finally {
    repo.cleanup();
  }
});

test("apps/web edits require only omnyo-landing among required channels", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/web/src/index.ts": "export const web = 2;\n",
    });

    const byId = repo.channelMap(repo.plan(head));

    assert.equal(byId["omnyo-landing"].status, "required");
    assert.equal(byId["public-mac"].status, "skip");
    assert.equal(byId["omnyo-demo"].status, "skip");
    assert.equal(byId["omnyo-relay"].status, "skip");
    assert.equal(byId["internal-testflight-ios"].status, "skip");
  } finally {
    repo.cleanup();
  }
});

test("landing tracks bundled plugin icons and API docs without unrelated plugin code", () => {
  for (const [file, status] of [
    ["plugins/example/src/server.ts", "skip"],
    ["plugins/example/icons/test.svg", "required"],
    ["plugins/example/logo.svg", "required"],
    ["plugins/plugin-api-docs/src/product-map.tsx", "required"],
  ]) {
    const repo = createRepoFixture();

    try {
      const head = repo.save({ [file]: "changed" });
      assert.equal(
        repo.channelMap(repo.plan(head))["omnyo-landing"].status,
        status,
        file,
      );
    } finally {
      repo.cleanup();
    }
  }
});

test("apps/demo-server edits require only omnyo-demo", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/demo-server/test.mjs": "export const demoTest = 2;\n",
    });

    const byId = repo.channelMap(repo.plan(head));

    assert.equal(byId["omnyo-demo"].status, "required");
    assert.equal(byId["omnyo-landing"].status, "skip");
    assert.equal(byId["public-mac"].status, "skip");
    assert.equal(byId["omnyo-relay"].status, "skip");
  } finally {
    repo.cleanup();
  }
});

test("apps/app edits require public-mac, omnyo-demo, and relay asset sync without landing", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/app/src/index.ts": "export const app = 2;\n",
    });

    const byId = repo.channelMap(repo.plan(head));

    assert.equal(byId["public-mac"].status, "required");
    assert.equal(byId["omnyo-demo"].status, "required");
    assert.equal(byId["omnyo-relay"].status, "required");
    assert.equal(byId["omnyo-relay"].route, "upload-public-assets");
    const mac = byId["public-mac"].command;
    assert.doesNotMatch(mac, /--require-desktop-lockstep/u);
    assert.doesNotMatch(mac, /--windows-receipt|--linux-receipt/u);
    assert.match(mac, /--host-signing-overlay/u);
    assert.match(mac, /--relay-assets/u);
    assert.doesNotMatch(mac, /--require-mobile-lockstep/u);
    assert.equal(byId["omnyo-relay"].command, null);
    assert.equal(byId["omnyo-landing"].status, "skip");
    assert.equal(byId["internal-testflight-ios"].status, "skip");
  } finally {
    repo.cleanup();
  }
});

test("a joint plan leaves Mac independent of mobile work and unrelated relay writes", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/desktop/src/main.ts": "export const app = 2;",
    "apps/mobile/src/App.tsx": "export const mobile = 2;",
  });

  const mac = repo.channelMap(repo.plan(head))["public-mac"].command;
  assert.doesNotMatch(mac, /--require-mobile-lockstep|--android-receipt/u);
  assert.doesNotMatch(mac, /--ios-job/u);
  assert.doesNotMatch(mac, /--relay-assets/u);
});

test("apps/relay edits require relay coolify-deploy without demo, landing, or public-mac", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/relay/src/main.ts": "export const relay = 2;\n",
    });

    const byId = repo.channelMap(repo.plan(head));

    assert.equal(byId["omnyo-relay"].status, "required");
    assert.equal(byId["omnyo-relay"].route, "coolify-deploy");
    assert.equal(byId["public-mac"].status, "skip");
    assert.equal(byId["omnyo-demo"].status, "skip");
    assert.equal(byId["omnyo-landing"].status, "skip");
  } finally {
    repo.cleanup();
  }
});

test("committed app dependency paths require Mac, Demo, and relay assets", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "packages/thread-view/src/view.ts";

  const head = repo.save({
    [path]: "export const view = 1;\n",
    "packages/thread-view/src/view.test.ts": "export const fixture = 1;\n",
    "packages/thread-view-preview/src/view.ts": "export const preview = 1;\n",
  });

  const byId = repo.channelMap(repo.plan(head));

  for (const id of ["public-mac", "omnyo-demo", "omnyo-relay"]) {
    assert.equal(byId[id].status, "required", id);
    assert.deepEqual(byId[id].changedPaths, [path], id);
  }

  assert.equal(byId["omnyo-relay"].route, "upload-public-assets");
  assert.equal(byId["omnyo-landing"].status, "skip");
  assert.equal(byId["internal-testflight-ios"].status, "skip");
});

test("Mac follows desktop build dependencies and packaged server dependencies", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const serverPath = "packages/db/src/store.ts";
  const desktopPath = "packages/desktop-contract/src/desktop.ts";

  const head = repo.save({
    [serverPath]: "export const store = 1;\n",
    [desktopPath]: "export const desktop = 1;\n",
  });

  const byId = repo.channelMap(repo.plan(head));

  assert.equal(byId["public-mac"].status, "required");
  assert.deepEqual(byId["public-mac"].changedPaths, [serverPath, desktopPath]);

  for (const id of [
    "internal-testflight-ios",
    "omnyo-landing",
    "omnyo-demo",
    "omnyo-relay",
  ]) {
    assert.equal(byId[id].status, "skip", id);
  }
});

test("committed relay dependency paths choose a container deploy over an asset upload", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const relayPath = "packages/tunnel-client/src/client.ts";

  const head = repo.save({
    [relayPath]: "export const client = 1;\n",
    "packages/thread-view/src/view.ts": "export const view = 1;\n",
  });

  const relay = repo.channelMap(repo.plan(head))["omnyo-relay"];

  assert.equal(relay.status, "required");
  assert.equal(relay.route, "coolify-deploy");
  assert.deepEqual(relay.changedPaths, [relayPath]);
});

test("missing and invalid workspace manifests prevent a plan", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "packages/tunnel-client/package.json";
  rmSync(join(repo.root, path));
  const missingHead = repo.save({});
  assert.throws(
    () => repo.plan(missingHead),
    /Missing workspace dependency @omnyo\/tunnel-client in apps\/relay\/package\.json/u,
  );

  const invalidHead = repo.save({ [path]: "{" });
  assert.throws(
    () => repo.plan(invalidHead),
    /Cannot read workspace manifest packages\/tunnel-client\/package\.json/u,
  );
});

test("mobile source triggers internal TestFlight only, unless external/app-store are explicitly unlocked", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/mobile/src/App.tsx": "export const mobile = 2;\n",
    });

    const defaultPlan = repo.channelMap(repo.plan(head));
    assert.equal(defaultPlan["internal-testflight-ios"].status, "required");
    assert.equal(
      defaultPlan["external-testflight-ios"].status,
      "opt-in-excluded",
    );
    assert.equal(defaultPlan["public-app-store-ios"].status, "opt-in-excluded");

    const optedInPlan = repo.channelMap(
      repo.plan(head, {
        allowExternalTestflight: true,
        allowPublicAppStore: true,
      }),
    );

    assert.equal(
      optedInPlan["external-testflight-ios"].status,
      "opt-in-requested",
    );
    assert.match(
      optedInPlan["external-testflight-ios"].command,
      /testflight-distribute\.mjs --version 1\.0\.344 .*--allow-external/u,
    );
    assert.equal(
      optedInPlan["public-app-store-ios"].status,
      "opt-in-requested",
    );
    assert.equal(
      optedInPlan["public-app-store-ios"].skipAscComplianceValidation,
      false,
    );
  } finally {
    repo.cleanup();
  }
});

test("testflight-distribute.mjs edits alone do not trigger internal-testflight-ios or public-mac", () => {
  const repo = createRepoFixture();

  try {
    const head = repo.save({
      "apps/mobile/scripts/testflight-distribute.mjs": "export const tf = 2;\n",
    });

    const byId = repo.channelMap(repo.plan(head));

    assert.equal(byId["internal-testflight-ios"].status, "skip");
    assert.equal(byId["public-mac"].status, "skip");
  } finally {
    repo.cleanup();
  }
});

test("domain subpath filtering triggers landing for site-usage.ts only, not unrelated domain files", () => {
  const repo = createRepoFixture();

  try {
    const unrelatedHead = repo.save({
      "packages/domain/src/other.ts": "export const other = 2;\n",
    });

    const unrelatedMap = repo.channelMap(repo.plan(unrelatedHead));
    assert.equal(unrelatedMap["omnyo-landing"].status, "skip");

    const siteUsageHead = repo.save({
      "packages/domain/src/site-usage.ts": "export const siteUsage = 2;\n",
    });

    const siteUsageMap = repo.channelMap(repo.plan(siteUsageHead));
    assert.equal(siteUsageMap["omnyo-landing"].status, "required");
  } finally {
    repo.cleanup();
  }
});

test("missing baselines report baseline-unknown instead of silent skip", () => {
  const repo = createRepoFixture();

  try {
    const plan = repo.plan(repo.base, {
      baselines: {
        publicMac: null,
        landing: null,
        demo: null,
        relay: null,
        ios: null,
      },
    });

    const byId = repo.channelMap(plan);

    for (const id of [
      "internal-testflight-ios",
      "public-mac",
      "omnyo-landing",
      "omnyo-demo",
      "omnyo-relay",
    ]) {
      assert.equal(byId[id].status, "baseline-unknown", id);
    }

    const summary = formatSummaryTable(plan);
    assert.match(summary, /baseline-unknown/u);
    assert.match(summary, /opt-in-excluded/u);
  } finally {
    repo.cleanup();
  }
});

test("protected iOS comparisons can select committed inputs and report no impact", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "packages/thread-view/src/view.ts";
  const head = repo.save({ [path]: "export const view = 1;\n" });

  const required = repo.channelMap(
    repo.plan(head, {
      baselines: {},
      privatePlan: privateIosPlan(head, repo.base, [path]),
    }),
  )["internal-testflight-ios"];

  assert.equal(required.status, "required");
  assert.deepEqual(required.changedPaths, [path]);

  const docsHead = repo.save({ "README.md": "Documentation\n" });

  const skipped = repo.channelMap(
    repo.plan(docsHead, {
      baselines: {},
      privatePlan: privateIosPlan(docsHead, head, []),
    }),
  )["internal-testflight-ios"];

  assert.equal(skipped.status, "skip");
  assert.equal(skipped.baseline, head);
});

test("a private planner gap for release tooling still compares actual mobile inputs", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const tool = "scripts/lib/release-codeql.mjs";
  const mobile = "apps/mobile/src/App.tsx";
  const preparation = "scripts/prepared-ios.mjs";

  const toolOnly = repo.save({
    [tool]: "export const scan = true;",
    [preparation]: readSource(preparation),
  });

  const withMobile = repo.save({ [mobile]: "export const mobile = 2;" });

  for (const [head, unresolved, status] of [
    [toolOnly, [tool], "skip"],
    [
      toolOnly,
      [
        tool,
        "scripts/lib/hosted-bundle.mjs",
        "scripts/lib/release-version-inputs.mjs",
      ],
      "skip",
    ],
    [toolOnly, [preparation], "skip"],
    [toolOnly, ["scripts/review-bb.mjs"], "skip"],
    [withMobile, [preparation], "required"],
    [withMobile, [tool], "required"],
    [withMobile, ["scripts/review-bb.mjs"], "required"],
    [withMobile, [tool, "native-baseline:ios"], "baseline-unknown"],
    [withMobile, ["scripts/unknown.mjs"], "baseline-unknown"],
  ]) {
    const privatePlan = {
      ...privateIosPlan(head, repo.base, []),
      status: "blocked",
      unresolved,
    };

    const plan = repo.plan(head, { baselines: {}, privatePlan });
    assert.equal(
      repo.channelMap(plan)["internal-testflight-ios"].status,
      status,
    );
  }
});

test("stale or invalid protected iOS evidence cannot produce a skip or release", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "apps/mobile/src/App.tsx";
  const head = repo.save({ [path]: "export const mobile = 2;\n" });
  const valid = privateIosPlan(head, repo.base, [path]);

  for (const [label, invalid] of [
    ["different candidate", { sourceCommit: repo.base }],
    ["blocked plan", { status: "blocked" }],
    ["invalid impact list", { nativeImpact: {} }],
    [
      "comparison baseline",
      {
        nativeBaselines: {
          ios: { status: "comparison-only", sourceCommit: repo.base },
        },
      },
    ],
    [
      "different impact baseline",
      { nativeImpact: [{ platform: "ios", baseline: head, paths: [path] }] },
    ],
    [
      "invalid impact paths",
      { nativeImpact: [{ platform: "ios", baseline: repo.base, paths: path }] },
    ],
    [
      "uncommitted impact path",
      {
        nativeImpact: [
          {
            platform: "ios",
            baseline: repo.base,
            paths: ["apps/mobile/src/missing.tsx"],
          },
        ],
      },
    ],
  ]) {
    const plan = repo.plan(head, {
      baselines: {},
      privatePlan: { ...valid, ...invalid },
    });

    const ios = repo.channelMap(plan)["internal-testflight-ios"];
    assert.equal(ios.status, "baseline-unknown", label);
    assert.equal(ios.command, null, label);
  }
});

test("an invalid explicit iOS baseline prevents reuse of a valid saved private plan", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "apps/mobile/src/App.tsx";
  const head = repo.save({ [path]: "export const mobile = 2;\n" });
  const planPath = join(repo.root, "private-plan.json");
  writeFileSync(
    planPath,
    JSON.stringify(privateIosPlan(head, repo.base, [path])),
  );

  const plan = await planReleaseChannels(
    parseArgs([
      "--offline",
      "--source-directory",
      repo.root,
      "--ios-base",
      "missing-baseline",
      "--private-plan",
      planPath,
    ]),
  );

  const ios = repo.channelMap(plan)["internal-testflight-ios"];

  assert.equal(ios.status, "baseline-unknown");
  assert.match(ios.reason, /explicit internal TestFlight iOS baseline/u);
  assert.equal(ios.command, null);
});

test("SDK guide templates trigger Mac and respect explicit private iOS evidence without false-triggering offline mobile", () => {
  const repo = createRepoFixture();

  try {
    const path = "packages/templates/src/templates/omnyo-guide-machines.md";
    const head = repo.save({ [path]: "Updated machine setup" });

    const privatePlan = privateIosPlan(head, repo.base, [path]);

    const live = repo.plan(head, { baselines: {}, privatePlan });

    const offline = repo.plan(head, {
      platforms: "all",
      baselines: {
        publicMac: repo.base,
        landing: repo.base,
        demo: repo.base,
        relay: repo.base,
        ios: repo.base,
        publicAndroid: repo.base,
      },
    });

    const liveIos = repo.channelMap(live)["internal-testflight-ios"];
    assert.equal(liveIos.status, "required");
    assert.deepEqual(liveIos.changedPaths, [path]);

    assert.equal(
      repo.channelMap(offline)["internal-testflight-ios"].status,
      "skip",
    );
    assert.equal(repo.channelMap(offline)["public-android"].status, "skip");
    assert.equal(repo.channelMap(offline)["public-mac"].status, "required");
  } finally {
    repo.cleanup();
  }
});

function planWithDesktopFeeds(
  repo,
  head,
  planHot,
  { desktopVersions = {}, offline = false } = {},
) {
  const versions = {
    macos: "1.0.344",
    windows: "1.0.344",
    linux: "1.0.344",
    ...desktopVersions,
  };

  return planReleaseChannels(
    {
      sourceDirectory: repo.root,
      head,
      platforms: "all",
      publicAndroidBase: repo.base,
      iosBase: repo.base,
      landingBase: repo.base,
      demoBase: repo.base,
      relayBase: repo.base,
      ...(offline && {
        offline,
        publicMacBase: repo.base,
        publicWindowsBase: repo.base,
        publicLinuxBase: repo.base,
      }),
    },
    (command, args) => {
      assert.equal(
        offline,
        false,
        "offline planner invoked a live feed command",
      );
      assert.equal(command, "gh");
      assert.deepEqual(args.slice(0, 2), ["release", "download"]);
      assert.ok(Object.hasOwn(versions, args[2]));

      return `version: ${versions[args[2]]}\n`;
    },
    planHot,
  );
}

test("aligned live desktop feeds route compatible web and plugin changes through one hot update", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const webPath = "apps/app/src/index.ts";
  const pluginPath = "standalone-plugins/chat-topics/src/index.ts";

  const priorHotCommit = repo.save({
    [webPath]: "export const app = 2;\n",
  });

  const head = repo.save({
    [webPath]: "export const app = 3;\n",
    [pluginPath]: "export const topics = 2;\n",
  });

  const plan = await planWithDesktopFeeds(repo, head, async (input) => {
    assert.deepEqual(input, {
      repoRoot: repo.root,
      commit: head,
      baseCommit: repo.base,
      offline: false,
    });

    return {
      kind: "hot",
      reason: "Compatible web and plugin inputs changed.",
      sourceCommit: priorHotCommit,
      baseCommit: repo.base,
      commit: head,
      changedPaths: [webPath, pluginPath],
      web: true,
      plugins: ["chat-topics"],
    };
  });

  const byId = repo.channelMap(plan);

  for (const id of ["public-mac", "public-windows", "public-linux"]) {
    assert.equal(byId[id].status, "skip", id);
    assert.equal(byId[id].command, null, id);
    assert.equal(byId[id].targetVersion, "1.0.344", id);
  }

  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(plan.parity.mobile.status, "current");
  assert.equal(byId["public-hot"].status, "required");
  assert.equal(byId["public-hot"].baseline, priorHotCommit);
  assert.equal(byId["public-hot"].compiledBaseline, repo.base);
  assert.deepEqual(byId["public-hot"].changedPaths, [webPath, pluginPath]);
  assert.equal(byId["public-hot"].web, true);
  assert.deepEqual(byId["public-hot"].plugins, ["chat-topics"]);
  assert.equal(
    byId["public-hot"].command,
    `pnpm release:hot --prepare --base ${repo.base} --commit ${head} --out "$OUTPUT"`,
  );
  assert.match(formatSummaryTable(plan), /public-hot-update/u);
});

test("shared mobile inputs affect both selected mobile targets", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const themePath = "apps/app/src/components/ui/theme.css";
  const head = repo.save({ [themePath]: ":root { color: red }\n" });

  const plan = await planWithDesktopFeeds(
    repo,
    head,
    async ({ baseCommit, commit }) => ({
      kind: "hot",
      reason: "Compatible web inputs changed.",
      baseCommit,
      commit,
      changedPaths: [themePath],
      web: true,
    }),
  );

  const byId = repo.channelMap(plan);
  assert.equal(byId["public-hot"].status, "required");
  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(plan.parity.mobile.status, "release-required");
  assert.equal(byId["public-android"].status, "required");
  assert.equal(byId["internal-testflight-ios"].status, "required");
});

test("an already published compatible plugin change keeps desktop and hot releases skipped", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const pluginHead = repo.save({
    "standalone-plugins/chat-topics/src/index.ts": "export const topics = 2;\n",
  });

  const head = repo.save({ "README.md": "Documentation\n" });

  const plan = await planWithDesktopFeeds(
    repo,
    head,
    async ({ baseCommit, commit }) => ({
      kind: "current",
      reason:
        "The active public generation matches the candidate's payload inputs.",
      sourceCommit: pluginHead,
      baseCommit,
      commit,
    }),
  );

  const byId = repo.channelMap(plan);
  assert.equal(byId["public-hot"].status, "skip");
  assert.equal(byId["public-hot"].baseline, pluginHead);
  assert.equal(byId["public-hot"].command, null);
  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(plan.parity.mobile.status, "current");
});

test("compiled input changes reach every selected desktop", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const path = "scripts/build-node-entry.mjs";
  const head = repo.save({ [path]: "export const hostBuild = 1;\n" });

  const plan = await planWithDesktopFeeds(
    repo,
    head,
    async ({ baseCommit, commit }) => ({
      kind: "compiled",
      reason: "The compiled runtime inputs changed.",
      changedPaths: [path],
      baseCommit,
      commit,
    }),
  );

  const byId = repo.channelMap(plan);
  assert.equal(byId["public-hot"].status, "skip");
  assert.equal(plan.parity.desktop.status, "release-required");
  assert.equal(plan.parity.mobile.status, "current");

  for (const id of ["public-mac", "public-windows", "public-linux"]) {
    assert.equal(byId[id].status, "required", id);
    assert.deepEqual(byId[id].changedPaths, [path], id);
  }
});

test("an older Windows build does not force any rebuild", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const plan = await planWithDesktopFeeds(
    repo,
    repo.base,
    async () => {
      assert.fail("Called the hot planner while desktop feeds were drifted.");
    },
    { desktopVersions: { windows: "1.0.343" } },
  );

  assert.equal(repo.channelMap(plan)["public-hot"].status, "skip");
  assert.equal(
    repo.channelMap(plan)["public-windows"].status,
    "baseline-unknown",
  );
  assert.equal(repo.channelMap(plan)["public-mac"].status, "skip");
});

test("an unchanged desktop baseline skips the hot comparison", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const plan = await planWithDesktopFeeds(repo, repo.base, async () => {
    assert.fail("Called the hot planner without any new committed input.");
  });

  assert.equal(repo.channelMap(plan)["public-hot"].status, "skip");
  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(plan.parity.mobile.status, "current");
});

test("unverifiable hot state holds both update routes without claiming desktop alignment", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/app/src/index.ts": "export const app = 2;\n",
  });

  const plan = await planWithDesktopFeeds(
    repo,
    head,
    async ({ baseCommit, commit, offline }) => {
      assert.equal(offline, true);

      return {
        kind: "unknown",
        reason: "Public hot-update baseline unavailable.",
        baseCommit,
        commit,
      };
    },
    { offline: true },
  );

  const byId = repo.channelMap(plan);
  assert.equal(plan.parity.desktop.status, "baseline-unknown");
  assert.equal(plan.parity.desktop.required, false);

  for (const id of [
    "public-mac",
    "public-windows",
    "public-linux",
    "public-hot",
  ]) {
    assert.equal(byId[id].status, "baseline-unknown", id);
    assert.equal(byId[id].command, null, id);
  }
});

test("peer-only planning uses the selected feeds even when the shared Mac hot baseline is unknown", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const windows = "apps/desktop/src/private-windows-update-artifact.ts";

  const head = repo.save({
    [windows]: "export const win = true;",
    "apps/app/src/index.ts": "export const app = 2;",
  });

  const rows = await planWithHot(repo, base, head, {
    platforms: "windows,linux",
    offline: true,
  });

  assert.equal(rows["public-mac"].status, "deferred");
  assert.equal(rows["public-hot"].status, "baseline-unknown");
  assert.equal(rows["public-windows"].status, "required");
  assert.deepEqual(rows["public-windows"].changedPaths, [windows]);
  assert.equal(rows["public-linux"].status, "skip");
});

test("hot publication checks the public coordinator stamp even at the same version", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  let count = 0;

  const feed = () =>
    "version: 1.0.344\nomnyoSourceCommit: '" + repo.base + "'\n";

  await requirePublicHotDesktopBaseline(repo.root, repo.base, async () => {
    count++;

    return feed();
  });
  assert.equal(count, 1);
  await assert.rejects(() =>
    requirePublicHotDesktopBaseline(
      repo.root,
      repo.base,
      () => "version: 1.0.344\n",
    ),
  );
  count = 0;
  await assert.rejects(() =>
    requirePublicHotDesktopBaseline(repo.root, repo.base, () =>
      ++count === 1 ? feed().replace(repo.base, "a".repeat(40)) : feed(),
    ),
  );
});

function allBaselines(base) {
  return {
    publicMac: base,
    publicLinux: base,
    publicWindows: base,
    ios: base,
    publicAndroid: base,
    landing: base,
    demo: base,
    relay: base,
  };
}

test("Oxlint-only lockfile updates skip builds and preserve hot web updates", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const path = "pnpm-lock.yaml";
  const original = readSource(path).toString("utf8");
  const manifest = JSON.parse(readSource("package.json"));

  const base = repo.save({
    [path]: original,
    "package.json": manifest,
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const version = manifest.devDependencies["@oxlint/plugins"];

  const updated = original.replace(
    /^      (?:oxlint|'@oxlint\/plugins'):\n        specifier: .+\n        version: .+|^.*oxlint.*$/gmu,
    (entry) => entry.replaceAll(version, "99.0.0"),
  );

  assert.notEqual(updated, original);
  const lint = repo.save({ [path]: updated });
  const hot = await planWithHot(repo, base, lint);
  assert.equal(hot["public-hot"].status, "skip");

  const direct = (head) =>
    repo.channelMap(
      repo.plan(head, { platforms: "all", baselines: allBaselines(base) }),
    );

  for (const rows of [hot, direct(lint)]) {
    for (const id of [
      ...nativeChannels,
      "omnyo-landing",
      "omnyo-demo",
      "omnyo-relay",
    ]) {
      assert.equal(rows[id].status, "skip", id);
      assert.deepEqual(rows[id].changedPaths, [], id);
    }
  }

  manifest.devDependencies.oxlint = "^99.0.0";
  manifest.devDependencies["@oxlint/plugins"] = "99.0.0";
  manifest.devDependencies.oxfmt = "^99.0.0";
  const tools = direct(repo.save({ "package.json": manifest }));

  for (const id of nativeChannels) assert.equal(tools[id].status, "skip", id);
  const web = "apps/app/src/index.ts";

  const mixed = await planWithHot(
    repo,
    base,
    repo.save({
      [web]: "export const app = 2;",
    }),
  );

  for (const id of nativeChannels) assert.equal(mixed[id].status, "skip", id);
  assert.equal(mixed["public-hot"].status, "required");
  assert.deepEqual(mixed["public-hot"].changedPaths, [web]);

  manifest.devDependencies.esbuild = "99.0.0";

  const build = await planWithHot(
    repo,
    base,
    repo.save({ "package.json": manifest }),
  );

  for (const id of ["public-mac", "public-windows", "public-linux"]) {
    assert.equal(build[id].status, "required", id);
    assert.ok(build[id].changedPaths.includes("package.json"), id);
  }
});

test("website-only lockfile changes select landing without native, demo, relay or hot builds", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const path = "pnpm-lock.yaml";
  const original = readSource(path).toString("utf8");

  const base = repo.save({
    [path]: original,
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const version = JSON.parse(readSource("apps/web/package.json")).dependencies
    .three;

  const proposed = original
    .replace(
      "three:\n        specifier: " + version + "\n        version: " + version,
      "three:\n        specifier: 99.0.0\n        version: 99.0.0",
    )
    .replaceAll("  three@" + version + ":", "  three@99.0.0:");

  assert.notEqual(proposed, original);
  const website = repo.save({ [path]: proposed });

  const baselines = allBaselines(base);

  const direct = repo.channelMap(
    repo.plan(website, { platforms: "all", baselines }),
  );

  const hot = await planWithHot(repo, base, website);

  const protectedPlan = (head, paths) =>
    repo.channelMap(
      repo.plan(head, {
        platforms: "all",
        baselines: { ...baselines, ios: undefined },
        privatePlan: privateIosPlan(head, base, paths),
      }),
    );

  for (const rows of [hot, direct, protectedPlan(website, [path])]) {
    assert.deepEqual(rows["omnyo-landing"].changedPaths, [path]);

    for (const id of [...nativeChannels, "omnyo-demo", "omnyo-relay"]) {
      assert.equal(rows[id].status, "skip", id);
      assert.deepEqual(rows[id].changedPaths, []);
    }
  }

  assert.equal(hot["public-hot"].status, "skip");

  const mobile = proposed.replace(
    /(\n  expo-notifications@[^:\n]+:\n    resolution: \{integrity: sha512-)/u,
    "$1X",
  );

  assert.notEqual(mobile, proposed);
  const mobileHead = repo.save({ [path]: mobile });
  assert.deepEqual(
    protectedPlan(mobileHead, [])["internal-testflight-ios"].changedPaths,
    [path],
  );

  const web = "apps/app/src/index.ts";

  const mixed = await planWithHot(
    repo,
    base,
    repo.save({ [path]: proposed, [web]: "export const app=42;" }),
    { publicWindowsBase: website, landingBase: website },
  );

  for (const id of [...nativeChannels, "omnyo-landing"])
    assert.equal(mixed[id].status, "skip", id);
  assert.equal(mixed["public-hot"].status, "required");
  assert.deepEqual(mixed["public-hot"].changedPaths, [web]);
  assert.equal(mixed["omnyo-relay"].route, "upload-public-assets");

  const changed = proposed.replace(
    /(\n  electron@[^:\n]+:\n    resolution: \{integrity: sha512-)/u,
    "$1X",
  );

  assert.notEqual(changed, proposed);

  const desktop = await planWithHot(
    repo,
    website,
    repo.save({ [path]: changed, [web]: "export const app = 1;\n" }),
  );

  for (const id of ["public-mac", "public-windows", "public-linux"])
    assert.deepEqual(desktop[id].changedPaths, [path]);

  for (const id of [
    "omnyo-landing",
    "omnyo-demo",
    "omnyo-relay",
    "internal-testflight-ios",
    "public-android",
  ])
    assert.equal(desktop[id].status, "skip", id);
});

const MOBILE_LOCKFILE_FIXTURE = `lockfileVersion: '9.0'

patchedDependencies:
  '@electron/asar@3.4.1':
    hash: asarhash1
    path: patches/@electron__asar@3.4.1.patch
  react-native-webview@13.16.1:
    hash: webviewhash1
    path: patches/react-native-webview@13.16.1.patch

importers:
  apps/desktop:
    dependencies:
      electron:
        specifier: 35.0.0
        version: 35.0.0
      '@electron/asar':
        specifier: 3.4.1
        version: 3.4.1(patch_hash=asarhash1)
  apps/mobile:
    dependencies:
      '@omnyo/domain':
        specifier: workspace:*
        version: link:../../packages/domain
      react-native-webview:
        specifier: 13.16.1
        version: 13.16.1(patch_hash=webviewhash1)
  packages/domain: {}

snapshots:
  '@electron/asar@3.4.1(patch_hash=asarhash1)': {}
  electron@35.0.0: {}
  react-native-webview@13.16.1(patch_hash=webviewhash1): {}
`;

test("mobile planning skips unrelated domain files and desktop-only patches or lockfile bumps", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const mobileBase = repo.save({
    "packages/domain/package.json": {
      name: "@omnyo/domain",
      exports: {
        "./app-theme": { source: "./src/app-theme.ts" },
      },
    },
    "packages/domain/src/app-theme.ts": "export const theme = 'default';\n",
    "apps/mobile/package.json": {
      name: "@omnyo/mobile",
      dependencies: { "@omnyo/domain": "workspace:*" },
    },
    "apps/mobile/src/App.tsx": [
      'import { theme } from "@omnyo/domain/app-theme";',
      "export const mobile = theme;",
    ].join("\n"),
    "pnpm-lock.yaml": MOBILE_LOCKFILE_FIXTURE,
  });

  const nonMobileHead = repo.save({
    "packages/domain/src/other.ts": "export const other = 9;\n",
    "patches/@electron__asar@3.4.1.patch": "desktop patch change\n",
    "pnpm-lock.yaml": MOBILE_LOCKFILE_FIXTURE.replace(
      "electron: 35.0.0",
      "electron: 35.1.0",
    )
      .replaceAll("specifier: 35.0.0", "specifier: 35.1.0")
      .replaceAll("version: 35.0.0", "version: 35.1.0")
      .replace("electron@35.0.0: {}", "electron@35.1.0: {}")
      .replaceAll("asarhash1", "asarhash2"),
  });

  const skippedPlan = repo.channelMap(
    repo.plan(nonMobileHead, {
      platforms: "all",
      baselines: {
        publicMac: mobileBase,
        landing: mobileBase,
        demo: mobileBase,
        relay: mobileBase,
        ios: mobileBase,
        publicAndroid: mobileBase,
      },
    }),
  );

  assert.equal(skippedPlan["internal-testflight-ios"].status, "skip");
  assert.equal(skippedPlan["public-android"].status, "skip");

  const importedDomainHead = repo.save({
    "packages/domain/src/app-theme.ts": "export const theme = 'nord';\n",
  });

  const domainTriggered = repo.channelMap(
    repo.plan(importedDomainHead, {
      platforms: "all",
      baselines: {
        publicMac: nonMobileHead,
        landing: nonMobileHead,
        demo: nonMobileHead,
        relay: nonMobileHead,
        ios: nonMobileHead,
        publicAndroid: nonMobileHead,
      },
    }),
  );

  assert.equal(domainTriggered["internal-testflight-ios"].status, "required");
  assert.equal(domainTriggered["public-android"].status, "required");
  assert.deepEqual(domainTriggered["internal-testflight-ios"].changedPaths, [
    "packages/domain/src/app-theme.ts",
  ]);

  const mobilePatchHead = repo.save({
    "patches/react-native-webview@13.16.1.patch": "mobile patch change\n",
    "pnpm-lock.yaml": MOBILE_LOCKFILE_FIXTURE.replaceAll(
      "webviewhash1",
      "webviewhash2",
    ),
  });

  const patchTriggered = repo.channelMap(
    repo.plan(mobilePatchHead, {
      platforms: "all",
      baselines: {
        publicMac: importedDomainHead,
        landing: importedDomainHead,
        demo: importedDomainHead,
        relay: importedDomainHead,
        ios: importedDomainHead,
        publicAndroid: importedDomainHead,
      },
    }),
  );

  assert.equal(patchTriggered["internal-testflight-ios"].status, "required");
  assert.equal(patchTriggered["public-android"].status, "required");
});

test("minimal or unparseable pnpm-lock.yaml fails closed for mobile", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# partial\n",
  });

  const channels = repo.channelMap(
    repo.plan(head, {
      platforms: "all",
      baselines: {
        publicMac: repo.base,
        landing: repo.base,
        demo: repo.base,
        relay: repo.base,
        ios: repo.base,
        publicAndroid: repo.base,
      },
    }),
  );

  assert.equal(channels["internal-testflight-ios"].status, "required");
  assert.equal(channels["public-android"].status, "required");
});

test("default releases defer daily platforms and distinguish OS-only mobile files", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/mobile/src/settings.android.ts": "export const a=1;",
    "apps/desktop/src/main.ts": "export const x=1;",
  });

  const byId = repo.channelMap(repo.plan(head));
  assert.equal(byId["internal-testflight-ios"].status, "skip");
  assert.equal(byId["public-mac"].status, "required");

  for (const id of ["public-linux", "public-windows", "public-android"])
    assert.equal(byId[id].status, "deferred");

  const plan = repo.channelMap(
    repo.plan(head, {
      platforms: "android",
      baselines: { publicAndroid: repo.base, publicMac: repo.base },
    }),
  );

  assert.equal(plan["public-mac"].status, "deferred");
  assert.equal(plan["public-android"].status, "required");
  assert.match(
    plan["public-android"].command,
    /OMNYO_PUBLIC_ANDROID_VERSION_CODE=100344 /u,
  );
  assert.throws(() => repo.plan(head, { platforms: "ios,ios" }), /platforms/u);
});

test("Mac-only inputs and version edits leave the daily feeds untouched", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/desktop/src/macos-worker-panel.ts": "export const panel=true;",
    "packages/omnyo-app/package.json": {
      name: "omnyo-app",
      version: "1.0.345",
    },
  });

  const map = repo.channelMap(
    repo.plan(head, {
      platforms: "all",
      baselines: {
        publicMac: repo.base,
        publicWindows: repo.base,
        publicLinux: repo.base,
        publicAndroid: repo.base,
        ios: repo.base,
      },
    }),
  );

  assert.equal(map["public-mac"].status, "required");

  for (const id of [
    "public-windows",
    "public-linux",
    "public-android",
    "internal-testflight-ios",
  ])
    assert.equal(map[id].status, "skip", id);

  const planned = await planReleaseChannels(
    {
      sourceDirectory: repo.root,
      head,
      publicMacBase: head,
      iosBase: repo.base,
      relayBase: repo.base,
    },
    () => assert.fail("queried deferred feed"),
  );

  assert.equal(repo.channelMap(planned)["public-windows"].status, "deferred");
});

test("Android uses its exact stamped source even after other platforms ship", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/mobile/src/app.android.ts": "export const a=1;",
  });

  const plan = async (sourceCommit) =>
    repo.channelMap(
      await planReleaseChannels(
        {
          sourceDirectory: repo.root,
          platforms: "android",
          head,
          publicMacBase: head,
          relayBase: head,
        },
        () => JSON.stringify({ version: "1.0.344", sourceCommit }),
      ),
    )["public-android"];

  assert.equal((await plan(head)).status, "skip");
  assert.equal((await plan(repo.base)).status, "required");
  assert.equal((await plan("invalid")).status, "baseline-unknown");
});

test("mixed desktop and compatible web edits preserve both independent release paths", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const beforeSupport = repo.save({
    "apps/app/src/index.ts": "export const app=0;",
  });

  const baseline = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const linux = "apps/desktop/src/desktop-linux-window-options.ts";
  const windows = "apps/desktop/src/private-windows-update-artifact.ts";
  const web = "apps/app/src/index.ts";

  const head = repo.save({
    [linux]: "export const linux=true;",
    [web]: "export const app=2;",
  });

  const options = {
    sourceDirectory: repo.root,
    platforms: "all",
    publicMacBase: baseline,
    publicWindowsBase: baseline,
    publicLinuxBase: baseline,
    publicAndroidBase: baseline,
    iosBase: baseline,
    relayBase: baseline,
    landingBase: baseline,
    demoBase: baseline,
  };

  const plan = async (head, overrides = {}, previous = null) =>
    repo.channelMap(
      await planReleaseChannels(
        { ...options, head, ...overrides },
        () => assert.fail("no external feeds"),
        (input) => planPublicHot(input, async () => previous),
      ),
    );

  const bootstrap = await plan(beforeSupport, {
    publicMacBase: repo.base,
    publicWindowsBase: repo.base,
    publicLinuxBase: repo.base,
    iosBase: repo.base,
    publicAndroidBase: repo.base,
  });

  assert.equal(bootstrap["public-mac"].status, "required");
  const mixed = await plan(head);
  assert.equal(mixed["public-mac"].status, "skip");
  assert.equal(mixed["public-windows"].status, "skip");
  assert.equal(mixed["public-linux"].status, "required");
  assert.deepEqual(mixed["public-linux"].changedPaths, [linux]);
  assert.equal(mixed["public-hot"].status, "required");
  assert.deepEqual(mixed["public-hot"].changedPaths, [web]);
  const fast = await plan(head, { platforms: "mac,ios" });
  assert.equal(fast["public-linux"].status, "deferred");
  assert.equal(fast["public-hot"].status, "required");

  const first = await planPublicHot(
    { repoRoot: repo.root, baseCommit: baseline, commit: head },
    async () => null,
  );

  const published = { ...first, sourceCommit: head };
  const pending = await plan(head, {}, published);
  assert.equal(pending["public-hot"].status, "skip");
  assert.equal(pending["public-linux"].status, "required");

  const next = repo.save({
    [windows]: "export const win=true;",
    [web]: "export const app=3;",
  });

  const drift = await plan(next, { publicLinuxBase: head }, published);
  assert.equal(drift["public-linux"].status, "skip");
  assert.equal(drift["public-mac"].status, "skip");
  assert.deepEqual(drift["public-windows"].changedPaths, [windows]);
  assert.deepEqual(drift["public-hot"].changedPaths, [web]);

  const shared = repo.save({
    "apps/server/src/main.ts": "export const server=1;",
  });

  const compiled = await plan(shared, { publicLinuxBase: head }, published);

  for (const id of ["public-linux", "public-windows", "public-mac"])
    assert.equal(compiled[id].status, "required");
  assert.equal(compiled["public-hot"].status, "skip");
});

test("Mac packaging changes skip daily builds while the shared desktop PNG still ships everywhere", async (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const { mac, win, linux } = JSON.parse(
    readFileSync(
      new URL("../apps/desktop/electron-builder.config.json", import.meta.url),
      "utf8",
    ),
  );

  assert.equal(win.icon, linux.icon);
  const desktop = "apps/desktop/";

  const macFiles = [
    mac.entitlements,
    mac.entitlementsInherit,
    mac.icon + "/icon.json",
    mac.icon + "/Assets/ring.svg",
    "assets/icon.icns",
    "assets/icon-nightly.icns",
    "workflow-installer/Installer.swift",
  ]
    .map((name) => desktop + name)
    .concat("packages/omnyo-app/scripts/sign-mac-native-code.mjs")
    .sort();

  const base = repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const older = repo.save({ "README.md": "another platform released" });

  const head = repo.save(
    Object.fromEntries(macFiles.map((name) => [name, "mac packaging"])),
  );

  const plan = (head) =>
    planWithHot(repo, base, head, { publicWindowsBase: older });

  const packaging = await plan(head);
  assert.deepEqual(packaging["public-mac"].changedPaths, macFiles);

  for (const id of [
    "public-windows",
    "public-linux",
    "internal-testflight-ios",
    "public-android",
    "public-hot",
  ]) {
    assert.equal(
      packaging[id].status,
      "skip",
      id + " " + packaging[id].changedPaths.join(", "),
    );
  }

  const shared = desktop + win.icon;
  const mixed = await plan(repo.save({ [shared]: "shared PNG" }));

  for (const id of ["public-windows", "public-linux"]) {
    assert.equal(mixed[id].status, "required");
    assert.deepEqual(mixed[id].changedPaths, [shared]);
  }

  assert.deepEqual(
    mixed["public-mac"].changedPaths,
    [...macFiles, shared].sort(),
  );
});

test("mobile assets and plugins select only their Expo platforms", (t) => {
  const repo = createRepoFixture();
  t.after(repo.cleanup);

  const { expo } = JSON.parse(
    readFileSync(new URL("../apps/mobile/app.json", import.meta.url), "utf8"),
  );

  const asset = (name) => "apps/mobile/" + name.slice(2);
  const iosIcon = asset(expo.ios.icon.dark);
  assert.equal(iosIcon, "apps/mobile/assets/ios-icon-dark.png");

  const compare = (head, baseline, protectedPaths) => {
    const plan = repo.channelMap(
      repo.plan(head, {
        platforms: "all",
        baselines: {
          publicAndroid: baseline,
          ios: protectedPaths ? undefined : baseline,
        },
        privatePlan: protectedPaths
          ? privateIosPlan(head, baseline, protectedPaths)
          : null,
      }),
    );

    return [plan["internal-testflight-ios"], plan["public-android"]];
  };

  const first = repo.save({ [iosIcon]: "dark icon" });
  const [ios, android] = compare(first, repo.base);
  assert.equal(ios.status, "required");
  assert.deepEqual(ios.changedPaths, [iosIcon]);
  assert.equal(android.status, "skip");
  assert.deepEqual(android.changedPaths, []);

  const androidInputs = [
    ...Object.values(expo.android.adaptiveIcon)
      .filter((value) => value.startsWith("./assets/"))
      .map(asset),
    asset(expo.plugins.find((p) => p[0] === "expo-notifications")[1].icon),
    "apps/mobile/plugins/with-android-network-security-config.js",
    "apps/mobile/plugins/with-android-release-signing.js",
    "apps/mobile/plugins/with-push-consent.js",
    "apps/mobile/plugins/with-selection-accent.js",
    "apps/mobile/src/theme/android-overrides.css",
  ].sort();

  const iosInputs = [
    iosIcon,
    "apps/mobile/plugins/with-ios-chime-sounds.js",
    "apps/mobile/plugins/with-private-ios.js",
    "apps/mobile/plugins/with-webkit-cookie-warmup.js",
    "apps/mobile/plugins/ios-identity-handoff/identity-binding-v1.js",
  ].sort();

  const shared = [
    asset(expo.icon),
    asset(expo.plugins.find((p) => p[0] === "expo-splash-screen")[1].image),
  ];

  const save = (paths) =>
    repo.save(Object.fromEntries(paths.map((path) => [path, "changed"])));

  const second = save(androidInputs);
  const [testflight, apk] = compare(second, first, androidInputs);
  assert.equal(testflight.status, "skip");
  assert.deepEqual(apk.changedPaths, androidInputs);

  const auxiliary = [
    "apps/mobile/assets/android-icon-foreground-dev.png",
    "apps/mobile/assets/icon-dev.png",
    "apps/mobile/assets/favicon.png",
    "apps/mobile/assets/favicon-dev.png",
    "apps/mobile/scripts/publish-android-apk.mjs",
    "apps/mobile/scripts/build-android-dev.sh",
    "apps/mobile/script/ios-performance-acceptance/App/AppDelegate.swift",
  ];

  const tooling = save(auxiliary);

  for (const row of compare(tooling, second, auxiliary))
    assert.equal(row.status, "skip", row.id);
  const mixed = save([...iosInputs, ...shared]);
  const [bothIos, bothAndroid] = compare(mixed, repo.base);
  assert.deepEqual(bothIos.changedPaths, [...iosInputs, ...shared].sort());
  assert.deepEqual(
    bothAndroid.changedPaths,
    [...androidInputs, ...shared].sort(),
  );
});

function expoComparison(t) {
  const repo = createRepoFixture();
  t.after(repo.cleanup);
  const save = (expo) => repo.save({ "apps/mobile/app.json": { expo } });

  const statuses = (head, iosBase, androidBase) => {
    const rows = repo.channelMap(
      repo.plan(head, {
        platforms: "ios,android",
        baselines: { ios: iosBase, publicAndroid: androidBase },
      }),
    );

    return [
      rows["internal-testflight-ios"].status,
      rows["public-android"].status,
    ];
  };

  return { save, statuses };
}

test("Expo plugin config isolates iOS build properties and Android splash overrides", (t) => {
  const { save, statuses } = expoComparison(t);

  const { expo } = JSON.parse(
    readFileSync(new URL("../apps/mobile/app.json", import.meta.url), "utf8"),
  );

  const options = (name) => expo.plugins.find((entry) => entry[0] === name)[1];
  expo.plugins.push([
    "expo-build-properties",
    { ios: { deploymentTarget: "16.0" } },
  ]);
  const base = save(expo);
  options("expo-build-properties").ios.deploymentTarget = "17.0";
  const apple = save(expo);
  assert.deepEqual(statuses(apple, base, base), ["required", "skip"]);
  options("expo-splash-screen").android.dark.backgroundColor = "#203040";
  const android = save(expo);
  assert.deepEqual(statuses(android, apple, base), ["skip", "required"]);
  assert.deepEqual(statuses(android, base, base), ["required", "required"]);
  options("expo-splash-screen").dark.backgroundColor = "#101010";
  const shared = save(expo);
  assert.deepEqual(statuses(shared, android, android), [
    "required",
    "required",
  ]);
});

test("Expo plugin options, local plugins and shared payloads preserve independent changes", (t) => {
  const { save, statuses } = expoComparison(t);

  const baseline = save({
    plugins: [
      "expo-image",
      "expo-quick-actions",
      "expo-camera",
      "expo-secure-store",
      "expo-router",
      ["expo-notifications", { icon: "a.png" }],
    ],
  });

  const ios = save({
    plugins: [
      ["expo-image", { disableLibdav1d: true }],
      ["expo-quick-actions", { iosIcons: { open: "open.png" } }],
      ["expo-camera", { cameraPermission: "Camera" }],
      ["expo-secure-store", { faceIDPermission: false }],
      ["expo-router", { asyncRoutes: { ios: true } }],
      ["expo-notifications", { icon: "a.png", mode: "production" }],
      "./plugins/with-ios-chime-sounds",
    ],
  });

  assert.deepEqual(statuses(ios, baseline, baseline), ["required", "skip"]);

  const android = save({
    plugins: [
      "expo-image",
      ["expo-quick-actions", { androidIcons: { open: "open.png" } }],
      ["expo-camera", { recordAudioAndroid: false }],
      ["expo-secure-store", { configureAndroidBackup: false }],
      ["expo-router", { asyncRoutes: { android: true } }],
      ["expo-notifications", { icon: "b.png", defaultChannel: "inbox" }],
      ["./plugins/with-android-network-security-config", { enabled: true }],
    ],
  });

  assert.deepEqual(statuses(android, baseline, baseline), ["skip", "required"]);

  const shared = save({
    plugins: [
      "expo-image",
      "expo-quick-actions",
      "expo-camera",
      "expo-secure-store",
      "expo-router",
      ["expo-notifications", { icon: "a.png", sounds: ["chime.wav"] }],
    ],
  });

  assert.deepEqual(statuses(shared, baseline, baseline), [
    "required",
    "required",
  ]);

  const unknown = save({
    plugins: [
      "expo-image",
      "expo-quick-actions",
      "expo-camera",
      "expo-secure-store",
      "expo-router",
      ["expo-notifications", { icon: "a.png", custom: { ios: "literal" } }],
    ],
  });

  assert.deepEqual(statuses(unknown, baseline, baseline), [
    "required",
    "required",
  ]);

  const reordered = save({
    plugins: [
      "expo-secure-store",
      "expo-image",
      "expo-quick-actions",
      "expo-camera",
      "expo-router",
      ["expo-notifications", { icon: "a.png" }],
    ],
  });

  assert.deepEqual(statuses(reordered, baseline, baseline), [
    "required",
    "required",
  ]);
});

test("Expo platform config edits compare each feed with its own source and preserve shared changes", (t) => {
  const { save, statuses } = expoComparison(t);

  const initial = {
    ios: { supportsTablet: true },
    android: { permissions: [] },
    name: "Omnyo",
  };

  const baseline = save(initial);
  const apple = { ...initial, ios: { supportsTablet: false } };
  const ios = save(apple);

  const both = {
    ...apple,
    android: { permissions: ["android.permission.RECORD_AUDIO"] },
  };

  const android = save(both);
  const shared = save({ ...both, name: "New name" });

  assert.deepEqual(statuses(ios, baseline, baseline), ["required", "skip"]);
  assert.deepEqual(statuses(android, ios, baseline), ["skip", "required"]);
  assert.deepEqual(statuses(shared, ios, android), ["required", "required"]);
});
