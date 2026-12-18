import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { filterMobileChangedPaths } from "./lib/mobile-inputs.mjs";

function createFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), "omnyo-mobile-inputs-test-"));

  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Omnyo Test"]);
  git(["config", "user.email", "test@omnyo.local"]);
  git(["config", "commit.gpgsign", "false"]);

  const manifests = new Map();
  const packagesByName = new Map();

  const save = (files, message = "update") => {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = join(root, relPath);
      mkdirSync(dirname(absPath), { recursive: true });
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
      "apps/mobile/package.json": {
        name: "@omnyo/mobile",
        dependencies: { "@omnyo/domain": "workspace:*" },
      },
      "apps/mobile/src/App.tsx": [
        'import { usedHelper } from "@omnyo/domain/used";',
        'import type { UnusedTypeOnly } from "@omnyo/domain/unused-type";',
        "export const mobile = usedHelper();",
        "export type X = UnusedTypeOnly;",
      ].join("\n"),
      "packages/domain/package.json": {
        name: "@omnyo/domain",
        exports: {
          ".": { source: "./src/index.ts" },
          "./used": { source: "./src/used.ts" },
          "./unused-type": { source: "./src/unused-type.ts" },
        },
      },
      "packages/domain/src/index.ts": "export const barrel = 1;\n",
      "packages/domain/src/used.ts": "export const usedHelper = () => 1;\n",
      "packages/domain/src/unused-type.ts":
        "export interface UnusedTypeOnly { ok: boolean }\n",
      "packages/domain/src/unrelated.ts": "export const unrelated = 1;\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    },
    "base",
  );

  const loadGraph = (revision) => {
    const revPackagesByName = new Map();
    const revManifests = new Map();

    for (const pkgPath of [
      "apps/mobile/package.json",
      "packages/domain/package.json",
    ]) {
      try {
        const parsed = JSON.parse(git(["show", `${revision}:${pkgPath}`]));
        const dir = dirname(pkgPath);
        revPackagesByName.set(parsed.name, dir);
        revManifests.set(dir, parsed);
      } catch {
        continue;
      }
    }

    return { packagesByName: revPackagesByName, manifests: revManifests };
  };

  void manifests;
  void packagesByName;

  return {
    root,
    base,
    save,
    loadGraph,
    changed(b, h) {
      return git(["diff", "--name-only", b, h]).split("\n").filter(Boolean);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("ignores import-type and unrelated package files while tracking runtime imports", (t) => {
  const repo = createFixtureRepo();
  t.after(repo.cleanup);

  const h1 = repo.save({
    "packages/domain/src/unused-type.ts":
      "export interface UnusedTypeOnly { ok: string }\n",
    "packages/domain/src/unrelated.ts": "export const unrelated = 2;\n",
    "packages/domain/src/index.ts": "export const barrel = 2;\n",
  });

  const ignored = filterMobileChangedPaths({
    repository: repo.root,
    baseline: repo.base,
    headCommit: h1,
    changedPaths: repo.changed(repo.base, h1),
    headGraph: repo.loadGraph(h1),
    loadGraph: repo.loadGraph,
    isIgnoredDocOrTest: () => false,
  });

  assert.deepEqual(ignored, []);

  const h2 = repo.save({
    "packages/domain/src/used.ts": "export const usedHelper = () => 2;\n",
  });

  const matched = filterMobileChangedPaths({
    repository: repo.root,
    baseline: repo.base,
    headCommit: h2,
    changedPaths: repo.changed(repo.base, h2),
    headGraph: repo.loadGraph(h2),
    loadGraph: repo.loadGraph,
    isIgnoredDocOrTest: () => false,
  });

  assert.deepEqual(matched, ["packages/domain/src/used.ts"]);
});

test("fails closed on unexported subpaths and tracks removed baseline files", (t) => {
  const repo = createFixtureRepo();
  t.after(repo.cleanup);

  const h1 = repo.save({
    "apps/mobile/src/App.tsx": [
      'import { missing } from "@omnyo/domain/missing-export";',
      "export const mobile = missing();",
    ].join("\n"),
    "packages/domain/src/unrelated.ts": "export const unrelated = 3;\n",
  });

  const fallbackMatched = filterMobileChangedPaths({
    repository: repo.root,
    baseline: repo.base,
    headCommit: h1,
    changedPaths: repo.changed(repo.base, h1),
    headGraph: repo.loadGraph(h1),
    loadGraph: repo.loadGraph,
    isIgnoredDocOrTest: () => false,
  });

  assert.equal(
    fallbackMatched.includes("packages/domain/src/unrelated.ts"),
    true,
  );

  const h2 = repo.save({
    "apps/mobile/src/App.tsx": "export const mobile = 1;\n",
  });

  rmSync(join(repo.root, "packages/domain/src/used.ts"));
  execFileSync("git", ["add", "-A"], { cwd: repo.root });
  execFileSync("git", ["commit", "-m", "drop used"], { cwd: repo.root });

  const h3 = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo.root,
    encoding: "utf8",
  }).trim();

  const deletedMatched = filterMobileChangedPaths({
    repository: repo.root,
    baseline: repo.base,
    headCommit: h3,
    changedPaths: repo.changed(repo.base, h3),
    headGraph: repo.loadGraph(h3),
    loadGraph: repo.loadGraph,
    isIgnoredDocOrTest: () => false,
  });

  assert.equal(deletedMatched.includes("packages/domain/src/used.ts"), true);
  void h2;
});
