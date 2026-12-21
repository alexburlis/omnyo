import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildDaily,
  requireDailyClaim,
  requireDailyProof,
} from "./daily-native.mjs";

async function setup(t) {
  const ledger = await mkdtemp(join(await realpath(tmpdir()), "daily-"));
  t.after(() => rm(ledger, { recursive: true, force: true }));
  const launches = [];

  const io = {
    ledger,
    env: { OMNYO_BUILD_QUEUE_HELD: "test-ticket" },
    now: () => Date.parse("2026-03-29T21:59:59Z"),
    inspect: () => ({
      status: "required",
      version: "1.2.3",
      liveVersion: "1.2.1",
    }),
    build: (cmd) => launches.push(cmd),
    verifyCompanions: (input) => [
      {
        tag: Object.keys(input)
          .find((k) => k.endsWith("Receipt"))
          .replace("Receipt", ""),
        receiptSha256: createHash("sha256")
          .update(JSON.stringify(input))
          .digest("hex"),
      },
    ],
  };

  const input = (platform = "linux", sha = "a") => ({
    platform,
    commit: sha.repeat(40),
    command: ["build", platform],
    receipt: join(ledger, platform + sha + ".json"),
  });

  return { io, input, launches };
}

test("one atomic claim per Berlin day and platform across competing releases, including DST", async (t) => {
  const { io, input, launches } = await setup(t);

  for (const platform of ["windows", "linux", "android"]) {
    const results = await Promise.all(
      ["a", "b", "c"].map((sha) => buildDaily(input(platform, sha), io)),
    );

    assert.deepEqual(results.map((r) => r.status).sort(), [
      "deferred",
      "deferred",
      "verified",
    ]);
    const proof = results.find((r) => r.status === "verified");
    assert.equal(proof.day, "2026-03-29");
    const groups = [{ tag: platform, receiptSha256: proof.receiptSha256 }];
    await requireDailyProof(proof, groups, io.ledger);
    await assert.rejects(
      requireDailyProof({ ...proof, version: "2.0.0" }, groups, io.ledger),
      /identity/,
    );
    await assert.rejects(
      requireDailyProof(
        proof,
        [{ ...groups[0], receiptSha256: "f".repeat(64) }],
        io.ledger,
      ),
      /ENOENT/,
    );
  }

  assert.equal(launches.length, 3);
  io.now = () => Date.parse("2026-03-29T22:00:00Z");
  assert.equal((await buildDaily(input("windows", "d"), io)).day, "2026-03-30");
  assert.equal(launches.length, 4);
});

test("no slot used on skips, invalid versions or missing baselines, failed builds consume their slot", async (t) => {
  const { io, input, launches } = await setup(t);

  const run = (status) =>
    buildDaily(input(), {
      ...io,
      inspect: () => ({ status, version: "1.2.3", liveVersion: "1.2.3" }),
    });

  assert.equal((await run("skip")).status, "unchanged");

  for (const status of ["baseline-unknown", "required"])
    await assert.rejects(run(status), /verified baseline/);
  await assert.rejects(buildDaily(input("mac"), io), /platform/);
  await assert.rejects(
    buildDaily(input(), {
      ...io,
      build: () => {
        throw new Error("failed");
      },
    }),
    /failed/,
  );
  io.inspect = () => ({
    status: "required",
    version: "1.3.0",
    liveVersion: "1.2.3",
  });
  assert.equal((await buildDaily(input("linux", "b"), io)).status, "deferred");
  assert.deepEqual(launches, []);
});

test("only the queued builder matching the reserved platform and receipt can start", async (t) => {
  const { io, input } = await setup(t);
  const target = input("linux");
  await assert.rejects(buildDaily(target, { ...io, env: {} }), /build queue/);

  const expected = { ...target, version: "1.2.3" };
  await assert.rejects(
    requireDailyClaim(expected, io.ledger, io.env),
    /daily-native/,
  );

  io.build = async (command, slot) => {
    assert.deepEqual(command, target.command);
    const env = { ...io.env, OMNYO_DAILY_NATIVE_CLAIM: slot };
    await requireDailyClaim(expected, io.ledger, env);

    for (const change of [
      { platform: "windows" },
      { commit: "b".repeat(40) },
      { version: "1.2.4" },
      { receipt: join(io.ledger, "other.json") },
    ]) {
      await assert.rejects(
        requireDailyClaim({ ...expected, ...change }, io.ledger, env),
        /daily claim/,
      );
    }

    await assert.rejects(
      requireDailyClaim(expected, io.ledger, {
        ...env,
        OMNYO_BUILD_QUEUE_HELD: "other",
      }),
      /daily claim/,
    );
  };

  assert.equal((await buildDaily(target, io)).status, "verified");
});
