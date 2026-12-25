import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { planPublicHot } from "./lib/public-hot-plan.mjs";
import { classifyHotInputs } from "./lib/public-hot-inputs.mjs";

const execFileAsync = promisify(execFile);

const TOPICS = "standalone-plugins/chat-topics";

const WORKTREE = "plugins/environment-git-worktree";

const GUIDE = "plugins/omnyo-guide";

const UNBUNDLED = "standalone-plugins/local-test-extension";

const REGISTRY = "apps/server/src/services/plugins/builtin-registry.ts";

async function createFixture(t) {
  const repoRoot = await mkdtemp(join(tmpdir(), "public-hot-inputs-test-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));

  const git = async (...args) =>
    (
      await execFileAsync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: repoRoot },
      )
    ).stdout.trim();

  const write = async (path, data) => {
    const target = join(repoRoot, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  };

  const save = async (files) => {
    for (const [path, data] of Object.entries(files))
      await write(path, typeof data === "string" ? data : JSON.stringify(data));

    await git("add", "-A");
    await git("commit", "-q", "-m", "fixture");

    return git("rev-parse", "HEAD");
  };

  await git("init", "-q");

  const baseCommit = await save({
    "package.json": { name: "test-monorepo" },
    "pnpm-lock.yaml": "lockfileVersion: 9\n",
    "apps/app/package.json": {
      name: "@omnyo/app",
      dependencies: { "@omnyo/browser-ui": "workspace:*" },
    },
    "apps/app/src/index.ts": "export const app = 1;\n",
    "apps/desktop/package.json": {
      name: "@omnyo/desktop",
      devDependencies: { "@omnyo/desktop-tooling": "workspace:*" },
    },
    "apps/server/package.json": { name: "@omnyo/server" },
    [REGISTRY]: await readFile(
      new URL("../" + REGISTRY, import.meta.url),
      "utf8",
    ),
    "apps/host-daemon/package.json": { name: "@omnyo/host-daemon" },
    "apps/cli/package.json": { name: "@omnyo/cli" },
    "packages/omnyo-app/package.json": { name: "omnyo-app" },
    "packages/bundled-plugins/package.json": {
      name: "@omnyo/bundled-plugins",
      dependencies: {
        "omnyo-plugin-chat-topics": "workspace:*",
        "omnyo-plugin-environment-git-worktree": "workspace:*",
        "omnyo-plugin-omnyo-guide": "workspace:*",
      },
    },
    "packages/browser-ui/package.json": { name: "@omnyo/browser-ui" },
    "packages/desktop-tooling/package.json": { name: "@omnyo/desktop-tooling" },
    [TOPICS + "/package.json"]: {
      name: "omnyo-plugin-chat-topics",
      omnyo: { app: "./app.tsx" },
    },
    [WORKTREE + "/package.json"]: {
      name: "omnyo-plugin-environment-git-worktree",
      omnyo: { host: "./host.ts", server: "./server.ts" },
    },
    [GUIDE + "/package.json"]: {
      name: "omnyo-plugin-omnyo-guide",
      omnyo: { server: "./server.ts" },
    },
    [UNBUNDLED + "/package.json"]: {
      name: "omnyo-plugin-local-test-extension",
    },
  });

  return {
    repoRoot,
    baseCommit,
    save,
    write,
    classify: (commit, baseline = baseCommit) =>
      classifyHotInputs({ repoRoot, baseCommit: baseline, commit }),
  };
}

test("classifies only committed web and registered bundled plugin payloads", async (t) => {
  const repo = await createFixture(t);
  const app = "apps/app/src/index.ts";
  const ui = "packages/browser-ui/src/index.ts";
  const plugin = TOPICS + "/components/topics.tsx";
  const skills = GUIDE + "/skills/omnyo-guide/SKILL.md";

  const head = await repo.save({
    [app]: "export const app = 2;\n",
    [ui]: "export const component = 1;\n",
    [plugin]: "export const menu = 2;\n",
    [skills]: "Updated bundled instructions.\n",
    [UNBUNDLED + "/app.ts"]: "export {};\n",
    "apps/mobile/src/view.tsx": "export {};\n",
    "README.md": "Documentation.\n",
  });

  await repo.write("apps/desktop/src/main.ts", "export {};\n");

  const result = await repo.classify(head);
  assert.equal(result.compiled, false);
  assert.equal(result.web, true);
  assert.deepEqual(result.plugins, [GUIDE, TOPICS].sort());
  assert.deepEqual(result.changedPaths, [app, ui, plugin, skills].sort());
});

test("host-bearing plugins and bundled catalog changes require compiled delivery", async (t) => {
  const repo = await createFixture(t);
  const hostSharedSource = WORKTREE + "/shared.ts";
  const catalog = TOPICS + "/PLUGIN_OVERVIEW.md";
  const edit = await repo.save({ [hostSharedSource]: "export {};\n" });

  const withHost = await repo.classify(edit);
  assert.equal(withHost.compiled, true);
  assert.deepEqual(withHost.changedPaths, [hostSharedSource]);
  assert.deepEqual(withHost.plugins, []);

  const head = await repo.save({ [catalog]: "Updated bundled catalog.\n" });
  const withCatalog = await repo.classify(head, edit);
  assert.equal(withCatalog.compiled, true);
  assert.deepEqual(withCatalog.changedPaths, [catalog]);
});

test("native dependencies, SDK, runtime scripts and manifest changes survive mixed web diffs", async (t) => {
  const repo = await createFixture(t);

  const paths = {
    "apps/app/src/index.ts": "export const app = 2;\n",
    "apps/host-daemon/src/main.ts": "export {};\n",
    "packages/desktop-tooling/src/native.ts": "export {};\n",
    "packages/plugin-sdk/src/example.ts": "export {};\n",
    "packages/server-contract/src/example.ts": "export {};\n",
    "pnpm-lock.yaml": "lockfileVersion: 10\n",
    "scripts/build-node-entry.mjs": "export {};\n",
    [TOPICS + "/package.json"]: {
      name: "omnyo-plugin-chat-topics",
      version: "2.0.0",
    },
  };

  const head = await repo.save(paths);

  const result = await repo.classify(head);
  assert.equal(result.compiled, true);
  assert.deepEqual(result.changedPaths, Object.keys(paths).sort());
});

test("nonregular or binary payload members require compiled delivery", async (t) => {
  const repo = await createFixture(t);
  const binary = TOPICS + "/assets/helper.node";
  const withBinary = await repo.save({ [binary]: "fixture binary" });
  const binaryResult = await repo.classify(withBinary);
  assert.equal(binaryResult.compiled, true);
  assert.deepEqual(binaryResult.changedPaths, [binary]);

  const link = "apps/app/src/linked.ts";
  await symlink("index.ts", join(repo.repoRoot, link));
  const withSymlink = await repo.save({});
  const symlinkResult = await repo.classify(withSymlink, withBinary);
  assert.equal(symlinkResult.compiled, true);
  assert.deepEqual(symlinkResult.changedPaths, [link]);
});

test("scope uses the previous applied commit and ignores unrelated site, mobile, docs and tests", async (t) => {
  const repo = await createFixture(t);

  const priorHot = await repo.save({
    "apps/app/src/index.ts": "export const app = 2;\n",
    [TOPICS + "/app.tsx"]: "export {};\n",
  });

  const head = await repo.save({
    "apps/web/src/site.ts": "export {};\n",
    "apps/landing/server.ts": "export {};\n",
    "apps/mobile/src/view.tsx": "export {};\n",
    "apps/desktop/src/main.test.ts": "export {};\n",
    "apps/server/test/fixture.ts": "export {};\n",
    [TOPICS + "/README.md"]: "Documentation.\n",
    "vitest.config.ts": "export {};\n",
  });

  const result = await repo.classify(head, priorHot);
  assert.equal(result.compiled, false);
  assert.equal(result.web, false);
  assert.deepEqual(result.changedPaths, []);
  assert.deepEqual(result.plugins, []);
});

test("refuses a plugin comparison if the committed registry differs from the release planner", async (t) => {
  const repo = await createFixture(t);

  const registry = await readFile(
    new URL("../" + REGISTRY, import.meta.url),
    "utf8",
  );

  const registryCommit = await repo.save({
    [REGISTRY]: registry + "// Different committed registry.\n",
  });

  const head = await repo.save({ [TOPICS + "/app.tsx"]: "export {};\n" });

  await assert.rejects(
    () => repo.classify(head, registryCommit),
    /does not match the candidate's committed bundled plugin registry/u,
  );
});

test("bootstrap compiles once, then compares cumulative, already published and reverted changes", async (t) => {
  const repo = await createFixture(t);
  const app = "apps/app/src/index.ts";
  const first = await repo.save({ [app]: "web before bootstrap" });

  const opts = {
    repoRoot: repo.repoRoot,
    baseCommit: repo.baseCommit,
    commit: first,
    offline: false,
  };

  assert.equal(
    (await planPublicHot(opts, () => assert.fail())).kind,
    "compiled",
  );

  const baseCommit = await repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
  });

  const commit = await repo.save({ [app]: "new web" });
  const input = { ...opts, baseCommit, commit };
  const planned = await planPublicHot(input, async () => null);
  assert.equal(planned.kind, "hot", planned.reason);
  const read = async () => ({ ...planned, sourceCommit: commit });
  assert.equal((await planPublicHot(input, read)).kind, "current");
  const restored = await repo.save({ [app]: "web before bootstrap" });
  assert.equal(
    (await planPublicHot({ ...input, commit: restored }, read)).kind,
    "hot",
  );
  assert.equal(
    (await planPublicHot({ ...input, offline: true }, () => assert.fail()))
      .kind,
    "unknown",
  );
  assert.equal(
    (
      await planPublicHot(input, () => {
        throw new Error("malformed feed");
      })
    ).kind,
    "unknown",
  );
});

test("hot-runtime classifies pure-JS server/db/daemon changes as hot while failing closed on native or manifest changes", async (t) => {
  const repo = await createFixture(t);

  const serverEdit = await repo.save({
    "apps/server/src/services/system/periodic-sweeps.ts":
      "export const sweep = 1;\n",
    "packages/db/drizzle/0193_example.sql": "SELECT 1;\n",
    "apps/host-daemon/src/index.ts": "export const daemon = 1;\n",
  });

  const hotResult = await classifyHotInputs({
    repoRoot: repo.repoRoot,
    baseCommit: repo.baseCommit,
    commit: serverEdit,
    allowHotRuntime: true,
  });

  assert.equal(hotResult.compiled, false);
  assert.equal(hotResult.runtime, true);

  const legacyResult = await repo.classify(serverEdit);
  assert.equal(legacyResult.compiled, true);
  assert.equal(legacyResult.runtime, false);

  const nativeEdit = await repo.save({
    "apps/server/scripts/stall-resource-sampler.c": "int main(){return 0;}\n",
  });

  const nativeResult = await classifyHotInputs({
    repoRoot: repo.repoRoot,
    baseCommit: serverEdit,
    commit: nativeEdit,
    allowHotRuntime: true,
  });

  assert.equal(nativeResult.compiled, true);
  assert.equal(nativeResult.runtime, false);

  const desktopEdit = await repo.save({
    "apps/desktop/src/main.ts": "export const desktop = 1;\n",
  });

  const desktopResult = await classifyHotInputs({
    repoRoot: repo.repoRoot,
    baseCommit: nativeEdit,
    commit: desktopEdit,
    allowHotRuntime: true,
  });

  assert.equal(desktopResult.compiled, true);
  assert.equal(desktopResult.runtime, false);
});

test("a mobile release version alone does not force a compiled desktop update", async (t) => {
  const repo = await createFixture(t),
    path = "packages/omnyo-app/package.json";

  const base = await repo.save({
    [path]: { name: "omnyo-app", version: "1.0.1" },
  });

  const next = await repo.save({
    [path]: { name: "omnyo-app", version: "1.0.2" },
    "apps/app/src/index.ts": "export const improved=true;",
  });

  const result = await repo.classify(next, base);
  assert.equal(result.compiled, false);
  assert.equal(result.web, true);

  const runtime = await repo.save({
    [path]: { name: "omnyo-app", version: "1.0.3", main: "new.cjs" },
  });

  assert.equal((await repo.classify(runtime, next)).compiled, true);
});

test("delivery scripts do not change shipped bytes, runtime build scripts still do", async (t) => {
  const repo = await createFixture(t);

  const delivery = await repo.save({
    "scripts/auto-release.mjs": "export {};",
    "scripts/lib/auto-release-ci.mjs": "export {};",
    "scripts/lib/auto-release-machine.mjs": "export {};",
    "scripts/daily-native.mjs": "export {};",
    "scripts/prepared-ios.mjs": "export {};",
    "scripts/lib/mobile-inputs.mjs": "export {};",
    "scripts/lib/pnpm-lock-scope.mjs": "export {};",
    "scripts/lib/public-hot-plan.mjs": "export {};",
    "scripts/lib/release-record.mjs": "export {};",
    "scripts/lib/package-version.mjs": "export {};",
    "scripts/lib/semver.mjs": "export {};",
    "scripts/public-hot.mjs": "export {};",
    "scripts/sign-public-hot.mjs": "export {};",
    "scripts/public-mac-download.mjs": "export {};",
    "scripts/upload-relay-public-assets.mjs": "export {};",
    "scripts/upload-web-sourcemaps.mjs": "export {};",
    "scripts/bump-version.mjs": "export {};",
    "scripts/bump-plugin-sdk.mjs": "export {};",
    "scripts/check-merge.mjs": "export {};",
    "scripts/lib/overlay-coverage.mjs": "export {};",
    "scripts/performance-actions/chat.mjs": "export {};",
    "scripts/test-modes.mjs": "export {};",
    "scripts/lib/hosted-bundle.mjs": "export {};",
    "scripts/lib/release-version-inputs.mjs": "export {};",
  });

  assert.deepEqual((await repo.classify(delivery)).changedPaths, []);

  const runtime = await repo.save({
    "scripts/build-node-entry.mjs": "export {};",
  });

  const plan = await repo.classify(runtime);
  assert.equal(plan.compiled, true);
  assert.deepEqual(plan.changedPaths, ["scripts/build-node-entry.mjs"]);

  const unknown = "scripts/unknown-builder.mjs";
  const future = await repo.save({ [unknown]: "export {};" });
  const uncertain = await repo.classify(future, runtime);
  assert.equal(uncertain.compiled, true);
  assert.deepEqual(uncertain.changedPaths, [unknown]);
});

test("Mac signing stays compiled even with hot runtime support", async (t) => {
  const repo = await createFixture(t);
  const mac = "packages/omnyo-app/scripts/sign-mac-native-code.mjs";

  const commit = await repo.save({
    [mac]: "export {};",
    "apps/server/src/server.ts": "export const version = 2;",
  });

  const result = await classifyHotInputs({
    repoRoot: repo.repoRoot,
    baseCommit: repo.baseCommit,
    commit,
    allowHotRuntime: true,
  });

  assert.deepEqual(result.compiledPaths, [mac]);
  assert.equal(result.runtime, false);
});

test("a companion builder edit leaves a web-only Mac update eligible", async (t) => {
  const repo = await createFixture(t);
  const app = "apps/app/src/index.ts";

  const commit = await repo.save({
    "scripts/build-desktop-companions.mjs": "export {};",
    [app]: "export const version = 2;",
  });

  const result = await repo.classify(commit);
  assert.deepEqual(result.changedPaths, [app]);
  assert.equal(result.compiled, false);
  assert.equal(result.web, true);
});

test("a runtime staging helper alone cannot activate a server update", async (t) => {
  const repo = await createFixture(t);

  const baseCommit = await repo.save({
    "apps/server/src/services/system/public-hot-update.ts": "export {};",
    "packages/omnyo-app/src/app-update/public-hot-runtime.ts": "export {};",
  });

  const commit = await repo.save({
    "apps/server/src/server.ts": "export const version = 2;",
  });

  const plan = await planPublicHot(
    { repoRoot: repo.repoRoot, baseCommit, commit },
    async () => null,
  );

  assert.equal(plan.kind, "compiled", plan.reason);
  assert.equal(plan.runtime, false);
});
