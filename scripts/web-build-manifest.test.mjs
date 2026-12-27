import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  computeWebCompatibilityHash,
  readWebSourceCommit,
  restampPackagedWebSourceCommit,
  uncommittedBuildInputs,
  writeWebBuildManifest,
} from "./web-build-manifest.mjs";
import {
  brotliCompressSync,
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
} from "node:zlib";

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
  await put(root, "assets/omnyo-logo.svg", "<svg/>");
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

  let prior = base;

  for (const path of [
    "packages/contract/src/index.ts",
    "apps/server/src/index.ts",
    "pnpm-lock.yaml",
    "scripts/build.mjs",
  ]) {
    await put(root, path, `// changed ${path}\n`);
    const next = await commitAll(root, path);

    const changed = await computeWebCompatibilityHash({
      repoRoot: root,
      commit: next,
    });

    assert.notEqual(changed, prior, path);
    prior = changed;
  }
});

test("uncommitted web or runtime inputs block the manifest; unrelated files do not", async (t) => {
  const { root, commit } = await fixture(t);

  await put(root, "docs/guide.md", "draft\n");
  assert.deepEqual(
    await uncommittedBuildInputs({ repoRoot: root, commit }),
    [],
  );

  for (const path of [
    "packages/ui/src/index.ts",
    "apps/server/src/index.ts",
    "pnpm-lock.yaml",
    "assets/omnyo-logo.svg",
  ]) {
    const original = await readFile(join(root, path));
    await put(root, path, "changed");
    const paths = await uncommittedBuildInputs({ repoRoot: root, commit });
    assert.deepEqual(
      paths.map((line) => line.trim().slice(2)),
      [path],
    );
    await put(root, path, original);
  }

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
  const script = "console.log('✓');\n";
  await put(root, "dist/assets/app.js", script);
  await put(root, "dist/assets/app.js.map", "{}\n");
  await put(root, "dist/web-build.json", "stale\n");

  const build = await writeWebBuildManifest({
    repoRoot: root,
    distDirectory: dist,
  });

  assert.equal(build.sourceCommit, commit);
  assert.deepEqual(build.files[0], {
    path: "assets/app.js",
    size: Buffer.byteLength(script),
    sha256: createHash("sha256").update(script).digest("hex"),
  });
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

test("restampPackagedWebSourceCommit updates index.html and compressed sidecars when web inputs are unchanged and rejects when they differ", async (t) => {
  const { root, commit: initialCommit } = await fixture(t);
  await put(
    root,
    "packages/omnyo-app/package.json",
    JSON.stringify({ name: "omnyo-app", version: "1.0.1" }),
  );
  const bumpCommit = await commitAll(root, "bump version only");

  const htmlFor = (sha) =>
    `<!doctype html><html><head>${"<!-- padding for compression -->".repeat(4)}<meta name="omnyo-web-source" content="${sha}"></head><body>ok</body></html>`;

  const dist = join(root, "dist");
  const initialHtml = htmlFor(initialCommit);
  await put(root, "dist/index.html", initialHtml);
  await put(
    root,
    "dist/index.html.br",
    brotliCompressSync(Buffer.from(initialHtml)),
  );
  await put(root, "dist/index.html.gz", gzipSync(Buffer.from(initialHtml)));
  await put(root, "dist/assets/app.js", "console.log(1);\n");

  const brPath = join(dist, "index.html.br");
  await rm(brPath);
  await mkdir(brPath);
  await assert.rejects(
    restampPackagedWebSourceCommit({
      repoRoot: root,
      distDirectory: dist,
      targetCommit: bumpCommit,
    }),
    /regular compressed asset/u,
  );
  assert.equal(await readWebSourceCommit(dist), initialCommit);
  await rm(brPath, { recursive: true });
  await writeFile(brPath, brotliCompressSync(initialHtml));

  const result = await restampPackagedWebSourceCommit({
    repoRoot: root,
    distDirectory: dist,
    targetCommit: bumpCommit,
  });

  assert.deepEqual(result, {
    restamped: true,
    previousCommit: initialCommit,
    sourceCommit: bumpCommit,
  });
  assert.equal(await readWebSourceCommit(dist), bumpCommit);
  assert.match(
    brotliDecompressSync(await readFile(join(dist, "index.html.br"))).toString(
      "utf8",
    ),
    new RegExp(bumpCommit, "u"),
  );
  assert.match(
    gunzipSync(await readFile(join(dist, "index.html.gz"))).toString("utf8"),
    new RegExp(bumpCommit, "u"),
  );

  const build = await writeWebBuildManifest({
    repoRoot: root,
    distDirectory: dist,
  });

  assert.equal(build.sourceCommit, bumpCommit);

  await put(root, "apps/app/src/index.ts", "export const changed = true;\n");
  const webEditCommit = await commitAll(root, "edit apps/app");

  await assert.rejects(
    restampPackagedWebSourceCommit({
      repoRoot: root,
      distDirectory: dist,
      targetCommit: webEditCommit,
    }),
    /web inputs differ/u,
  );
});
