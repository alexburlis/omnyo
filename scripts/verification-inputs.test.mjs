import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sha256Hex } from "./lib/build-cache.mjs";
import { fingerprint, sourceSnapshot } from "./lib/verification-inputs.mjs";

test("snapshots preserve full-byte identity across chunks, files and same-size edits", (t) => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "verification-inputs-")),
  );

  t.after(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  git("init", "--quiet");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    "base",
  );
  const head = git("rev-parse", "HEAD");
  const nested = join(root, "nested");
  mkdirSync(nested);

  const inputs = [
    ["nested/a", Buffer.alloc(1024 * 1024, 17)],
    ["nested/b", Buffer.alloc(1024 * 1024 + 3, 29)],
  ];

  for (const [file, bytes] of inputs) writeFileSync(join(root, file), bytes);

  const expected = () =>
    fingerprint(
      nested,
      head,
      head,
      process.execPath,
      process.version,
      process.platform,
      process.arch,
      process.env.NODE_OPTIONS,
      process.env.NODE_ENV,
      process.env.PATH,
      null,
      inputs.map(([file, bytes]) => [
        file,
        [lstatSync(join(root, file)).mode, sha256Hex(bytes)],
      ]),
    );

  const before = sourceSnapshot(nested, "HEAD");
  assert.equal(before, expected());
  const [file, bytes] = inputs[1];
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(join(root, file), bytes);
  const after = sourceSnapshot(nested, "HEAD");
  assert.notEqual(after, before);
  assert.equal(after, expected());
});
