import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  computeWebCompatibilityHash,
  uncommittedBuildInputs,
  writeWebBuildManifest,
} from "./web-build-manifest.mjs";

const execFileAsync = promisify(execFile);

const packages = {
  "apps/app": {
    name: "@omnyo/app",
    dependencies: {
      "@omnyo/ui": "workspace:*",
      "@omnyo/contract": "workspace:*",
    },
  },
  "apps/server": {
    name: "@omnyo/server",
    dependencies: { "@omnyo/contract": "workspace:*" },
  },
  "apps/host-daemon": { name: "@omnyo/host-daemon" },
  "apps/cli": { name: "@omnyo/cli" },
  "packages/bundled-plugins": { name: "@omnyo/bundled-plugins" },
  "packages/omnyo-app": { name: "omnyo-app" },
  "packages/contract": { name: "@omnyo/contract" },
  "packages/ui": { name: "@omnyo/ui" },
};

async function git(root, ...args) {
  return (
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
      { cwd: root },
    )
  ).stdout.trim();
}

async function put(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function commitAll(root, message) {
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", message);

  return git(root, "rev-parse", "HEAD");
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "web-build-manifest-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-q");
  await put(root, "package.json", "{}\n");
  await put(root, "pnpm-lock.yaml", "lockfileVersion: 9\n");
  await put(root, "README.md", "readme\n");
  await put(root, "docs/guide.md", "guide\n");
  await put(root, "scripts/build.mjs", "export {};\n");

  for (const [directory, manifest] of Object.entries(packages)) {
    await put(root, `${directory}/package.json`, JSON.stringify(manifest));
    await put(root, `${directory}/src/index.ts`, "export {};\n");
  }

  return { root, commit: await commitAll(root, "initial") };
}

test("web-only edits keep the compatibility hash; runtime input edits change it", async (t) => {
  const { root, commit } = await fixture(t);
  const base = await computeWebCompatibilityHash({ repoRoot: root, commit });

  for (const path of [
    "apps/app/src/index.ts",
    "packages/ui/src/index.ts",
    "README.md",
    "docs/guide.md",
  ]) {
    await put(root, path, `// ${path}\n`);
    const next = await commitAll(root, path);
    assert.equal(
      await computeWebCompatibilityHash({ repoRoot: root, commit: next }),
      base,
      path,
    );
  }

  for (const path of [
    "packages/contract/src/index.ts",
    "apps/server/src/index.ts",
    "pnpm-lock.yaml",
    "scripts/build.mjs",
  ]) {
    await put(root, path, `// changed ${path}\n`);
    const next = await commitAll(root, path);
    assert.notEqual(
      await computeWebCompatibilityHash({ repoRoot: root, commit: next }),
      base,
      path,
    );
  }
});

test("uncommitted web or runtime inputs block the manifest; unrelated files do not", async (t) => {
  const { root, commit } = await fixture(t);

  await put(root, "docs/guide.md", "draft\n");
  assert.deepEqual(
    await uncommittedBuildInputs({ repoRoot: root, commit }),
    [],
  );

  await put(root, "packages/ui/src/index.ts", "// draft\n");
  assert.equal(
    (await uncommittedBuildInputs({ repoRoot: root, commit })).length,
    1,
  );

  assert.match(
    (
      await uncommittedBuildInputs({ repoRoot: root, commit: "a".repeat(40) })
    )[0],
    /^HEAD is /u,
  );
});

test("the manifest lists packaged files and names the stamped commit", async (t) => {
  const { root, commit } = await fixture(t);
  const dist = join(root, "dist");
  await put(
    root,
    "dist/index.html",
    `<html><head><meta name="omnyo-web-source" content="${commit}"></head></html>`,
  );
  await put(root, "dist/assets/app.js", "console.log(1);\n");
  await put(root, "dist/assets/app.js.map", "{}\n");
  await put(root, "dist/web-build.json", "stale\n");

  const build = await writeWebBuildManifest({
    repoRoot: root,
    distDirectory: dist,
  });

  assert.equal(build.sourceCommit, commit);
  assert.equal(
    build.compatibilityHash,
    await computeWebCompatibilityHash({ repoRoot: root, commit }),
  );
  assert.deepEqual(
    build.files.map((file) => file.path),
    ["assets/app.js", "index.html"],
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(dist, "web-build.json"), "utf8")),
    build,
  );
});
