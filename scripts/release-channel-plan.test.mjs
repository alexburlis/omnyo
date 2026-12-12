import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  classifyPublicChannels,
  formatSummaryTable,
  parseArgs,
} from "./release-channel-plan.mjs";

function createRepoFixture() {
  const root = mkdtempSync(join(tmpdir(), "omnyo-release-plan-test-"));

  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Omnyo Test"]);
  git(["config", "user.email", "test@omnyo.local"]);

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
      "apps/app/package.json": {
        name: "@omnyo/app",
        dependencies: { "@omnyo/shared-ui": "workspace:*" },
      },
      "apps/app/src/index.ts": "export const app = 1;\n",
      "apps/desktop/package.json": {
        name: "@omnyo/desktop",
        dependencies: { "@omnyo/desktop-contract": "workspace:*" },
      },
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
        dependencies: { "@omnyo/domain": "workspace:*" },
      },
      "apps/relay/src/main.ts": "export const relay = 1;\n",
      "apps/mobile/package.json": { name: "@omnyo/mobile" },
      "apps/mobile/src/App.tsx": "export const mobile = 1;\n",
      "apps/mobile/scripts/testflight-distribute.mjs": "export const tf = 1;\n",
      "packages/shared-ui/package.json": { name: "@omnyo/shared-ui" },
      "packages/shared-ui/src/button.tsx": "export const btn = 1;\n",
      "packages/domain/package.json": { name: "@omnyo/domain" },
      "packages/domain/src/site-usage.ts": "export const siteUsage = 1;\n",
      "packages/domain/src/other.ts": "export const other = 1;\n",
      "standalone-plugins/chat-topics/src/index.ts":
        "export const topics = 1;\n",
    },
    "base",
  );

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

test("parseArgs parses summary, offline, and opt-in flags cleanly", () => {
  const parsed = parseArgs([
    "--offline",
    "--summary",
    "--allow-external-testflight",
    "--allow-public-app-store",
    "--source-directory",
    "/tmp/omnyo",
  ]);

  assert.equal(parsed.offline, true);
  assert.equal(parsed.summary, true);
  assert.equal(parsed.allowExternalTestflight, true);
  assert.equal(parsed.allowPublicAppStore, true);
  assert.equal(parsed.sourceDirectory, "/tmp/omnyo");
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
    assert.equal(byId["omnyo-landing"].status, "skip");
    assert.equal(byId["internal-testflight-ios"].status, "skip");
  } finally {
    repo.cleanup();
  }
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

test("SDK guide templates are packaged inputs even when written in Markdown", () => {
  const repo = createRepoFixture();

  try {
    const path = "packages/templates/src/templates/omnyo-guide-machines.md";
    const head = repo.save({ [path]: "Updated machine setup" });

    const privatePlan = {
      nativeBaselines: { ios: { sourceCommit: repo.base } },
      nativeImpact: [{ platform: "ios", paths: [path] }],
    };

    const live = repo.plan(head, { baselines: {}, privatePlan });
    const offline = repo.plan(head);

    for (const plan of [live, offline]) {
      const ios = repo.channelMap(plan)["internal-testflight-ios"];
      assert.equal(ios.status, "required");
      assert.deepEqual(ios.changedPaths, [path]);
    }

    assert.equal(repo.channelMap(offline)["public-mac"].status, "required");
  } finally {
    repo.cleanup();
  }
});
