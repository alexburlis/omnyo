import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  parsePrivateWebArgs,
  uploadPrivateWebSourcemaps,
} from "./private-web.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = resolve(fileURLToPath(import.meta.url), "../..");

const scriptPath = join(repoRoot, "scripts", "private-web.mjs");

test("parsePrivateWebArgs parses supported flags and rejects invalid combinations", () => {
  assert.deepEqual(parsePrivateWebArgs([]), {
    prepareOnly: false,
    skipSourcemaps: false,
    requireSourcemaps: false,
  });

  assert.deepEqual(parsePrivateWebArgs(["--prepare", "--skip-sourcemaps"]), {
    prepareOnly: true,
    skipSourcemaps: true,
    requireSourcemaps: false,
  });

  assert.deepEqual(parsePrivateWebArgs(["--require-sourcemaps"]), {
    prepareOnly: false,
    skipSourcemaps: false,
    requireSourcemaps: true,
  });

  assert.throws(
    () => parsePrivateWebArgs(["--bogus"]),
    /unknown option --bogus/u,
  );
  assert.throws(
    () => parsePrivateWebArgs(["--skip-sourcemaps", "--require-sourcemaps"]),
    /--skip-sourcemaps and --require-sourcemaps cannot be combined/u,
  );
});

test("uploadPrivateWebSourcemaps warns and skips when SENTRY_AUTH_TOKEN is missing unless required", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "private-web-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const distDir = join(scratch, "dist");
  const sourcemapsDir = join(scratch, ".sourcemaps");
  await mkdir(distDir, { recursive: true });
  await mkdir(sourcemapsDir, { recursive: true });

  const warnings = [];
  let ran = false;

  const skipped = await uploadPrivateWebSourcemaps({
    distDirectory: distDir,
    sourcemapsDirectory: sourcemapsDir,
    env: {},
    warn: (message) => warnings.push(message),
    runCommand: async () => {
      ran = true;
    },
  });

  assert.deepEqual(skipped, { status: "skipped", reason: "missing-token" });
  assert.equal(ran, false);
  assert.deepEqual(warnings, [
    "private:web: skipping Sentry sourcemap upload (SENTRY_AUTH_TOKEN not set)",
  ]);

  await assert.rejects(
    uploadPrivateWebSourcemaps({
      distDirectory: distDir,
      sourcemapsDirectory: sourcemapsDir,
      requireSourcemaps: true,
      env: { SENTRY_AUTH_TOKEN: "   " },
      runCommand: async () => {
        ran = true;
      },
    }),
    /SENTRY_AUTH_TOKEN is required/u,
  );
  assert.equal(ran, false);
});

test("uploadPrivateWebSourcemaps runs upload-web-sourcemaps with default or configured org and handles failures", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "private-web-upload-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const distDir = join(scratch, "dist");
  const sourcemapsDir = join(scratch, ".sourcemaps");
  await mkdir(distDir, { recursive: true });
  await mkdir(sourcemapsDir, { recursive: true });
  await writeFile(join(sourcemapsDir, "app.js.map"), "{}");

  const calls = [];

  const uploadedDefault = await uploadPrivateWebSourcemaps({
    distDirectory: distDir,
    sourcemapsDirectory: sourcemapsDir,
    env: { SENTRY_AUTH_TOKEN: "test-token" },
    nodeExecutable: "/usr/local/bin/node",
    uploadScriptPath: "/repo/scripts/upload-web-sourcemaps.mjs",
    runCommand: async (command, args) => {
      calls.push({ command, args });
    },
  });

  assert.deepEqual(uploadedDefault, {
    status: "uploaded",
    org: "burlis-management-gmbh",
  });
  assert.deepEqual(calls, [
    {
      command: "/usr/local/bin/node",
      args: [
        "/repo/scripts/upload-web-sourcemaps.mjs",
        "--dist",
        distDir,
        "--sourcemaps",
        sourcemapsDir,
        "--org",
        "burlis-management-gmbh",
      ],
    },
  ]);

  const uploadedCustom = await uploadPrivateWebSourcemaps({
    distDirectory: distDir,
    sourcemapsDirectory: sourcemapsDir,
    env: { SENTRY_AUTH_TOKEN: "test-token", SENTRY_ORG: " custom-org " },
    nodeExecutable: "/usr/local/bin/node",
    uploadScriptPath: "/repo/scripts/upload-web-sourcemaps.mjs",
    runCommand: async (command, args) => {
      calls.push({ command, args });
    },
  });

  assert.deepEqual(uploadedCustom, { status: "uploaded", org: "custom-org" });
  assert.equal(calls[1].args.at(-1), "custom-org");

  const warnings = [];

  const failedSoft = await uploadPrivateWebSourcemaps({
    distDirectory: distDir,
    sourcemapsDirectory: sourcemapsDir,
    env: { SENTRY_AUTH_TOKEN: "test-token" },
    warn: (message) => warnings.push(message),
    runCommand: async () => {
      throw new Error("sentry 502");
    },
  });

  assert.equal(failedSoft.status, "failed");
  assert.deepEqual(warnings, [
    "private:web: Sentry sourcemap upload failed: sentry 502",
  ]);

  await assert.rejects(
    uploadPrivateWebSourcemaps({
      distDirectory: distDir,
      sourcemapsDirectory: sourcemapsDir,
      requireSourcemaps: true,
      env: { SENTRY_AUTH_TOKEN: "test-token" },
      runCommand: async () => {
        throw new Error("sentry 502");
      },
    }),
    /sentry 502/u,
  );
});

test("uploadPrivateWebSourcemaps respects --skip-sourcemaps and missing directory checks", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "private-web-skip-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const warnings = [];
  let ran = false;

  const skippedByFlag = await uploadPrivateWebSourcemaps({
    distDirectory: join(scratch, "dist"),
    sourcemapsDirectory: join(scratch, "missing"),
    skipSourcemaps: true,
    env: { SENTRY_AUTH_TOKEN: "test-token" },
    warn: (message) => warnings.push(message),
    runCommand: async () => {
      ran = true;
    },
  });

  assert.deepEqual(skippedByFlag, { status: "skipped", reason: "flag" });
  assert.equal(ran, false);
  assert.deepEqual(warnings, []);

  const skippedMissingDir = await uploadPrivateWebSourcemaps({
    distDirectory: join(scratch, "dist"),
    sourcemapsDirectory: join(scratch, "missing"),
    env: { SENTRY_AUTH_TOKEN: "test-token" },
    warn: (message) => warnings.push(message),
  });

  assert.deepEqual(skippedMissingDir, {
    status: "skipped",
    reason: "missing-dir",
  });
  assert.deepEqual(warnings, []);

  await assert.rejects(
    uploadPrivateWebSourcemaps({
      distDirectory: join(scratch, "dist"),
      sourcemapsDirectory: join(scratch, "missing"),
      requireSourcemaps: true,
      env: { SENTRY_AUTH_TOKEN: "test-token" },
    }),
    /missing sourcemaps directory/u,
  );
});

test("private-web CLI exits cleanly with prefix on invalid flags", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [scriptPath, "--invalid-flag"], {
      cwd: repoRoot,
    }),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(
        String(error.stderr),
        /^private:web: unknown option --invalid-flag\n$/u,
      );

      return true;
    },
  );
});
