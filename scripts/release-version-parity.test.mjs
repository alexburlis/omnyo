import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deriveAndroidVersionCode } from "../packages/config/src/release-version.mjs";
import {
  RELEASE_VERSION_POLICY,
  assertPreparedVersionParity,
} from "./lib/release-version-parity.mjs";
import {
  classifyPublicChannels,
  formatSummaryTable,
} from "./release-channel-plan.mjs";

const COMMIT_A = "a".repeat(40);

const COMMIT_B = "b".repeat(40);

function createRepoFixture(initialVersion = "1.0.350") {
  const root = mkdtempSync(join(tmpdir(), "omnyo-parity-test-"));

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
        typeof content === "string"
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
      "apps/app/package.json": { name: "@omnyo/app" },
      "apps/app/src/index.ts": "export const app = 1;\n",
      "apps/desktop/package.json": {
        name: "@omnyo/desktop",
        version: initialVersion,
      },
      "apps/desktop/src/main.ts": "export const desktop = 1;\n",
      "apps/server/package.json": { name: "@omnyo/server" },
      "apps/server/src/index.ts": "export const server = 1;\n",
      "apps/cli/package.json": { name: "@omnyo/cli" },
      "apps/host-daemon/package.json": { name: "@omnyo/host-daemon" },
      "packages/bundled-plugins/package.json": {
        name: "@omnyo/bundled-plugins",
      },
      "packages/omnyo-app/package.json": {
        name: "omnyo-app",
        version: initialVersion,
      },
      "apps/web/package.json": { name: "@omnyo/web" },
      "apps/demo-server/package.json": { name: "@omnyo/demo-server" },
      "apps/relay/package.json": { name: "@omnyo/relay" },
      "apps/mobile/package.json": { name: "@omnyo/mobile" },
      "apps/mobile/src/App.tsx": "export const mobile = 1;\n",
    },
    `Release Omnyo ${initialVersion}`,
  );

  return {
    root,
    base,
    save,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("deriveAndroidVersionCode maps semver monotonically and rejects overflow", () => {
  assert.equal(deriveAndroidVersionCode("1.0.351"), 100351);
  assert.equal(deriveAndroidVersionCode("1.2.15"), 102015);
  assert.equal(deriveAndroidVersionCode("2.0.0"), 200000);
  assert.ok(
    deriveAndroidVersionCode("1.0.352") > deriveAndroidVersionCode("1.0.351"),
  );
  assert.throws(() => deriveAndroidVersionCode("1.100.0"), /packing range/u);
  assert.throws(() => deriveAndroidVersionCode("1.0.1000"), /packing range/u);
  assert.throws(() => deriveAndroidVersionCode("not-a-version"), /Invalid/u);
});

test("only Android selection and receipts impose Android versionCode limits", (t) => {
  const version = "1.0.1000";
  const repo = createRepoFixture(version);
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/desktop/src/main.ts": "export const desktop = 2;\n",
    "apps/mobile/src/App.tsx": "export const mobile = 2;\n",
  });

  const planFor = (platforms) =>
    classifyPublicChannels({
      platforms,
      repository: repo.root,
      head,
      baselines: {
        publicMac: repo.base,
        ios: repo.base,
        publicAndroid: repo.base,
      },
    });

  const expected = { expectedVersion: version, expectedCommit: head };
  const receipt = { version, sourceCommit: head };

  for (const platform of ["mac", "ios"]) {
    const plan = planFor(platform);
    const group = platform === "mac" ? plan.parity.desktop : plan.parity.mobile;
    assert.equal(group.targetVersion, version);
    assert.equal(plan.parity.mobile.androidVersionCode, null);

    const proof = assertPreparedVersionParity({
      ...expected,
      [platform]: receipt,
    });

    assert.equal(proof.androidVersionCode, null);
  }

  assert.throws(() => planFor("android"), /packing range/u);
  assert.throws(
    () =>
      assertPreparedVersionParity({
        ...expected,
        android: {
          ...receipt,
          packageName: "com.omnyohq.app",
          versionCode: 101000,
        },
      }),
    /packing range/u,
  );
});

test("shared desktop change selects each requested desktop and skips mobile", (t) => {
  const repo = createRepoFixture("1.0.350");
  t.after(repo.cleanup);

  const head = repo.save(
    {
      "apps/desktop/src/main.ts": "export const desktop = 2;\n",
      "apps/desktop/package.json": {
        name: "@omnyo/desktop",
        version: "1.0.351",
      },
      "packages/omnyo-app/package.json": {
        name: "omnyo-app",
        version: "1.0.351",
      },
    },
    "Release Omnyo 1.0.351",
  );

  const plan = classifyPublicChannels({
    platforms: "all",
    repository: repo.root,
    head,
    baselines: {
      publicMac: repo.base,
      publicWindows: repo.base,
      publicLinux: repo.base,
      publicAndroid: repo.base,
      ios: repo.base,
      landing: repo.base,
      demo: repo.base,
      relay: repo.base,
    },
    liveVersions: {
      publicMac: "1.0.350",
      publicWindows: "1.0.350",
      publicLinux: "1.0.350",
      publicAndroid: "1.0.350",
      ios: "1.0.350",
    },
  });

  const byId = Object.fromEntries(plan.channels.map((c) => [c.id, c]));

  assert.equal(plan.parity.policy, RELEASE_VERSION_POLICY);
  assert.equal(plan.parity.desktop.status, "release-required");
  assert.equal(plan.parity.desktop.targetVersion, "1.0.351");
  assert.equal(byId["public-mac"].status, "required");
  assert.equal(byId["public-windows"].status, "required");
  assert.equal(byId["public-linux"].status, "required");

  assert.equal(plan.parity.mobile.status, "current");
  assert.equal(plan.parity.mobile.required, false);
  assert.equal(byId["internal-testflight-ios"].status, "skip");
  assert.equal(byId["public-android"].status, "skip");

  const table = formatSummaryTable(plan);
  assert.match(table, /independent-platforms/u);
  assert.match(table, /public-windows/u);
  assert.match(table, /public-linux/u);
  assert.match(table, /public-android/u);
});

test("version drift alone never requires a build", (t) => {
  const repo = createRepoFixture("1.0.351");
  t.after(repo.cleanup);

  const plan = classifyPublicChannels({
    platforms: "all",
    repository: repo.root,
    head: repo.base,
    baselines: {
      publicMac: repo.base,
      publicWindows: repo.base,
      publicLinux: repo.base,
      publicAndroid: repo.base,
      ios: repo.base,
      landing: repo.base,
      demo: repo.base,
      relay: repo.base,
    },
    liveVersions: {
      publicMac: "1.0.350",
      publicWindows: "1.0.349",
      publicLinux: "1.0.350",
      ios: "1.0.350",
      publicAndroid: "1.0.351",
    },
  });

  const byId = Object.fromEntries(plan.channels.map((c) => [c.id, c]));

  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(plan.parity.mobile.status, "current");
  assert.equal(plan.parity.mobile.androidVersionCode, 100351);

  for (const id of [
    "public-mac",
    "public-windows",
    "public-linux",
    "internal-testflight-ios",
    "public-android",
  ]) {
    assert.equal(byId[id].status, "skip", id);
    assert.equal(byId[id].targetVersion, byId[id].liveVersion, id);
  }
});

test("shared mobile change selects both requested mobile platforms and skips desktops", (t) => {
  const repo = createRepoFixture("1.0.351");
  t.after(repo.cleanup);

  const head = repo.save({
    "apps/mobile/src/App.tsx": "export const mobile = 2;\n",
  });

  const plan = classifyPublicChannels({
    platforms: "all",
    repository: repo.root,
    head,
    baselines: {
      publicMac: repo.base,
      publicWindows: repo.base,
      publicLinux: repo.base,
      publicAndroid: repo.base,
      ios: repo.base,
      landing: repo.base,
      demo: repo.base,
      relay: repo.base,
    },
    liveVersions: {
      publicMac: "1.0.351",
      publicWindows: "1.0.351",
      publicLinux: "1.0.351",
      ios: "1.0.350",
      publicAndroid: "1.0.350",
    },
  });

  const byId = Object.fromEntries(plan.channels.map((c) => [c.id, c]));

  assert.equal(plan.parity.desktop.status, "current");
  assert.equal(byId["public-mac"].status, "skip");
  assert.equal(byId["public-windows"].status, "skip");
  assert.equal(byId["public-linux"].status, "skip");

  assert.equal(plan.parity.mobile.status, "release-required");
  assert.equal(byId["internal-testflight-ios"].status, "required");
  assert.equal(byId["public-android"].status, "required");
});

test("assertPreparedVersionParity fails closed on version, commit, arch, versionCode, or missing lockstep peer", () => {
  const ok = assertPreparedVersionParity({
    expectedVersion: "1.0.351",
    expectedCommit: COMMIT_A,
    mac: { version: "1.0.351", sourceCommit: COMMIT_A },
    windows: {
      version: "1.0.351",
      sourceCommit: COMMIT_A,
      arches: ["x64", "arm64"],
    },
    linux: {
      version: "1.0.351",
      sourceCommit: COMMIT_A,
      arches: ["x64", "arm64"],
    },
    ios: { version: "1.0.351", sourceCommit: COMMIT_A },
    android: {
      version: "1.0.351",
      sourceCommit: COMMIT_A,
      packageName: "com.omnyohq.app",
      versionCode: 100351,
    },
    requireDesktopLockstep: true,
    requireMobileLockstep: true,
  });

  assert.equal(ok.desktopVerified, true);
  assert.equal(ok.mobileVerified, true);
  assert.equal(ok.androidVersionCode, 100351);

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        mac: { version: "1.0.351", sourceCommit: COMMIT_A },
        windows: {
          version: "1.0.349",
          sourceCommit: COMMIT_A,
          arches: ["x64", "arm64"],
        },
        linux: {
          version: "1.0.351",
          sourceCommit: COMMIT_A,
          arches: ["x64", "arm64"],
        },
        requireDesktopLockstep: true,
      }),
    /public-windows has version 1\.0\.349, expected 1\.0\.351/u,
  );

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        mac: { version: "1.0.351", sourceCommit: COMMIT_A },
        windows: {
          version: "1.0.351",
          sourceCommit: COMMIT_A,
          arches: ["x64"],
        },
        linux: {
          version: "1.0.351",
          sourceCommit: COMMIT_A,
          arches: ["x64", "arm64"],
        },
        requireDesktopLockstep: true,
      }),
    /missing required arch arm64/u,
  );

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        mac: { version: "1.0.351", sourceCommit: COMMIT_A },
        requireDesktopLockstep: true,
      }),
    /public-windows receipt is required/u,
  );

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        ios: { version: "1.0.351", sourceCommit: COMMIT_A },
        android: {
          version: "1.0.351",
          sourceCommit: COMMIT_B,
          packageName: "com.omnyohq.app",
          versionCode: 100351,
        },
        requireMobileLockstep: true,
      }),
    /Release commit parity violation/u,
  );

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        ios: { version: "1.0.351", sourceCommit: COMMIT_A },
        android: {
          version: "1.0.351",
          sourceCommit: COMMIT_A,
          packageName: "com.omnyohq.app",
          versionCode: 100350,
        },
        requireMobileLockstep: true,
      }),
    /versionCode 100350, expected 100351/u,
  );

  assert.throws(
    () =>
      assertPreparedVersionParity({
        expectedVersion: "1.0.351",
        expectedCommit: COMMIT_A,
        ios: { version: "1.0.351", sourceCommit: COMMIT_A },
        requireMobileLockstep: true,
      }),
    /public-android receipt is required/u,
  );
});
