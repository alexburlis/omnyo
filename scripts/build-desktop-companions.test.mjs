import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  companionTargetLayout,
  extractCompanionNativePins,
  parseCompanionPlatforms,
} from "./build-desktop-companions.mjs";

test("extracts all 10 win32/linux native companion pins directly from repo pnpm-lock.yaml", async () => {
  const lockText = await readFile(
    new URL("../pnpm-lock.yaml", import.meta.url),
    "utf8",
  );

  const pins = extractCompanionNativePins(lockText);
  assert.equal(Object.keys(pins).length, 10);

  for (const [spec, entry] of Object.entries(pins)) {
    assert.equal(spec, `${entry.name}@${entry.version}`);
    assert.ok(entry.sha512.length > 20);
  }
});

test("computes expected desktop companion artifact and feed names", () => {
  assert.deepEqual(companionTargetLayout("windows", "x64", "1.0.378"), {
    name: "omnyo-1.0.378-x64.exe",
    alias: "Omnyo-Windows-x64.exe",
    feed: "public-beta.yml",
    appDir: "release/win-unpacked",
  });
  assert.deepEqual(companionTargetLayout("windows", "arm64", "1.0.378"), {
    name: "omnyo-1.0.378-arm64.exe",
    alias: "Omnyo-Windows-arm64.exe",
    feed: "public-beta-arm64.yml",
    appDir: "release/win-arm64-unpacked",
  });
  assert.deepEqual(companionTargetLayout("linux", "x64", "1.0.378"), {
    name: "omnyo-1.0.378-x86_64.AppImage",
    alias: "Omnyo-Linux-x64.AppImage",
    feed: "public-beta-linux.yml",
    appDir: "release/linux-unpacked",
  });
  assert.deepEqual(companionTargetLayout("linux", "arm64", "1.0.378"), {
    name: "omnyo-1.0.378-arm64.AppImage",
    alias: "Omnyo-Linux-arm64.AppImage",
    feed: "public-beta-linux-arm64.yml",
    appDir: "release/linux-arm64-unpacked",
  });
});

test("requires a single explicit desktop platform even for repeated flags", () => {
  assert.deepEqual(parseCompanionPlatforms("windows"), ["windows"]);
  assert.deepEqual(parseCompanionPlatforms(["linux"]), ["linux"]);

  for (const value of [
    undefined,
    [],
    "darwin",
    "android",
    "windows,linux",
    "linux,linux",
    ["windows", "linux"],
    ["linux", "linux"],
  ]) {
    assert.throws(() => parseCompanionPlatforms(value), /exactly one/);
  }
});
