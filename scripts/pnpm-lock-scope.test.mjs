import assert from "node:assert/strict";
import test from "node:test";
import {
  collectImporterReachability,
  createReleaseDependencyMatcher,
  mobileLockfileImpact,
  parsePnpmLockfile,
} from "./lib/pnpm-lock-scope.mjs";

const baseLockfile = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

overrides:
  cross-spawn@^7.0.0: 7.1.0

patchedDependencies:
  '@electron/asar@3.4.1':
    hash: asarhash1
    path: patches/@electron__asar@3.4.1.patch
  react-native-webview@13.16.1:
    hash: webviewhash1
    path: patches/react-native-webview@13.16.1.patch
  rimraf@2.6.3:
    hash: rimrafhash1
    path: patches/rimraf@2.6.3.patch

importers:
  apps/desktop:
    dependencies:
      electron:
        specifier: 35.0.0
        version: 35.0.0
      '@electron/asar':
        specifier: 3.4.1
        version: 3.4.1(patch_hash=asarhash1)
    devDependencies:
      rimraf:
        specifier: 2.6.3
        version: 2.6.3(patch_hash=rimrafhash1)
  apps/mobile:
    dependencies:
      '@omnyo/sdk':
        specifier: workspace:*
        version: link:../../packages/sdk
      react-native-webview:
        specifier: 13.16.1
        version: 13.16.1(patch_hash=webviewhash1)
    devDependencies:
      vitest:
        specifier: 4.1.11
        version: 4.1.11
      lightningcss:
        specifier: 1.30.1
        version: 1.30.1
  packages/sdk:
    dependencies:
      zod:
        specifier: 4.6.7
        version: 4.6.7

snapshots:
  '@electron/asar@3.4.1(patch_hash=asarhash1)': {}
  electron@35.0.0:
    dependencies:
      cross-spawn: 7.1.0
  cross-spawn@7.1.0: {}
  lightningcss@1.30.1: {}
  react-native-webview@13.16.1(patch_hash=webviewhash1): {}
  rimraf@2.6.3(patch_hash=rimrafhash1): {}
  vitest@4.1.11: {}
  zod@4.6.7: {}
`;

test("ignores desktop-only dep bumps and desktop-only patches for mobile", () => {
  const afterDesktopBump = baseLockfile
    .replace("electron: 35.0.0", "electron: 35.1.0")
    .replace("version: 35.0.0", "version: 35.1.0")
    .replace("electron@35.0.0:", "electron@35.1.0:")
    .replace("asarhash1", "asarhash2")
    .replace("asarhash1", "asarhash2");

  const impact = mobileLockfileImpact(baseLockfile, afterDesktopBump, [
    "patches/@electron__asar@3.4.1.patch",
    "patches/rimraf@2.6.3.patch",
  ]);

  assert.equal(impact.complete, true);
  assert.equal(impact.lockfileChanged, false);
  assert.deepEqual(impact.affectedPatchPaths, []);
});

test("ignores ignored devDependencies such as vitest in apps/mobile", () => {
  const afterVitestBump = baseLockfile
    .replace("version: 4.1.11", "version: 4.1.12")
    .replace("vitest@4.1.11: {}", "vitest@4.1.12: {}");

  const impact = mobileLockfileImpact(baseLockfile, afterVitestBump, []);
  assert.equal(impact.complete, true);
  assert.equal(impact.lockfileChanged, false);
});

test("detects mobile patch and mobile transitive dependency changes", () => {
  const afterWebviewPatch = baseLockfile.replaceAll(
    "webviewhash1",
    "webviewhash2",
  );

  const patchImpact = mobileLockfileImpact(baseLockfile, afterWebviewPatch, [
    "patches/@electron__asar@3.4.1.patch",
    "patches/react-native-webview@13.16.1.patch",
  ]);

  assert.equal(patchImpact.complete, true);
  assert.equal(patchImpact.lockfileChanged, true);
  assert.deepEqual(patchImpact.affectedPatchPaths, [
    "patches/react-native-webview@13.16.1.patch",
  ]);

  const afterZodBump = baseLockfile
    .replace(
      "specifier: 4.6.7\n        version: 4.6.7",
      "specifier: 4.6.8\n        version: 4.6.8",
    )
    .replace("zod@4.6.7: {}", "zod@4.6.8: {}");

  const zodImpact = mobileLockfileImpact(baseLockfile, afterZodBump, []);
  assert.equal(zodImpact.complete, true);
  assert.equal(zodImpact.lockfileChanged, true);
});

test("fails closed on minimal, missing-snapshot, or malformed lockfiles", () => {
  const minimalLock = "lockfileVersion: '9.0'\n";
  const brokenSnapLock = baseLockfile.replace("zod@4.6.7: {}", "");

  for (const candidate of [minimalLock, brokenSnapLock, "not: valid"]) {
    const impact = mobileLockfileImpact(baseLockfile, candidate, [
      "patches/@electron__asar@3.4.1.patch",
    ]);

    assert.equal(impact.complete, false);
    assert.equal(impact.lockfileChanged, true);
    assert.deepEqual(impact.affectedPatchPaths, [
      "patches/@electron__asar@3.4.1.patch",
    ]);
  }

  assert.equal(
    parsePnpmLockfile("lockfileVersion: '8.0'\nimporters:\nsnapshots:\n"),
    null,
  );
  assert.equal(
    collectImporterReachability(null, { entryImporters: ["apps/mobile"] }),
    null,
  );
});

test("parses YAML explicit mapping keys (? key / : value) in snapshots without failing closed", () => {
  const lockWithExplicitKey = `lockfileVersion: '9.0'

importers:
  apps/mobile:
    dependencies:
      expo:
        specifier: 57.0.30
        version: 57.0.30
      zod:
        specifier: ^4.3.6
        version: 4.6.7

snapshots:
  ? '@better-auth/api-key@1.7.17(patch_hash=abc123)(@better-auth/core@1.7.17)'
  : dependencies:
      zod: 4.6.7
  expo@57.0.30: {}
  zod@4.6.7: {}
`;

  const parsed = parsePnpmLockfile(lockWithExplicitKey);
  assert.ok(parsed);
  assert.equal(parsed.snapshots.size, 3);
  assert.deepEqual(
    parsed.snapshots.get(
      "@better-auth/api-key@1.7.17(patch_hash=abc123)(@better-auth/core@1.7.17)",
    ),
    [{ name: "zod", version: "4.6.7" }],
  );

  const modifiedUnreachable = lockWithExplicitKey.replace("1.7.17", "1.7.18");

  const impact = mobileLockfileImpact(
    lockWithExplicitKey,
    modifiedUnreachable,
    [],
  );

  assert.equal(impact.complete, true);
  assert.equal(impact.lockfileChanged, false);

  const truncatedExplicit = `${lockWithExplicitKey}  ? '@broken/key'\n`;

  assert.equal(parsePnpmLockfile(truncatedExplicit), null);
});

const scopedLock = baseLockfile
  .replace(
    "importers:",
    `importers:
  .: {}
  apps/app: {}
  apps/relay: {}
  apps/web:
    dependencies:
      '@omnyo/sdk':
        specifier: workspace:*
        version: link:../../packages/sdk
    devDependencies:
      website-builder:
        specifier: 1.0.0
        version: 1.0.0`,
  )
  .replace(
    "snapshots:",
    `snapshots:
  website-builder@1.0.0:
    optionalDependencies:
      css-minifier: 1.0.0
  css-minifier@1.0.0: {}`,
  );

test("lockfile scope follows transitive, optional, workspace and shared dependencies", () => {
  const share = (text) =>
    text.replace(
      "  apps/app: {}",
      "  apps/app:\n    dependencies:\n      website-builder:\n        specifier: 1.0.0\n        version: 1.0.0",
    );

  const files = {
    base: scopedLock,
    website: scopedLock
      .replace("css-minifier: 1.0.0", "css-minifier: 1.0.1")
      .replace("css-minifier@1.0.0", "css-minifier@1.0.1"),
    shared: share(scopedLock),
    workspace: scopedLock.replaceAll("4.6.7", "4.6.8"),
    desktop: scopedLock.replaceAll("asarhash1", "asarhash2"),
    global: scopedLock.replace(
      "autoInstallPeers: true",
      "autoInstallPeers: false",
    ),
    incomplete: scopedLock.replace("  electron@35.0.0:", "  missing@35.0.0:"),
    broken: "missing lock",
  };

  files.sharedUpdate = share(files.website);
  const matches = createReleaseDependencyMatcher((key) => files[key]);

  const affected = (from, to) =>
    [
      "desktop",
      "omnyo-landing",
      "omnyo-demo",
      "omnyo-relay",
      "relay-assets",
    ].filter((scope) => matches("pnpm-lock.yaml", from, to, scope));

  assert.deepEqual(affected("base", "website"), ["omnyo-landing"]);
  assert.deepEqual(affected("base", "workspace"), ["omnyo-landing"]);
  assert.deepEqual(affected("shared", "sharedUpdate"), [
    "desktop",
    "omnyo-landing",
    "omnyo-demo",
    "relay-assets",
  ]);
  assert.deepEqual(affected("base", "desktop"), ["desktop"]);
  assert.equal(
    matches(
      "patches/@electron__asar@3.4.1.patch",
      "base",
      "desktop",
      "desktop",
    ),
    true,
  );
  assert.equal(
    matches(
      "patches/@electron__asar@3.4.1.patch",
      "base",
      "desktop",
      "omnyo-landing",
    ),
    false,
  );
  assert.equal(affected("base", "global").length, 5);
  assert.equal(affected("base", "broken").length, 5);
  assert.deepEqual(affected("base", "incomplete"), ["desktop"]);
});

test("Oxlint dev dependencies are excluded only along verification-only paths", () => {
  const base = scopedLock
    .replace(
      "  .: {}",
      `  .:
    devDependencies:
      oxlint:
        specifier: 1.0.0
        version: 1.0.0
      esbuild:
        specifier: 1.0.0
        version: 1.0.0`,
    )
    .replace(
      "snapshots:",
      `snapshots:
  oxlint@1.0.0:
    optionalDependencies:
      binding: 1.0.0
  binding@1.0.0: {}
  esbuild@1.0.0: {}`,
    );

  const format = base.replaceAll("oxlint", "oxfmt");

  const shared = base.replace(
    "esbuild@1.0.0: {}",
    `esbuild@1.0.0:
    dependencies:
      binding: 1.0.0`,
  );

  const runtime = base.replace(
    "  apps/app: {}",
    `  apps/app:
    dependencies:
      oxlint:
        specifier: 1.0.0
        version: 1.0.0`,
  );

  const update = (lock) =>
    lock
      .replaceAll("binding: 1.0.0", "binding: 1.0.1")
      .replace("binding@1.0.0", "binding@1.0.1");

  for (const [lock, expected] of [
    [base, false],
    [format, false],
    [shared, true],
    [runtime, true],
  ]) {
    const matches = createReleaseDependencyMatcher((key) =>
      key === "base" ? lock : update(lock),
    );

    assert.equal(
      matches("pnpm-lock.yaml", "base", "after", "desktop"),
      expected,
    );
  }
});
