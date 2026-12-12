import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);

const helper = fileURLToPath(
  new URL("./public-mac-notary.mjs", import.meta.url),
);

const submission = "d1f20ada-2cce-4a05-a79b-2e4a49455ca5";

const original = "signed archive";

const stapled = "signed archive with ticket";

const identity = {
  sourceCommit: "a".repeat(40),
  version: "0.46.100",
  protocolVersion: 254,
  teamId: "Z7T4C33A35",
};

const credentials = {
  ASC_KEY_ID: "TEST_KEY",
  ASC_ISSUER_ID: "TEST_ISSUER",
  ASC_PRIVATE_KEY_BASE64: "dGVzdA==",
};

const archiveIdentity = (contents) => ({
  sha256: createHash("sha256").update(contents).digest("hex"),
  bytes: Buffer.byteLength(contents),
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "omnyo-notary-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));

  const job = join(root, "job.json");
  const app = join(root, "Omnyo.app");
  const archive = join(root, "original.zip");
  const output = join(root, "stapled.zip");
  const result = join(root, "notary-result.json");
  const checkpoint = join(root, "notary-submission.json");
  const config = join(root, "config.json");
  const log = join(root, "calls.jsonl");

  const tools = Object.fromEntries(
    ["codesign", "xcrun", "ditto", "spctl"].map((name) => [
      name,
      join(root, name),
    ]),
  );

  const program = `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const [name, ...args] = process.argv.slice(1);
const tool = path.basename(name);
const config = JSON.parse(fs.readFileSync(${JSON.stringify(config)}, "utf8"));
const record = (call) =>
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(call) + "\\n");
const archive = ${JSON.stringify(original)};
const stapled = ${JSON.stringify(stapled)};
const submission = ${JSON.stringify(submission)};

switch (tool) {
  case "codesign":
    record([tool, args[0], args.at(-1)]);
    assert.ok(fs.statSync(args.at(-1)).isDirectory());
    if (args[0] === "-dv")
      process.stderr.write("TeamIdentifier=" + (config.teamId ?? "Z7T4C33A35") + "\\n");
    break;
  case "xcrun":
    if (args[0] === "notarytool") {
      const flags = args.slice(3).filter((entry) => ["--wait", "--no-wait", "--timeout", "30m"].includes(entry));
      record([tool, args[0], args[1], args[2], ...flags]);
      const keyPath = args[args.indexOf("--key") + 1];
      assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
      assert.equal(process.env.ASC_PRIVATE_KEY_BASE64, undefined);

      if (args[1] === "submit") {
        assert.equal(fs.readFileSync(args[2], "utf8"), archive);
        if (config.failSubmit) process.exit(1);
        process.stdout.write(JSON.stringify({
          id: submission,
          status: args.includes("--wait") ? "Accepted" : "In Progress",
        }));
      } else {
        assert.equal(args[1], "wait");
        assert.equal(args[2], submission);
        process.stdout.write(JSON.stringify({
          id: config.waitId ?? submission,
          status: config.waitStatus ?? "Accepted",
        }));
      }
    } else {
      record([tool, ...args]);
      assert.equal(args[0], "stapler");
      const ticket = path.join(args[2], "ticket");
      if (args[1] === "staple") fs.writeFileSync(ticket, "ticket");
      else assert.ok(fs.existsSync(ticket));
    }
    break;
  case "ditto":
    record([tool, ...args]);
    if (args[0] === "-x") {
      assert.equal(fs.readFileSync(args[2], "utf8"), archive);
      fs.mkdirSync(path.join(args[3], "Omnyo.app"), { recursive: true });
    } else {
      assert.ok(fs.existsSync(path.join(args.at(-2), "ticket")));
      fs.writeFileSync(args.at(-1), stapled);
    }
    break;
  case "spctl":
    record([tool, ...args]);
    assert.ok(fs.existsSync(path.join(args.at(-1), "ticket")));
    break;
  default:
    assert.fail(tool);
}
`;

  const setConfig = (value) => writeFile(config, JSON.stringify(value));
  const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

  await Promise.all([
    mkdir(app),
    writeFile(archive, original),
    writeFile(log, ""),
    writeFile(job, JSON.stringify({ ...identity, nativeRelease: { tools } })),
    setConfig({}),
    ...Object.values(tools).map((path) =>
      writeFile(path, program, { mode: 0o755 }),
    ),
  ]);

  function run(phase, auth = {}) {
    const mode = phase ? ["--phase", phase] : [];
    const outputArgs = phase === "finish" ? ["--output-zip", output] : [];

    return execute(
      process.execPath,
      [
        helper,
        "--job",
        job,
        "--app",
        app,
        "--zip",
        archive,
        "--result",
        result,
        ...mode,
        ...outputArgs,
      ],
      {
        env: {
          PATH: process.env.PATH,
          TMPDIR: root,
          ...auth,
        },
      },
    );
  }

  return {
    run,
    app,
    archive,
    output,
    result,
    checkpoint,
    job,
    setConfig,
    readJson,
    calls: async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test("submit, wait and finish resume using the signed archive and private checkpoint", async (t) => {
  const f = await fixture(t);

  await f.run("submit", credentials);
  assert.deepEqual(await f.readJson(f.checkpoint), {
    schema: 1,
    ...identity,
    archive: archiveIdentity(original),
    state: "submitted",
    id: submission,
  });
  assert.equal((await stat(f.checkpoint)).mode & 0o777, 0o600);

  await rm(f.app, { recursive: true });
  await f.run("submit");
  await f.run("wait", credentials);
  await f.run("wait");
  await f.run("finish");

  const { wait } = await f.readJson(f.checkpoint);
  assert.ok(wait.startedAtMs > 0 && wait.endedAtMs >= wait.startedAtMs);
  assert.ok(wait.endedAtMs <= Date.now());

  const expected = {
    schema: 1,
    status: "complete",
    ...identity,
    notarization: { id: submission, status: "Accepted", wait },
    stapled: true,
    archive: archiveIdentity(stapled),
  };

  assert.deepEqual(await f.readJson(f.result), expected);
  assert.equal((await stat(f.result)).mode & 0o777, 0o600);
  assert.equal((await f.readJson(f.checkpoint)).state, "accepted");
  assert.equal(await readFile(f.output, "utf8"), stapled);
  assert.equal(await readFile(f.archive, "utf8"), original);

  const calls = await f.calls();
  assert.ok(
    !calls.some(
      ([tool, command, action]) =>
        tool === "spctl" || (command === "stapler" && action === "validate"),
    ),
  );
  assert.deepEqual(
    calls.filter(([, command]) => command === "notarytool"),
    [
      ["xcrun", "notarytool", "submit", f.archive, "--no-wait"],
      ["xcrun", "notarytool", "wait", submission, "--timeout", "30m"],
    ],
  );

  const repack = calls.find(
    ([tool, mode]) => tool === "ditto" && mode === "-c",
  );

  assert.deepEqual(repack.slice(1, -2), [
    "-c",
    "-k",
    "--sequesterRsrc",
    "--keepParent",
    "--zlibCompressionLevel",
    "1",
  ]);

  const stagedApp = calls.find(
    ([, command, action]) => command === "stapler" && action === "staple",
  )?.[3];

  assert.ok(stagedApp?.endsWith("/extracted/Omnyo.app"));
  assert.notEqual(stagedApp, f.app);
  assert.ok(
    calls.some(
      ([tool, action, app]) =>
        tool === "codesign" && action === "--verify" && app === stagedApp,
    ),
  );

  await rm(f.result);
  await f.run("finish");
  await f.run("finish");
  assert.deepEqual(await f.readJson(f.result), expected);
  assert.deepEqual(await f.calls(), calls);

  await writeFile(f.output, "other stapled bytes");
  await assert.rejects(f.run("finish"), /validate-notarization-output/u);
});

test("an uncertain upload leaves intent and blocks every later phase", async (t) => {
  const f = await fixture(t);
  await f.setConfig({ failSubmit: true });

  await assert.rejects(
    f.run("submit", credentials),
    /notarization-submission-uncertain/u,
  );
  const checkpoint = await f.readJson(f.checkpoint);
  assert.equal(checkpoint.state, "submitting");
  assert.equal(checkpoint.id, undefined);

  for (const phase of ["submit", "wait", "finish"])
    await assert.rejects(
      f.run(phase, credentials),
      /notarization-submission-uncertain/u,
    );

  assert.equal(
    (await f.calls()).filter(([, command]) => command === "notarytool").length,
    1,
  );
});

test("simultaneous submit invocations send the archive once", async (t) => {
  const f = await fixture(t);

  const results = await Promise.allSettled([
    f.run("submit", credentials),
    f.run("submit", credentials),
  ]);

  assert.ok(results.some((result) => result.status === "fulfilled"));
  assert.equal((await f.readJson(f.checkpoint)).state, "submitted");
  assert.equal((await f.readJson(f.checkpoint)).wait, undefined);
  assert.equal(
    (await f.calls()).filter(([, command]) => command === "notarytool").length,
    1,
  );
});

test("wait and finish require the original archive, release identity and accepted submission", async (t) => {
  const f = await fixture(t);
  await f.run("submit", credentials);
  await assert.rejects(f.run("finish"), /validate-notarization-checkpoint/u);

  await writeFile(f.archive, "modified archive");
  await assert.rejects(
    f.run("wait", credentials),
    /validate-notarization-checkpoint/u,
  );
  await writeFile(f.archive, original);

  const job = await f.readJson(f.job);
  await writeFile(
    f.job,
    JSON.stringify({ ...job, sourceCommit: "b".repeat(40) }),
  );
  await assert.rejects(
    f.run("wait", credentials),
    /validate-notarization-checkpoint/u,
  );
  await writeFile(f.job, JSON.stringify(job));

  await f.setConfig({ waitId: "2fbb9411-e434-48ec-baae-192a77e1362b" });
  await assert.rejects(
    f.run("wait", credentials),
    /validate-notarization-result/u,
  );
  await f.setConfig({ waitStatus: "Invalid" });
  await assert.rejects(
    f.run("wait", credentials),
    /validate-notarization-result/u,
  );
  assert.equal((await f.readJson(f.checkpoint)).state, "submitted");
  assert.equal((await f.readJson(f.checkpoint)).wait, undefined);

  await f.setConfig({ teamId: "WRONGTEAM" });
  await f.run("wait", credentials);
  await assert.rejects(f.run("finish"), /verify-signature-and-team/u);
  assert.equal(
    (await f.calls()).some(([, command]) => command === "stapler"),
    false,
  );
  assert.equal(await readFile(f.archive, "utf8"), original);
});

test("legacy combined invocation keeps its receipt and replaces its input ZIP", async (t) => {
  const f = await fixture(t);
  await f.run(undefined, credentials);
  const calls = await f.calls();
  assert.ok(!calls.some((call) => call.includes("--zlibCompressionLevel")));
  assert.ok(calls.some(([tool]) => tool === "spctl"));
  assert.ok(
    calls.some(
      ([, command, action]) => command === "stapler" && action === "validate",
    ),
  );

  assert.equal(await readFile(f.archive, "utf8"), stapled);
  assert.deepEqual(await f.readJson(f.result), {
    schema: 1,
    status: "complete",
    ...identity,
    notarization: { id: submission, status: "Accepted" },
    stapled: true,
    archive: archiveIdentity(stapled),
  });
  assert.ok(
    (await f.calls()).some(
      ([, command, action, , mode]) =>
        command === "notarytool" && action === "submit" && mode === "--wait",
    ),
  );
});
