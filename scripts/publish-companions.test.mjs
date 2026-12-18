import assert from "node:assert/strict";
import {
  copyFile,
  mkdtemp,
  realpath,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { sha256 } from "./lib/release-candidate-inputs.mjs";
import {
  parseCompanions,
  runCompanions,
  verifyDownload,
} from "./publish-companions.mjs";

async function setup(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "publish-test-")));
  t.after(() => rm(dir, { recursive: true }));
  const groups = [];
  const data = new Map();
  const remote = new Map();
  const uploads = [];
  const reads = [];

  for (const tag of ["windows", "linux", "android"]) {
    const artifacts = [];

    for (const kind of ["immutable", "alias", "feed"]) {
      const name = tag + "-" + kind;
      const source = kind === "alias" ? tag + "-immutable" : name;
      const bytes = Buffer.from(source);
      data.set(name, bytes);

      if (source === name) await writeFile(join(dir, name), bytes);
      artifacts.push({
        name,
        kind,
        source,
        size: bytes.length,
        sha256: sha256(bytes),
      });
    }

    groups.push({ tag, artifacts });
    remote.set(tag, []);
  }

  const input = {
    mode: "dry-run",
    commit: "a".repeat(40),
    version: "1.2.3",
    companionsDir: dir,
  };

  const effects = {
    verifyCompanions: async () => groups,
    clone: copyFile,
    checkMain: async () => {},
    checkGithub: async () => {},
    assets: async (tag) => remote.get(tag),
    upload: async (args) => {
      const tag = args[2];
      const name = basename(args[3]);
      uploads.push({ tag, name, clobber: args.includes("--clobber") });
      const bytes = data.get(name);
      remote.get(tag).push({
        name,
        state: "uploaded",
        size: bytes.length,
        digest: "sha256:" + sha256(bytes),
      });
    },
    fetch: async (url) => {
      const name = basename(new URL(url).pathname);
      reads.push(name);

      return new Response(data.get(name));
    },
    sleep: async () => {
      throw new Error("Unexpected retry");
    },
    now: Date.now,
  };

  const { digest } = await runCompanions(input, effects);

  return {
    effects,
    uploads,
    remote,
    reads,
    input: { ...input, expect: digest, mode: "publish" },
  };
}

test("defaults to dry run and refuses ambiguous modes or missing approvals", async (t) => {
  assert.equal(parseCompanions([]).mode, "dry-run");
  assert.throws(
    () => parseCompanions(["--dry-run", "--verify-only"]),
    /Choose/u,
  );
  assert.throws(() => parseCompanions(["--publish"]), /expect/u);
  const { effects, uploads, input, reads } = await setup(t);
  await assert.rejects(
    runCompanions({ ...input, expect: "0".repeat(64) }, effects),
    /digest/u,
  );
  assert.deepEqual(reads, []);
  await runCompanions({ ...input, mode: "verify-only" }, effects);
  assert.equal(reads.length, 9);
  assert.deepEqual(uploads, []);
});

test("reconciles all immutable assets before writing and requires exact main and CodeQL", async (t) => {
  const { effects, uploads, remote, input } = await setup(t);
  remote.get("android").push({
    name: "android-immutable",
    size: 1,
    state: "uploaded",
    digest: "sha256:" + "f".repeat(64),
  });
  await assert.rejects(runCompanions(input, effects), /Conflicting/u);
  remote.set("android", []);

  const reject = async () => {
    throw new Error("stale");
  };

  for (const key of ["checkMain", "checkGithub"])
    await assert.rejects(
      runCompanions(input, { ...effects, [key]: reject }),
      /stale/u,
    );
  await writeFile(join(input.companionsDir, "linux-feed"), "changed");
  await assert.rejects(runCompanions(input, effects), /Staged bytes/u);
  assert.deepEqual(uploads, []);
});

test("publishes concurrently across tags, versioned then alias then feed, and skips matching uploads", async (t) => {
  const { effects, uploads, input, reads } = await setup(t);
  await runCompanions(input, effects);
  assert.deepEqual(
    uploads.slice(0, 3).map((u) => u.tag),
    ["windows", "linux", "android"],
  );

  for (const tag of ["windows", "linux", "android"]) {
    assert.deepEqual(
      uploads.filter((u) => u.tag === tag),
      [
        { tag, name: tag + "-immutable", clobber: false },
        { tag, name: tag + "-alias", clobber: true },
        { tag, name: tag + "-feed", clobber: true },
      ],
    );
  }

  await runCompanions(input, effects);
  assert.equal(uploads.length, 9);
  assert.equal(reads.length, 18);
  assert.equal((await readdir(input.companionsDir)).length, 6);
});

test("does not retry a failed alias or advance its feed", async (t) => {
  const { effects, uploads, input } = await setup(t);
  const calls = [];
  await assert.rejects(
    runCompanions(input, {
      ...effects,
      upload: async (args) => {
        const name = basename(args[3]);
        calls.push(name);

        if (name === "linux-alias") throw new Error("ambiguous response");
        await effects.upload(args);
      },
    }),
    /Reconcile linux alias/u,
  );
  assert.deepEqual(
    calls.filter((n) => n.startsWith("linux")),
    ["linux-immutable", "linux-alias"],
  );
  assert.equal(uploads.length, 7);
});

test("streams CDN bytes, retries timeouts and stale metadata, and stops after three minutes", async () => {
  let time = 0;
  let calls = 0;
  const asset = { name: "latest.json", sha256: sha256("ok"), size: 2 };

  const effects = {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    fetch: async () => {
      calls++;

      if (calls === 1) {
        time += 75_000;
        throw new Error("timeout");
      }

      return new Response(calls === 2 ? "no" : "ok");
    },
  };

  await verifyDownload("android", asset, effects);
  assert.equal(calls, 3);
  const start = time;
  await assert.rejects(
    verifyDownload("android", asset, {
      ...effects,
      fetch: async () => new Response("no"),
    }),
    /verification failed/u,
  );
  assert.equal(time - start, 180_000);
});
