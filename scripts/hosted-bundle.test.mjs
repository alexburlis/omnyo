import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  checksum,
  decodeFiles,
  downloadBundle,
  materialize,
  message,
  verifyBundle,
} from "./lib/hosted-bundle.mjs";
import { pack, publishHosted } from "./lib/hosted-publisher.mjs";
import { digest, writeJson } from "./lib/release-review.mjs";
import { fingerprints } from "./lib/release-candidate-channels.mjs";

const app = "omnyo-demo",
  commit = "a".repeat(40);

async function fixture(t) {
  const out = await mkdtemp(join(await realpath(tmpdir()), "hosted-"));
  t.after(() => rm(out, { recursive: true, force: true }));

  const nonce = "a".repeat(36),
    stage = app + "-" + nonce;

  const dir = join(out, stage),
    root = join(dir, "public");

  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "index.html"), "demo");
  await writeFile(join(root, "assets/app.js"), "demo()");
  await writeJson(join(out, app + ".json"), {
    nonce,
    stage,
    commit,
    digest: digest(await fingerprints(dir)),
  });

  return { out, root, bytes: await pack(root) };
}

test("a signed Mac bundle restores exact files only for the target app and source", async (t) => {
  const { out, bytes } = await fixture(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");

  const signed = Buffer.concat([
    sign(null, message(app, commit, checksum(bytes)), privateKey),
    bytes,
  ]);

  const verify = (a = app, c = commit) =>
    verifyBundle(a, c, signed, [publicKey]);

  const output = join(out, "static");
  await materialize(verify(), output);
  assert.equal(await readFile(join(output, "assets/app.js"), "utf8"), "demo()");
  await assert.rejects(materialize(verify(), output), /EEXIST/);
  assert.throws(() => verify("omnyo-landing"), /signature/);
  assert.throws(() => verify(app, "b".repeat(40)), /signature/);
  await assert.rejects(
    downloadBundle(app, commit, () => new Response(signed)),
    /signature/,
  );
  signed[100] ^= 1;
  assert.throws(() => verify(), /signature/);

  for (const path of ["../oops", "/absolute", ".env", "index.html", "a//b"])
    assert.throws(
      () =>
        decodeFiles(
          gzipSync(
            JSON.stringify([
              ["index.html", ""],
              [path, ""],
            ]),
          ),
        ),
      /Unsafe/,
    );
});

test("deploy binds exact staged bytes, approval and public readback before pushing", async (t) => {
  const { out, bytes, root } = await fixture(t);

  const opts = {
    out,
    targets: [app],
    commit,
    overlay: "/private/overlay",
    expect: digest([{ app, commit, sha256: checksum(bytes) }]),
  };

  let published = 0;

  const io = {
    checkSource: () => {},
    publish: () => published++,
    downloadBundle: () => bytes,
  };

  await assert.rejects(
    publishHosted({ ...opts, expect: "invalid" }, io),
    /approval/,
  );
  assert.equal(published, 0);
  await publishHosted(opts, io);
  assert.equal(published, 1);
  await assert.rejects(
    publishHosted(opts, { ...io, downloadBundle: () => Buffer.of(1) }),
    /download mismatch/,
  );
  await writeFile(join(root, "index.html"), "changed");
  await assert.rejects(publishHosted(opts, io), /Staged content/);
  assert.equal(published, 2);
});
