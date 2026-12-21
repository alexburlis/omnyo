import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  afterMerge,
  parsePipeline,
  releaseTiming,
  runPipeline,
} from "./prepared-release.mjs";
import { verifyCheckRuns } from "./lib/release-codeql.mjs";
import { basename, join } from "node:path";
import test from "node:test";
import {
  buildSteps,
  createRealEffects,
  defaultOutputDirectory,
  feedRuntimeVersion,
  parseArguments,
  requireBridgePublicFeed,
  runRelease,
} from "./public-mac-release.mjs";
import {
  ALIAS_ASSET_NAME,
  FEED_NAME,
} from "../packages/config/src/public-mac-release.mjs";

const root = "/repo";

const testEnv = { PATH: "/usr/local/bin" };

const version = "0.46.365+private.1";

const commit = "a".repeat(40);

const archive = "stapled zip bytes";

const zip = "omnyo-0.46.365-arm64.zip";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

const publishedFeed = (runtimeVersion) =>
  `version: 0.46.365\nfiles:\n  - url: omnyo-0.46.365-arm64.zip\nomnyoPrivate:\n  appId: dev.omnyo.beta\n  runtimeVersion: ${runtimeVersion}\n  protocolVersion: 254\n`;

function createEffects({
  dirty = "",
  subject,
  origin = "https://github.com/alexburlis/omnyo.git",
  remoteCommit = commit,
  versions,
  feed = publishedFeed("0.46.365+private.1"),
} = {}) {
  const files = new Map([
    [
      "/repo/apps/desktop/package.json",
      JSON.stringify({ version: versions?.[0] ?? version }),
    ],
    [
      "/repo/packages/omnyo-app/package.json",
      JSON.stringify({ version: versions?.[1] ?? version }),
    ],
    [
      "/repo/packages/host-daemon-contract/src/protocol.ts",
      "export const HOST_DAEMON_PROTOCOL_VERSION = 254 as const;\n",
    ],
    ["/usr/local/bin/op", ""],
    ["/overlay.env", ""],
    [`/repo/apps/desktop/release/${zip}`, archive],
  ]);

  const calls = [];
  const logs = [];
  let clock = 1000;
  const hashes = new Map();
  const uploads = new Map();

  const effects = {
    actions: [],
    calls,
    logs,
    sleep: async () => {},
    withQueue: async (run) => {
      calls.push(["queue-in"]);

      try {
        return await run();
      } finally {
        calls.push(["queue-out"]);
      }
    },
    releaseAssets: async () =>
      effects.releaseMissing
        ? null
        : [...uploads].map(([url, hash]) => ({
            name: basename(url),
            state: "uploaded",
            digest: "sha256:" + hash,
          })),
    rename: async (from, to) => {
      assert.ok(files.has(from));
      files.set(to, files.get(from));
      files.delete(from);
    },
    files,
    log: (line) => logs.push(line),
    git: async (args) => {
      calls.push(["git", ...args]);

      if (args[0] === "status") return dirty;

      if (args[0] === "remote") return origin;

      if (args[0] === "ls-remote") return remoteCommit + "\trefs/heads/main\n";

      if (args[0] === "rev-parse") return `${commit}\n`;

      return `${subject ?? `Release Omnyo ${version}`}\n`;
    },
    realpath: async (path) => path,
    readText: async (path) => {
      if (!files.has(path)) throw new Error(`missing ${path}`);

      return files.get(path);
    },
    writeText: async (path, text) => {
      files.set(path, text);
    },
    exists: async (path) => files.has(path),
    modifiedAt: async () => clock + 1,
    verifyBundlePermissions: async () => {},
    now: () => clock,
    advance: (ms) => {
      clock += ms;
    },
    listDirectory: async () => [],
    makeDirectory: async (path) => calls.push(["mkdir", path]),
    copyFile: async (from, to) => {
      calls.push(["copy", from, to]);
      files.set(to, files.get(from) ?? "");
    },
    prepareRuntime: async ({ outputDirectory }) => {
      files.set(outputDirectory + "/runtime-prepared.json", "{}");
      files.set(outputDirectory + "/runtime/dist/runtime-identity.json", "{}");
    },
    refreshRuntimeIdentity: async () => {
      calls.push(["refresh-runtime-identity"]);
    },
    verifyBundledHostArtifactSignature: async ({ appPath }) => {
      calls.push(["verify-bundled-host-artifact-signature", appPath]);
    },
    fileSize: async (path) => Buffer.byteLength(files.get(path)),
    sha256: async (path) => digest(files.get(path)),
    downloadText: async (url) => {
      calls.push(["download-text", url]);

      return feed;
    },
    downloadSha256: async (url, { allowMissing = false } = {}) => {
      calls.push(["download", url]);

      if (hashes.has(url)) return hashes.get(url);

      if (uploads.has(url)) return uploads.get(url);

      if (allowMissing) return null;
      throw new Error(`missing published asset ${url}`);
    },
    corrupt: (url) => hashes.set(url, "different"),
    exec: async (action, { allowFailure = false } = {}) => {
      effects.actions.push(action);
      calls.push(["exec", ...action.argv]);

      if (action.argv.includes("submit"))
        files.set("/out/notary-submission.json", "{}");

      if (action.argv.includes("finish")) {
        files.set("/out/" + zip, files.get("/out/submitted.zip"));
        files.set(
          "/out/notary-result.json",
          JSON.stringify({
            status: "complete",
            stapled: true,
            sourceCommit: commit,
            version,
            protocolVersion: 254,
            teamId: "Z7T4C33A35",
            notarization: { id: "id", status: "Accepted" },
            archive: {
              sha256: digest(archive),
              bytes: Buffer.byteLength(archive),
            },
          }),
        );
      }

      if (action.argv.includes("desktop:public-update-feed"))
        files.set(action.argv[action.argv.indexOf("--output") + 1], "feed");

      if (action.argv[0] === "gh" && action.argv[2] === "upload") {
        const file = action.argv[4];
        const repository = action.argv[action.argv.indexOf("-R") + 1];
        uploads.set(
          `https://github.com/${repository}/releases/download/macos/${basename(file)}`,
          digest(files.get(file)),
        );
      }

      return { code: allowFailure && effects.releaseMissing ? 1 : 0 };
    },
  };

  return effects;
}

const run = (argv, effects, env = testEnv) =>
  runRelease({
    root,
    argv: [
      "--credential-overlay",
      "/overlay.env",
      ...argv,
      "--output-dir",
      "/out",
    ],
    effects,
    env,
    repository: "owner/releases",
  });

test("the public Mac CLI directs new builds and uploads to the guarded pipeline before any external work", () => {
  for (const flags of [[], ["--prepare"], ["--promote"]]) {
    const result = spawnSync(
      process.execPath,
      ["scripts/public-mac-release.mjs", ...flags, "--output-dir", "/unused"],
      {
        cwd: join(import.meta.dirname, ".."),
        encoding: "utf8",
        env: { PATH: "" },
      },
    );

    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /release:prepare.*release:ready.*release:publish/u,
    );
  }
});

test("parses modes and the output directory", () => {
  assert.deepEqual(parseArguments([]), {
    mode: "publish",
    outputDirectory: null,
    credentialOverlay: null,
    hostSigningOverlay: null,
  });
  assert.equal(parseArguments(["--plan"]).mode, "plan");
  assert.equal(parseArguments(["--prepare"]).mode, "prepare");
  assert.equal(parseArguments(["--promote"]).mode, "promote");
  assert.equal(
    parseArguments(["--prepare", "--output-dir", "/x"]).outputDirectory,
    "/x",
  );
  assert.equal(
    parseArguments(["--prepare", "--host-signing-overlay", "/sign.1p"])
      .hostSigningOverlay,
    "/sign.1p",
  );
  assert.throws(() => parseArguments(["--plan", "--prepare"]), /combined/u);
  assert.throws(() => parseArguments(["--output-dir"]), /needs a path/u);
  assert.throws(
    () => parseArguments(["--host-signing-overlay"]),
    /needs a path/u,
  );
  assert.throws(() => parseArguments(["--publish"]), /Unknown argument/u);
});

test("plan reads an untagged release identity without publishing", async () => {
  const effects = createEffects({
    versions: ["1.0.1", "1.0.1"],
    subject: "Release Omnyo 1.0.1",
  });

  await run(["--plan"], effects);

  const plan = effects.logs.join("\n");

  assert.match(plan, /1\.0\.1 \(a{40}\)/u);
  assert.match(plan, /omnyo-1\.0\.1-arm64\.zip/u);
  assert.deepEqual(
    effects.calls.filter(([kind]) => kind !== "git"),
    [],
  );
});

test("defaults to the public source repository for macOS releases", async () => {
  const effects = createEffects();

  await runRelease({
    root,
    argv: ["--plan", "--credential-overlay", "/overlay.env"],
    effects,
    env: testEnv,
  });

  assert.match(
    effects.logs.join("\n"),
    /Publish to alexburlis\/omnyo release macos/u,
  );
  assert.equal(
    defaultOutputDirectory("1.0.2", { env: {}, tempDir: "/tmp/test-tmp" }),
    "/tmp/test-tmp/omnyo-public-mac-release/1.0.2",
  );
  assert.equal(
    defaultOutputDirectory("1.0.2", {
      env: { OMNYO_RELEASE_OUTPUT_DIR: "/custom/out" },
      tempDir: "/tmp/test-tmp",
    }),
    "/custom/out/1.0.2",
  );
});

test("an absent feed allows the first 1.x release at the new public destination", async () => {
  const effects = createEffects({ feed: null });

  await requireBridgePublicFeed({
    effects,
    repository: "alexburlis/omnyo",
    version: "1.0.185",
  });
  await assert.rejects(
    requireBridgePublicFeed({
      effects,
      repository: "owner/releases",
      version: "1.0.185",
    }),
    /public_feed_not_bridge_capable/u,
  );
});

test("a transient 404 cannot hide an existing feed", async () => {
  const effects = createEffects({ feed: null });
  effects.releaseAssets = async () => [{ name: FEED_NAME }];
  await assert.rejects(
    requireBridgePublicFeed({
      effects,
      repository: "alexburlis/omnyo",
      version: "1.0.185",
    }),
    /listed on GitHub but unavailable/u,
  );
});

test("an untagged publish is refused before any build while the public feed is older than the bridge", async () => {
  const untagged = {
    versions: ["1.0.1", "1.0.1"],
    subject: "Release Omnyo 1.0.1",
  };

  for (const feed of [
    publishedFeed("0.46.365+private.1"),
    "version: 0.46.365\n",
  ]) {
    const effects = createEffects({ ...untagged, feed });

    await assert.rejects(
      run([], effects),
      /Untagged public release 1\.0\.1 refused before any effect: .*\(public_feed_not_bridge_capable\)/u,
    );
    const reads = effects.calls.filter(([kind]) => kind !== "git");
    assert.equal(reads.length, 1);
    const [[kind, url]] = reads;
    assert.equal(kind, "download-text");
    assert.equal(
      url.split("?")[0],
      `https://github.com/owner/releases/releases/download/macos/${FEED_NAME}`,
    );
  }

  const prepared = createEffects(untagged);
  await run(["--prepare"], prepared).catch(() => {});
  assert.equal(
    prepared.calls.some(([kind]) => kind === "download-text"),
    false,
  );
});

test("the public feed gate admits a bridge-capable feed and never holds a tagged release", async () => {
  for (const runtimeVersion of ["1.0.0+private.1", "'1.0.1'"]) {
    const effects = createEffects({ feed: publishedFeed(runtimeVersion) });

    await requireBridgePublicFeed({
      effects,
      repository: "owner/releases",
      version: "1.0.2",
    });
  }

  const tagged = createEffects();
  await requireBridgePublicFeed({
    effects: tagged,
    repository: "owner/releases",
    version: "1.0.1+private.1",
  });
  assert.deepEqual(tagged.calls, []);

  assert.equal(
    feedRuntimeVersion(publishedFeed("1.0.0+private.1")),
    "1.0.0+private.1",
  );
  assert.equal(feedRuntimeVersion("runtimeVersion: 1.0.1\n"), null);
});

test("plan prints every step and runs nothing", async () => {
  const effects = createEffects();

  await run(["--plan"], effects);

  const plan = effects.logs.join("\n");

  assert.match(plan, /Mode: plan/u);
  assert.match(plan, /0\.46\.365\+private\.1 \(a{40}\)/u);
  assert.match(plan, /omnyo-0\.46\.365-arm64\.zip/u);
  assert.deepEqual(
    effects.calls.filter(([kind]) => kind !== "git"),
    [],
  );
});

test("a cached redirect cannot hide a newer feed between release checks", async () => {
  const canonical = `https://github.com/owner/releases/releases/download/macos/${FEED_NAME}`;
  const cache = new Map();
  let current = publishedFeed("1.0.182");
  const effects = createEffects();
  effects.downloadText = async (url) => {
    assert.equal(url.split("?")[0], canonical);

    if (!cache.has(url)) cache.set(url, current);

    return cache.get(url);
  };

  const check = () =>
    requireBridgePublicFeed({
      effects,
      repository: "owner/releases",
      version: "1.0.183",
    });

  await check();
  current = publishedFeed("1.0.184");
  await assert.rejects(check(), /already serves newer version 1\.0\.184/u);
  assert.equal(cache.has(canonical), false);
});

test("prepare omits every publish action", async () => {
  const effects = createEffects();

  await run(["--prepare"], effects);

  const executed = effects.calls.filter(([kind]) => kind === "exec");

  const runtime = effects.actions.find((action) =>
    action.argv.includes("turbo"),
  );

  assert.deepEqual(runtime.env, {
    OMNYO_RUNTIME_MAC_SIGNING_TEAM: "Z7T4C33A35",
    OMNYO_DESKTOP_RELEASE_CHANNEL: "public-beta",
  });

  const desktop = effects.actions.find((action) =>
    action.argv.includes("desktop:build"),
  );

  assert.equal(desktop.env.OMNYO_DESKTOP_RELEASE_CHANNEL, "public-beta");

  const protectedActions = effects.actions.filter((action) =>
    action.argv.includes("/overlay.env"),
  );

  assert.equal(protectedActions.length, 3);
  assert.ok(
    protectedActions.every(
      (action) =>
        action.redact === true && action.argv[0] === "/usr/local/bin/op",
    ),
  );
  assert.equal(
    executed.some((call) => call.includes("gh")),
    false,
  );
  assert.equal(
    effects.calls.some(([kind]) => kind === "download" || kind === "probe"),
    false,
  );
  assert.equal(effects.files.get(`/out/${zip}`), archive);
  const receipt = JSON.parse(effects.files.get("/out/prepared-release.json"));
  assert.equal(receipt.sourceCommit, commit);
  assert.equal(receipt.archive.sha256, digest(archive));
  assert.ok(effects.files.has("/out/runtime-prepared.json"));
  assert.match(effects.logs.at(-1), /nothing was uploaded/u);
});

test("promotes a prepared build without loading signing credentials or rebuilding", async () => {
  const effects = createEffects();

  await run(["--prepare"], effects);
  effects.calls.length = 0;

  await runRelease({
    root,
    argv: ["--promote", "--output-dir", "/out"],
    effects,
    env: testEnv,
    repository: "owner/releases",
  });

  const executed = effects.calls.filter(([kind]) => kind === "exec");
  assert.ok(executed.some((call) => call.includes("upload")));
  assert.ok(executed.every(([, program]) => program === "gh"));
});

test("refuses a tampered prepared archive before making any publication call", async () => {
  const effects = createEffects();
  await run(["--prepare"], effects);
  effects.calls.length = 0;
  const scratch = await mkdtemp(join(tmpdir(), "public-mac-prepared-"));

  try {
    for (const [file, content] of effects.files) {
      if (file.startsWith("/out/"))
        await writeFile(join(scratch, basename(file)), content);
    }

    await writeFile(join(scratch, zip), "changed zip bytes");

    const real = createRealEffects({ root: scratch, env: testEnv });
    const readFixture = effects.readText;
    effects.realpath = real.realpath;
    effects.sha256 = real.sha256;
    effects.fileSize = real.fileSize;
    effects.readText = (path) =>
      path.startsWith(root + "/") ? readFixture(path) : real.readText(path);

    await assert.rejects(
      runRelease({
        root,
        argv: ["--promote", "--output-dir", scratch],
        effects,
        env: testEnv,
        repository: "owner/releases",
      }),
      /differs from its recorded bytes/u,
    );
    assert.equal(
      effects.calls.some(([kind]) => kind === "exec"),
      false,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("promotion reconciles matching immutable uploads and refuses different bytes", async () => {
  const effects = createEffects();
  await run(["--prepare"], effects);
  await run(["--promote"], effects);
  effects.calls.length = 0;
  await run(["--promote"], effects);

  const uploadedZip = () =>
    effects.calls.some(
      ([kind, program, , action, , path]) =>
        kind === "exec" &&
        program === "gh" &&
        action === "upload" &&
        path === `/out/${zip}`,
    );

  assert.equal(uploadedZip(), false);
  assert.ok(!effects.calls.some((call) => call.includes("upload")));

  effects.calls.length = 0;
  effects.corrupt(
    `https://github.com/owner/releases/releases/download/macos/${zip}`,
  );
  await assert.rejects(
    run(["--promote"], effects),
    /differs from the local file/u,
  );
  assert.equal(
    effects.calls.some((call) => call.includes("upload")),
    false,
  );
});

test("promotion stops if public main no longer points to the prepared commit", async () => {
  const effects = createEffects({ remoteCommit: "b".repeat(40) });
  await run(["--prepare"], effects);
  effects.calls.length = 0;
  await assert.rejects(
    run(["--promote"], effects),
    /exact commit currently on public main/u,
  );
  assert.equal(
    effects.calls.some(([kind]) => kind === "exec"),
    false,
  );
});

test("refuses a dirty checkout before running anything", async () => {
  for (const mode of ["--plan", "--prepare", []]) {
    const effects = createEffects({ dirty: " M apps/desktop/package.json\n" });

    await assert.rejects(
      run([mode].flat(), effects),
      /uncommitted or untracked changes/u,
    );
    assert.deepEqual(
      effects.calls.filter(([kind]) => kind !== "git"),
      [],
    );
  }
});

test("refuses version files that disagree or are not at a release commit", async () => {
  await assert.rejects(
    run([], createEffects({ versions: [version, "0.46.364+private.1"] })),
    /Version files disagree/u,
  );
  await assert.rejects(
    run([], createEffects({ subject: "Fix the sidebar" })),
    /not the release commit/u,
  );
  await assert.rejects(
    run([], createEffects({ versions: ["0.46", "0.46"] })),
    /is not a release version/u,
  );
});

test("requires public source and an external credential overlay", async () => {
  await assert.rejects(
    run(["--plan"], createEffects({ origin: "https://example.org/fork" })),
    /public Omnyo source checkout/u,
  );
  await assert.rejects(
    run([], createEffects({ remoteCommit: "b".repeat(40) })),
    /exact commit currently on public main/u,
  );
  await assert.rejects(
    run(
      ["--plan", "--credential-overlay", "/repo/notary.env"],
      createEffects(),
    ),
    /outside the checkout/u,
  );
  await assert.rejects(
    run(
      ["--plan"],
      createEffects({ subject: "Release private Omnyo " + version }),
    ),
    /not the release commit/u,
  );
});

test("refuses a non-empty output directory", async () => {
  const effects = createEffects();

  effects.listDirectory = async () => ["old.log"];

  await assert.rejects(run([], effects), /is not empty/u);
});

test("uploads the versioned zip, then the alias, then the feed", async () => {
  const effects = createEffects();

  await run([], effects);

  const uploads = effects.calls
    .filter(
      ([kind, program, command]) =>
        kind === "exec" && program === "gh" && command === "release",
    )
    .filter((call) => call.includes("upload"))
    .map((call) => call.find((part) => /\.(zip|yml)$/u.test(part)));

  assert.deepEqual(uploads, [
    `/out/${zip}`,
    `/out/${ALIAS_ASSET_NAME}`,
    `/out/${FEED_NAME}`,
  ]);

  const aliasUpload = effects.calls.find(
    (call) =>
      call.includes(`/out/${ALIAS_ASSET_NAME}`) && call.includes("upload"),
  );

  const feedUpload = effects.calls.find(
    (call) => call.includes(`/out/${FEED_NAME}`) && call.includes("upload"),
  );

  const zipUpload = effects.calls.find(
    (call) => call.includes(`/out/${zip}`) && call.includes("upload"),
  );

  assert.ok(aliasUpload.includes("--clobber"));
  assert.ok(feedUpload.includes("--clobber"));
  assert.equal(zipUpload.includes("--clobber"), false);
  assert.ok(
    effects.calls.findIndex(([kind]) => kind === "copy") <
      effects.calls.indexOf(aliasUpload),
  );
  assert.deepEqual(
    effects.calls.filter(([kind]) => kind === "download").map(([, url]) => url),
    [
      "https://github.com/owner/releases/releases/download/macos/omnyo-0.46.365-arm64.zip",
      `https://github.com/owner/releases/releases/download/macos/${ALIAS_ASSET_NAME}`,
      `https://github.com/owner/releases/releases/download/macos/${FEED_NAME}`,
    ],
  );
});

test("does not upload the feed when a published zip differs from the local one", async () => {
  const effects = createEffects();

  effects.corrupt(
    `https://github.com/owner/releases/releases/download/macos/${ALIAS_ASSET_NAME}`,
  );

  await assert.rejects(run([], effects), /differs from the local file/u);
  assert.equal(
    effects.calls.some(
      (call) => call.includes(`/out/${FEED_NAME}`) && call.includes("upload"),
    ),
    false,
  );
});

test("creates the release only when it is absent", async () => {
  const present = createEffects();

  await run([], present);
  assert.equal(
    present.calls.some((call) => call.includes("create")),
    false,
  );

  const absent = createEffects();

  absent.releaseMissing = true;
  await run([], absent);
  assert.ok(
    absent.calls.some(
      (call) =>
        call.includes("create") &&
        call[call.indexOf("--target") + 1] === commit,
    ),
  );
});

test("stops before publishing when notarization is not accepted", async () => {
  const effects = createEffects();
  const original = effects.exec;

  effects.exec = async (action, options) => {
    const outcome = await original(action, options);

    if (action.argv.includes("scripts/public-mac-notary.mjs"))
      effects.files.set(
        "/out/notary-result.json",
        JSON.stringify({ status: "complete", stapled: false }),
      );

    return outcome;
  };

  await assert.rejects(run([], effects), /not complete and accepted/u);
  assert.equal(
    effects.calls.some((call) => call.includes("gh")),
    false,
  );
});

test(
  "Mac bundles must be usable by accounts other than the installer",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "mac-bundle-modes-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const app = join(dir, "Omnyo.app");
    const unpacked = join(app, "app.asar.unpacked");
    const archive = join(app, "app.asar");
    const helper = join(unpacked, "helper");
    await mkdir(app);
    await mkdir(unpacked);
    await writeFile(archive, "archive");
    await writeFile(helper, "binary");
    await symlink(dir, join(unpacked, "link"));
    const effects = createRealEffects({ root: dir });
    await chmod(app, 0o755);
    await chmod(unpacked, 0o755);
    await chmod(archive, 0o644);
    await chmod(helper, 0o755);
    await effects.verifyBundlePermissions(app);

    for (const [path, restricted, normal] of [
      [archive, 0o600, 0o644],
      [unpacked, 0o700, 0o755],
      [helper, 0o744, 0o755],
    ]) {
      await chmod(path, restricted);
      await assert.rejects(
        effects.verifyBundlePermissions(app),
        /Restricted Mac bundle permissions/u,
      );
      await chmod(path, normal);
    }
  },
);

test("restricted Mac files block submission and a bad extraction blocks readiness", async () => {
  for (const failure of [1, 2]) {
    const effects = createEffects();
    const inspected = [];
    effects.verifyBundlePermissions = async (path) => {
      inspected.push(path);

      if (inspected.length === failure) throw new Error("restricted bundle");
    };

    await assert.rejects(run(["--prepare"], effects), /restricted bundle/u);
    assert.equal(
      effects.actions.some(({ argv }) => argv.includes("submit")),
      failure === 2,
    );
    assert.equal(effects.files.has("/out/prepared-release.json"), false);
    assert.match(inspected[0], /release\/mac-arm64\/Omnyo\.app$/u);

    if (failure === 2) assert.match(inspected[1], /extracted-.*\/Omnyo\.app$/u);
  }
});

test("a stale build product is rejected", async () => {
  const effects = createEffects();

  effects.modifiedAt = async () => 1;

  await assert.rejects(
    run(["--prepare"], effects),
    /was not produced by this build/u,
  );
});

test("passes a notarization child's output through the credential filter", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "public-mac-release-test-"));

  try {
    const effects = createRealEffects({
      root: scratch,
      env: { PATH: "" },
    });

    const logFile = join(scratch, "child.log");

    await effects.exec(
      {
        argv: [
          process.execPath,
          "-e",
          'const header = ["PRIVATE", "KEY"].join(" "); console.log("-----BEGIN " + header + "-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCSyntheticFixtureOnly\\n-----END " + header + "-----\\nstatus=ok");',
        ],
        cwd: scratch,
        env: {},
        timeoutMs: 20000,
        redact: true,
      },
      { logFile },
    );

    const log = await readFile(logFile, "utf8");

    assert.match(log, /status=ok/u);
    assert.doesNotMatch(log, /MIIEvQIBADANBgkqhkiG9w0BAQEFAASC/u);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("a failing credential redactor rejects a successful child", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "public-mac-release-redactor-"));

  try {
    const bin = join(scratch, "bin");
    const redactorPath = join(bin, "redact-stream");
    await mkdir(bin, { recursive: true });
    await writeFile(redactorPath, "#!/bin/sh\nexit 7\n", {
      mode: 0o700,
    });
    await assert.rejects(
      createRealEffects({
        root: scratch,
        env: { OMNYO_REDACT_STREAM_BIN: redactorPath },
      }).exec(
        {
          argv: [process.execPath, "-e", "process.exit(0)"],
          cwd: scratch,
          env: {},
          timeoutMs: 20000,
          redact: true,
        },
        { logFile: join(scratch, "child.log") },
      ),
      /redactor failed/u,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("a failing child reports its log path without its output", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "public-mac-release-test-"));

  try {
    const effects = createRealEffects({
      root: scratch,
      env: { PATH: "" },
    });

    const logFile = join(scratch, "child.log");

    await writeFile(join(scratch, "marker"), "");
    await assert.rejects(
      effects.exec(
        {
          argv: [
            process.execPath,
            "-e",
            "console.error('LEAK'); process.exit(3)",
          ],
          cwd: scratch,
          env: {},
          timeoutMs: 20000,
          redact: false,
        },
        { logFile },
      ),
      (error) =>
        error.message.includes(logFile) && !error.message.includes("LEAK"),
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("buildSteps includes redacted relay public asset sync before uploading feed when PUBLIC_ASSET_UPLOAD_TOKEN is set", () => {
  const identity = {
    version: "1.0.240",
    sourceCommit: "a".repeat(40),
    overlay: "/overlay.env",
    hostSigningOverlay: "/signing.env",
    tools: { op: "op" },
  };

  const withoutToken = buildSteps({
    root: "/repo",
    outputDirectory: "/out/1.0.240",
    identity,
    repository: "alexburlis/omnyo",
    env: {},
  });

  const publishWithout = withoutToken.find((step) => step.id === "publish");

  const hasUploadWithout = publishWithout.actions.some(
    (action) =>
      action.kind === "exec" &&
      action.argv.some((arg) => arg.includes("upload-relay-public-assets.mjs")),
  );

  assert.equal(hasUploadWithout, false);

  const withToken = buildSteps({
    root: "/repo",
    outputDirectory: "/out/1.0.240",
    identity,
    repository: "alexburlis/omnyo",
    env: {
      PUBLIC_ASSET_UPLOAD_TOKEN: "secret-upload-token",
      OMNYO_RELAY_ASSET_UPLOAD_URL: "https://stg.omnyo.link",
    },
  });

  const publishWith = withToken.find((step) => step.id === "publish");

  const uploadIndex = publishWith.actions.findIndex(
    (action) =>
      action.kind === "exec" &&
      action.argv.some((arg) => arg.includes("upload-relay-public-assets.mjs")),
  );

  const feedUploadIndex = publishWith.actions.findIndex(
    (action) =>
      action.kind === "exec" &&
      action.argv[0] === "gh" &&
      action.argv.some((arg) => arg.endsWith("public-beta-mac.yml")),
  );

  assert.ok(uploadIndex >= 0);
  assert.ok(feedUploadIndex > uploadIndex);
  assert.equal(publishWith.actions[uploadIndex].redact, true);
  assert.deepEqual(publishWith.actions[uploadIndex].argv.slice(1), [
    "/repo/scripts/upload-relay-public-assets.mjs",
    "--dist",
    "/out/1.0.240/runtime/app/dist",
    "--relay-url",
    "https://stg.omnyo.link",
  ]);
});

test("rejects ambiguous GitHub state before any upload", async () => {
  const effects = createEffects();
  await run(["--prepare"], effects);
  effects.releaseAssets = async () => [{ name: zip, state: "starter" }];
  await assert.rejects(run(["--promote"], effects), /Ambiguous release asset/u);
  effects.releaseAssets = async () => {
    throw new Error("metadata unavailable");
  };

  await assert.rejects(run(["--promote"], effects), /metadata unavailable/u);
  assert.ok(!effects.calls.some((call) => call.includes("gh")));
});

test("wait releases the queue and resumes without another build or submission", async () => {
  const effects = createEffects();
  const original = effects.exec;
  const queue = effects.withQueue;
  const admissions = [];
  effects.withQueue = (run, { build }) => {
    admissions.push(build);

    return queue(run);
  };

  effects.exec = (action, opts) => {
    if (action.argv.includes("wait")) {
      assert.deepEqual(
        effects.calls.filter(([kind]) => kind.startsWith("queue")),
        [["queue-in"], ["queue-out"]],
      );
      throw new Error("wait timed out");
    }

    return original(action, opts);
  };

  await assert.rejects(run(["--prepare"], effects), /wait timed out/u);
  effects.calls.length = 0;
  effects.exec = original;
  effects.files.delete("/repo/apps/desktop/release/" + zip);
  await run(["--resume"], effects);
  assert.deepEqual(admissions, [true, false]);
  assert.ok(
    !effects.calls.some(
      (call) => call.includes("submit") || call.includes("desktop:build"),
    ),
  );
  assert.ok(effects.calls.some((call) => call.includes("finish")));
  assert.equal(effects.files.get("/out/" + zip), archive);
  effects.calls.length = 0;
  await run(["--ready"], effects);
  assert.ok(!effects.calls.some(([kind]) => kind !== "git"));
  effects.files.set(
    "/out/notary-job.json",
    JSON.stringify({
      sourceCommit: commit,
      nativeRelease: { tools: { xcrun: "unexpected" } },
    }),
  );
  await assert.rejects(run(["--resume"], effects), /Notary job differs/u);
});

test("promotion stops before clobbering a modified alias or feed", async () => {
  const effects = createEffects();
  await run(["--prepare"], effects);
  const original = effects.exec;
  effects.exec = async (action, opts) => {
    const result = await original(action, opts);

    if (action.argv.includes("/out/" + zip))
      effects.files.set("/out/" + FEED_NAME, "swapped");

    return result;
  };

  await assert.rejects(run(["--promote"], effects), /asset changed/u);
  assert.ok(
    !effects.calls.some(
      (call) => call.includes("upload") && call.includes("/out/" + FEED_NAME),
    ),
  );
});

test("prepare signs host artifact via --host-signing-overlay, refreshes runtime identity, and verifies bundled signature", async () => {
  const effects = createEffects();
  effects.files.set("/signing.1p", "");

  await run(["--prepare", "--host-signing-overlay", "/signing.1p"], effects);

  const signIndex = effects.calls.findIndex(
    ([kind, ...argv]) =>
      kind === "exec" &&
      argv[0] === "/usr/local/bin/op" &&
      argv.includes("/signing.1p") &&
      argv.includes("scripts/sign-host-artifact.mjs") &&
      argv.includes("packages/omnyo-app/dist/host-artifact-signature.json"),
  );

  const refreshIndex = effects.calls.findIndex(
    ([kind]) => kind === "refresh-runtime-identity",
  );

  const desktopBuildIndex = effects.calls.findIndex(
    ([kind, ...argv]) => kind === "exec" && argv.includes("desktop:build"),
  );

  const verifySigIndex = effects.calls.findIndex(
    ([kind]) => kind === "verify-bundled-host-artifact-signature",
  );

  assert.ok(signIndex >= 0);
  assert.ok(refreshIndex > signIndex);
  assert.ok(desktopBuildIndex > refreshIndex);
  assert.ok(verifySigIndex > desktopBuildIndex);
});

test("rejects --host-signing-overlay inside the checkout", async () => {
  const effects = createEffects();
  effects.files.set("/repo/signing.1p", "");

  await assert.rejects(
    run(["--plan", "--host-signing-overlay", "/repo/signing.1p"], effects),
    /host signing credential overlay must be outside the checkout/u,
  );
});

const pipelineFixture = () => {
  const effects = createEffects();

  const args = [
    "--commit",
    commit,
    "--version",
    version,
    "--output-dir",
    "/out",
  ];

  const runMode = (mode, extra = [], env = testEnv) =>
    runPipeline({
      root,
      argv: [
        mode,
        ...args,
        ...(mode === "prepare" ? ["--credential-overlay", "/overlay.env"] : []),
        ...extra,
      ],
      effects,
      env,
    });

  Object.assign(effects, {
    protect: async () => {},
    queue: effects.withQueue,
    verifyLocally: async () => {
      effects.calls.push(["verify-locally"]);
    },
    ensureReleaseScan: async (sha) => {
      assert.equal(sha, commit);
      effects.calls.push(["scan", sha]);

      return { status: "queued", html_url: "https://example.org/run" };
    },
    checkGithub: async (sha) => {
      assert.equal(sha, commit);
      effects.calls.push(["check-github"]);
    },
    ios: async ({ verifyOnly }) => {
      effects.calls.push(["ios", verifyOnly]);

      return { iosBuild: 123, sourceCommit: commit, version };
    },
  });

  return { effects, runMode };
};

const companions = [
  "--windows-receipt",
  "/windows.json",
  "--linux-receipt",
  "/linux.json",
  "--android-receipt",
  "/android.json",
  "--ios-job",
  "/protected/job.json",
  "--require-desktop-lockstep",
  "--require-mobile-lockstep",
];

const desktopReceipt = {
  sourceCommit: commit,
  version,
  artifacts: { x64: {}, arm64: {} },
};

const androidReceipt = {
  sourceCommit: commit,
  version,
  packageName: "com.omnyohq.app",
  versionCode: 46365,
};

function companionFixture() {
  const fixture = pipelineFixture();
  const { effects } = fixture;

  const paths = new Map([
    ["/windows.json", desktopReceipt],
    ["/linux.json", desktopReceipt],
    ["/android.json", androidReceipt],
  ]);

  const realpath = effects.realpath;
  effects.realpath = async (path) => {
    if (paths.has(path)) {
      effects.calls.push(["companion", path]);

      if (!effects.files.has(path))
        throw Object.assign(new Error("not written"), { code: "ENOENT" });
    }

    return realpath(path);
  };

  const deliver = () => {
    for (const [path, receipt] of paths)
      effects.files.set(path, JSON.stringify(receipt));
  };

  return { ...fixture, deliver };
}

test("all three companions can arrive during Apple review while iOS runs first in the checks queue", async () => {
  const { effects, runMode, deliver } = companionFixture();
  const apple = Promise.withResolvers();
  const polling = Promise.withResolvers();
  const checked = Promise.withResolvers();
  const sealed = Promise.withResolvers();
  const original = effects.exec;
  effects.exec = async (action, options) => {
    if (action.argv.includes("wait")) {
      apple.resolve();
      await sealed.promise;
    }

    if (action.argv.includes("finish"))
      assert.ok(effects.files.has("/out/checks.json"));

    return original(action, options);
  };

  const write = effects.writeText;
  effects.writeText = async (path, data) => {
    await write(path, data);

    if (path === "/out/checks.json") sealed.resolve();
  };

  const phases = [];
  const queue = effects.queue;
  effects.queue = (work) =>
    queue(async () => {
      phases.push("enter");
      const result = await work();
      phases.push("exit");
      checked.resolve();

      return result;
    });

  const ios = effects.ios;
  effects.ios = async (options) => {
    if (!options.verifyOnly) {
      await apple.promise;
      phases.push("ios");
      await polling.promise;
    }

    return ios(options);
  };

  effects.verifyLocally = async () => {
    phases.push("checks");
  };

  effects.sleep = async () => {
    assert.deepEqual(
      effects.calls
        .filter(([kind]) => kind === "companion")
        .map(([, path]) => path)
        .sort(),
      ["/android.json", "/linux.json", "/windows.json"],
    );
    polling.resolve();
    await checked.promise;
    assert.ok(!effects.files.has("/out/checks.json"));
    deliver();
  };

  await runMode("prepare", [...companions, "--wait-for-companions"]);
  assert.deepEqual(phases, ["enter", "ios", "checks", "exit"]);
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
  const { parity } = await runMode("ready", companions);
  assert.equal(parity.desktopVerified, true);
  assert.equal(parity.mobileVerified, true);
  effects.files.set(
    "/android.json",
    JSON.stringify({ ...androidReceipt, versionCode: 123 }),
  );
  await assert.rejects(runMode("ready", companions), /versionCode/u);
  await assert.rejects(runMode("publish", companions), /versionCode/u);
  deliver();
  effects.files.set(
    "/windows.json",
    JSON.stringify({ ...desktopReceipt, extra: true }),
  );
  await assert.rejects(
    runMode("publish", companions),
    /Local verification differs/u,
  );
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
});

test("deferred companions time out without sealing, resume without resubmission, and never wait at promotion", async () => {
  const { effects, runMode, deliver } = companionFixture();
  let elapsed = 0;
  effects.sleep = async (ms) => {
    elapsed += ms;
    effects.advance(ms);
  };

  const deferred = [...companions, "--wait-for-companions"];
  await assert.rejects(
    runMode("prepare", deferred),
    /timed out.*windows.*linux.*android/iu,
  );
  assert.equal(elapsed, 30 * 60_000);
  assert.ok(!effects.files.has("/out/checks.json"));
  assert.ok(!effects.files.has("/out/prepared-release.json"));
  deliver();
  effects.sleep = () => assert.fail("unexpected wait");
  await runMode("prepare", deferred);
  assert.equal(
    effects.calls.filter((call) => call.includes("submit")).length,
    1,
  );
  effects.files.delete("/linux.json");

  for (const mode of ["ready", "publish"]) {
    await assert.rejects(runMode(mode, deferred), /--wait-for-companions/u);
    await assert.rejects(runMode(mode, companions), /not written/u);
    await assert.rejects(runMode(mode), /Local verification differs/u);
  }

  assert.ok(!effects.calls.some((call) => call.includes("upload")));
});

test("a failed iOS job stops waiting for absent companions and releases the checks queue", async () => {
  const { effects, runMode } = companionFixture();
  let sleeps = 0;
  effects.sleep = async (ms) => {
    sleeps++;
    effects.advance(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };

  effects.ios = async () => {
    throw new Error("iOS build failed");
  };

  await assert.rejects(
    runMode("prepare", [...companions, "--wait-for-companions"]),
    /iOS build failed/u,
  );
  assert.ok(sleeps <= 1);
  assert.ok(!effects.files.has("/out/checks.json"));
  assert.ok(!effects.files.has("/out/prepared-release.json"));
  assert.ok(!effects.calls.some(([kind]) => kind === "verify-locally"));
  assert.equal(effects.calls.at(-1)[0], "queue-out");
});

test("companion parity rejects missing evidence, drift and indirect paths before sealing", async () => {
  const { effects, runMode, deliver } = companionFixture();
  const deferred = [...companions, "--wait-for-companions"];
  await assert.rejects(
    runMode("prepare", ["--wait-for-companions"]),
    /--wait-for-companions/u,
  );
  await assert.rejects(
    runMode("prepare", ["--require-desktop-lockstep"]),
    /windows-receipt/u,
  );
  await assert.rejects(
    runMode("prepare", ["--require-mobile-lockstep"]),
    /android-receipt/u,
  );

  await assert.rejects(
    runMode("prepare", ["--wait-for-companions", "--ios-job", "/job"]),
    /--wait-for-companions/u,
  );
  assert.ok(!effects.calls.some((call) => call.includes("submit")));
  deliver();
  const realpath = effects.realpath;
  effects.realpath = (path) =>
    path === "/linux.json" ? "/elsewhere" : realpath(path);
  await assert.rejects(runMode("prepare", deferred), /direct linux receipt/u);
  effects.realpath = realpath;

  for (const [invalid, error] of [
    [{ sourceCommit: undefined }, /commit parity/u],
    [{ sourceCommit: "b".repeat(40) }, /commit parity/u],
    [{ version: "0.46.364" }, /version parity/u],
    [{ artifacts: undefined }, /architecture parity/u],
    [
      { arches: ["x64", "arm64"], artifacts: { x64: {} } },
      /missing required arch arm64/u,
    ],
  ]) {
    effects.files.set(
      "/windows.json",
      JSON.stringify({ ...desktopReceipt, ...invalid }),
    );
    await assert.rejects(runMode("prepare", deferred), error);
    assert.ok(!effects.files.has("/out/checks.json"));
    assert.ok(!effects.files.has("/out/prepared-release.json"));
  }
});

test("a prepared release overlaps checks with the Apple wait and measures the entire promotion", async () => {
  const { effects, runMode } = pipelineFixture();
  const apple = Promise.withResolvers();
  const checked = Promise.withResolvers();
  const original = effects.exec;
  effects.exec = async (action, options) => {
    if (action.argv.includes("wait")) {
      apple.resolve();
      await checked.promise;
    }

    if (action.argv.includes("finish"))
      assert.ok(effects.files.has("/out/checks.json"));

    return original(action, options);
  };

  effects.verifyLocally = async () => {
    await apple.promise;
    checked.resolve();
  };

  const ios = ["--ios-job", "/protected/job.json"];
  await runMode("prepare", ios);
  assert.ok(
    effects.calls.some(([kind, verifyOnly]) => kind === "ios" && !verifyOnly),
  );
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
  effects.calls.length = 0;
  effects.verifyLocally = () => assert.fail("should reuse the local checks");
  await runMode("prepare", ios);
  const ready = await runMode("ready", ios);
  assert.equal(effects.calls.filter(([kind]) => kind === "scan").length, 1);
  assert.equal(ready.archive.sha256, digest(archive));
  assert.equal(ready.iosBuild, 123);
  assert.ok(!effects.calls.some(([kind]) => kind === "exec"));
  const queued = effects.withQueue;
  effects.withQueue = async (work) => {
    effects.advance(120000);

    return queued(work);
  };

  const timing = await runMode("publish", [
    ...ios,
    "--requested-at-ms",
    String(effects.now()),
  ]);

  assert.equal(timing.met, false);
  assert.equal(timing.elapsedMs, 120000);
  assert.ok(
    effects.calls
      .filter(([kind]) => kind === "exec")
      .every(([, cmd]) => cmd === "gh"),
  );
  assert.equal(effects.calls.filter(([kind]) => kind === "download").length, 3);
  assert.ok(
    effects.calls
      .filter(([kind]) => kind === "ios")
      .every(([, verifyOnly]) => verifyOnly),
  );
});

test("the three final checks and feed generation overlap but all must succeed before sealing", async () => {
  const effects = createEffects();
  const checked = Promise.withResolvers();
  const running = new Set();
  const seen = new Set();

  const runCheck = async (label) => {
    seen.add(label);
    running.add(label);

    if (running.size === 4) checked.resolve();
    await checked.promise;
    running.delete(label);
  };

  const exec = effects.exec;
  effects.exec = async (action, opts) => {
    const [program] = action.argv;

    if (action.argv.includes("desktop:public-update-feed"))
      await runCheck("feed");

    if (program === "xcrun") await runCheck("ticket");

    if (program === "spctl") {
      await runCheck("gatekeeper");
      throw new Error("Gatekeeper rejected the archive");
    }

    return exec(action, opts);
  };

  effects.verifyBundledHostArtifactSignature = () => runCheck("host");
  await assert.rejects(run(["--prepare"], effects), /Gatekeeper rejected/u);
  assert.equal(seen.size, 4);
  assert.equal(running.size, 0);
  assert.equal(effects.files.has("/out/prepared-release.json"), false);
  assert.equal(effects.files.has("/out/" + FEED_NAME), false);
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
});

test("unusable or missing Apple evidence never grants a time credit", () => {
  for (const wait of [
    null,
    {},
    { startedAtMs: 500, endedAtMs: 125001 },
    { startedAtMs: 10000, endedAtMs: 5000 },
    { startedAtMs: 1, endedAtMs: 1.5 },
  ]) {
    const timing = releaseTiming(5000, 125000, wait);
    assert.equal(timing.appleWaitMs, 0);
    assert.equal(timing.met, false);
  }

  assert.equal(releaseTiming(null, 125000, null).met, null);
});

test("only Apple's accepted online wait inside the request window is excluded", async () => {
  const { effects, runMode } = pipelineFixture();
  const exec = effects.exec;
  const before = effects.now();
  effects.exec = async (action, options) => {
    if (action.argv.includes("wait")) effects.advance(310000);
    const outcome = await exec(action, options);

    if (action.argv.includes("finish")) {
      const file = "/out/notary-result.json";
      const result = JSON.parse(effects.files.get(file));
      result.notarization.wait = {
        startedAtMs: before + 5000,
        endedAtMs: before + 305000,
      };
      effects.files.set(file, JSON.stringify(result));
    }

    return outcome;
  };

  await runMode("prepare");
  effects.advance(109999);

  const measure = (time) =>
    runMode("publish", ["--requested-at-ms", String(time)]);

  const full = await measure(before);
  assert.equal(full.requestElapsedMs, 419999);
  assert.equal(full.appleWaitMs, 300000);
  assert.equal(full.nonAppleMs, 119999);
  assert.equal(full.met, true);
  const partial = await measure(before + 105000);
  assert.equal(partial.appleWaitMs, 200000);
  assert.equal(partial.nonAppleMs, 114999);
  const ready = await measure(effects.now());
  assert.equal(ready.appleWaitMs, 0);
  assert.equal(ready.nonAppleMs, 0);
  effects.advance(1);
  assert.equal((await measure(before)).met, false);
  const path = "/out/prepared-release.json";
  const receipt = JSON.parse(effects.files.get(path));
  receipt.appleWait.endedAtMs++;
  effects.files.set(path, JSON.stringify(receipt));
  await assert.rejects(measure(before), /Apple wait differs/u);
});

test("a fast Mac cannot establish live delivery of a companion build", async () => {
  const { effects, runMode } = pipelineFixture();
  const ios = ["--ios-job", "/protected/job.json"];
  await runMode("prepare", ios);
  const started = effects.now();
  effects.advance(119999);

  const timing = await runMode("publish", [
    ...ios,
    "--requested-at-ms",
    String(started),
  ]);

  assert.equal(timing.verifiedAtMs - timing.requestedAtMs, 119999);
  assert.equal(timing.macMet, true);
  assert.equal(timing.met, null);
});

test("a fast upload cannot hide a wait since the original release request", async () => {
  const { effects, runMode } = pipelineFixture();
  const requested = ["--requested-at-ms", String(effects.now())];
  await runMode("prepare");
  effects.advance(121000);
  const timing = await runMode("publish", requested);
  assert.equal(timing.elapsedMs, 0);
  assert.equal(timing.requestElapsedMs, 121000);
  assert.equal(timing.met, false);
});

test("missing request time stays unknown and invalid timestamps fail before writes", async () => {
  const { effects, runMode } = pipelineFixture();
  await runMode("prepare");

  for (const value of ["", "NaN", "-1", String(effects.now() + 1)]) {
    await assert.rejects(
      runMode("publish", ["--requested-at-ms", value]),
      /requested-at-ms/u,
    );
  }

  assert.ok(!effects.calls.some((call) => call.includes("upload")));
  const timing = await runMode("publish");
  assert.equal(timing.met, null);
  assert.equal(timing.requestElapsedMs, null);
});

test("incomplete checks, channel drift, stale proof and implicit relay writes stop publication", async () => {
  const { effects, runMode } = pipelineFixture();
  await runMode("prepare");
  await assert.rejects(
    runMode("publish", ["--ios-job", "/job"]),
    /Local verification differs/u,
  );
  await assert.rejects(
    runMode("publish", [], {
      ...testEnv,
      PUBLIC_ASSET_UPLOAD_TOKEN: "fixture",
    }),
    /Relay upload permission/u,
  );
  const check = effects.checkGithub;
  effects.checkGithub = () => {
    throw new Error("checks pending");
  };

  await assert.rejects(runMode("publish"), /checks pending/u);
  effects.checkGithub = check;
  const receipt = JSON.parse(effects.files.get("/out/checks.json"));
  effects.files.set(
    "/out/checks.json",
    JSON.stringify({ ...receipt, sourceCommit: "e".repeat(40) }),
  );
  await assert.rejects(runMode("publish"), /Local verification differs/u);
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
});

test("a failed check leaves no ready receipt and retries without rebuilding or resubmitting", async () => {
  const { effects, runMode } = pipelineFixture();
  const original = effects.verifyLocally;
  effects.verifyLocally = () => {
    throw new Error("tests failed");
  };

  await assert.rejects(runMode("prepare"), /tests failed/u);
  assert.ok(!effects.files.has("/out/checks.json"));
  assert.ok(!effects.files.has("/out/prepared-release.json"));
  effects.verifyLocally = original;
  await runMode("prepare");
  assert.equal(
    effects.calls.filter((call) => call.includes("submit")).length,
    1,
  );
  assert.equal(
    effects.calls.filter((call) => call.includes("desktop:build")).length,
    1,
  );
  assert.equal(
    (await runMode("publish", ["--requested-at-ms", String(effects.now())]))
      .met,
    true,
  );
});

test("only exact-commit green analysis coverage qualifies; additional failures still block", () => {
  const runs = ["actions", "c-cpp", "javascript-typescript", "python"].map(
    (lang) => ({
      name: "Analyze (" + lang + ")",
      check_suite: { id: 42 },
      head_sha: commit,
      app: { slug: "github-actions" },
      status: "completed",
      conclusion: "success",
    }),
  );

  verifyCheckRuns(runs, commit, 42);
  assert.throws(() => verifyCheckRuns(runs, commit, 43), /check/u);

  for (const actual of [
    runs.slice(1),
    runs.map((run) => ({ ...run, head_sha: "e".repeat(40) })),
    [...runs, { ...runs[0], name: "CI", conclusion: "failure" }],
    [...runs, { ...runs[0], name: "test", status: "queued", conclusion: null }],
  ])
    assert.throws(() => verifyCheckRuns(actual, commit, 42), /check/u);
});

test("require-exact-codeql is forwarded at ready and publish and rejected during prepare", async () => {
  assert.throws(
    () =>
      parsePipeline([
        "prepare",
        "--commit",
        commit,
        "--version",
        version,
        "--output-dir",
        "/out",
        "--require-exact-codeql",
      ]),
    /ready or publish/u,
  );
  const { effects, runMode } = pipelineFixture();
  const seen = [];
  const logs = [];
  effects.log = (message) => logs.push(message);
  effects.checkGithub = async (sha, options) => {
    seen.push({ sha, options });

    return options?.requireExact
      ? { mode: "exact", commit: sha }
      : {
          mode: "daily-baseline",
          commit: sha,
          baselineCommit: "f".repeat(40),
          baselineCompletedAt: "2026-12-18T21:00:00Z",
          pendingExactRunUrl: "https://example.org/pending",
        };
  };

  await runMode("prepare");
  await runMode("ready");
  await runMode("ready", ["--require-exact-codeql"]);
  assert.deepEqual(seen, [
    { sha: commit, options: { requireExact: false } },
    { sha: commit, options: { requireExact: true } },
  ]);
  assert.ok(
    logs.some((line) => line.includes("fresh main baseline ffffffffff")),
  );
});

test("after-merge preparation follows one reviewed tree only in a clean linked checkout", async () => {
  const merged = "e".repeat(40);
  const effects = createEffects({ remoteCommit: merged });
  const git = effects.git;
  let changed = false;
  effects.git = async (args) => {
    if (args[1] === "--absolute-git-dir") return "/repo/.git/worktrees/release";

    if (args[1] === "--path-format=absolute") return "/repo/.git";

    if (changed && args[1] === merged + "^{tree}") return "other tree";

    return git(args);
  };

  const info = {
    state: "OPEN",
    headRefOid: commit,
    baseRefName: "main",
    mergeCommit: { oid: merged },
    isCrossRepository: false,
  };

  effects.pr = async () => info;
  effects.sleep = async () => {
    info.state = "MERGED";
  };

  assert.equal(await afterMerge(effects, 42, commit), merged);
  assert.ok(
    effects.calls.some(
      ([kind, cmd, flag, sha]) =>
        kind === "git" &&
        cmd === "switch" &&
        flag === "--detach" &&
        sha === merged,
    ),
  );
  effects.calls.length = 0;
  changed = true;
  await assert.rejects(
    afterMerge(effects, 42, commit),
    /differs from the reviewed tree/u,
  );
  info.headRefOid = merged;
  await assert.rejects(afterMerge(effects, 42, commit), /closed or changed/u);
  assert.ok(!effects.calls.some((call) => call.includes("switch")));
});

test("a prepared candidate cannot bypass the pipeline by dropping its checks file", async () => {
  const { effects, runMode } = pipelineFixture();
  await runMode("prepare");
  effects.files.delete("/out/checks.json");
  await assert.rejects(
    runRelease({
      root,
      argv: ["--promote", "--output-dir", "/out"],
      effects,
      env: testEnv,
    }),
    /release:publish/u,
  );
  await assert.rejects(runMode("publish"));
  assert.ok(!effects.calls.some((call) => call.includes("upload")));
});

test("rechecks pinned assets at readiness and before the relay write", async () => {
  const { effects, runMode } = pipelineFixture();
  const relay = ["--relay-assets"];
  let checked = 0;
  effects.verifyRelaySnapshot = async ({ manifestSha256 }) => {
    assert.equal(manifestSha256, digest("{}"));

    if (++checked === 3) throw new Error("relay changed");
  };

  await runMode("prepare", relay);
  await runMode("ready", relay);
  assert.equal(checked, 1);
  await assert.rejects(
    runMode("publish", relay, {
      ...testEnv,
      PUBLIC_ASSET_UPLOAD_TOKEN: "fixture",
    }),
    /relay changed/u,
  );
  assert.equal(checked, 3);
  assert.ok(
    !effects.calls.some(
      (call) => call.includes("upload") && call.includes("/out/" + FEED_NAME),
    ),
  );
});

test("publish requires exact source and version, and cannot arm a merge or sign", () => {
  const args = [
    "--commit",
    commit,
    "--version",
    version,
    "--output-dir",
    "/out",
  ];

  for (const flags of [
    args.slice(2),
    [...args.slice(0, 2), ...args.slice(4)],
    [...args, "--after-pr", "42"],
    [...args, "--credential-overlay", "/external"],
    [...args, "--skip-checks"],
  ])
    assert.throws(() => parsePipeline(["publish", ...flags]));
});

test("readiness refuses an immutable asset collision without mutation", async () => {
  const { effects, runMode } = pipelineFixture();
  await runMode("prepare");
  effects.calls.length = 0;
  effects.releaseAssets = async () => [
    { name: zip, state: "uploaded", digest: "sha256:" + digest("other bytes") },
  ];
  await assert.rejects(runMode("ready"), /differs from the local file/u);
  assert.ok(!effects.calls.some(([kind]) => kind === "exec"));
});
