import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preprepareRelease } from "./preprepare-release.mjs";

test("Mac pre-preparation runs one prepare command and hands off only Mac output", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "preprepare-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const commit = "a".repeat(40);
  const version = "1.2.3";
  const laneDir = join(outDir, "lane");
  const calls = [];

  const result = await preprepareRelease(
    {
      version,
      outDir,
      credentialOverlay: "/notary",
      hostSigningOverlay: "/host",
    },
    {
      prepareReleaseLane: async () => ({ commit, laneDir }),
      execFileAsync: async (cmd, args, { cwd }) => calls.push([cmd, args, cwd]),
    },
  );

  const folder = version + "-" + commit.slice(0, 10) + "-public";
  const publicDir = join(outDir, folder);
  assert.deepEqual(calls, [
    [
      "pnpm",
      [
        "release:prepare",
        "--commit",
        commit,
        "--version",
        version,
        "--output-dir",
        publicDir,
        "--credential-overlay",
        "/notary",
        "--host-signing-overlay",
        "/host",
      ],
      laneDir,
    ],
  ]);
  assert.deepEqual(await readdir(outDir), [folder]);

  const handoff = JSON.parse(
    await readFile(join(publicDir, "preprepare-handoff.json"), "utf8"),
  );

  assert.deepEqual(handoff, result);
  assert.equal(result.published, false);
  assert.equal(result.sourceCommit, commit);
  assert.equal(result.publicDir, publicDir);

  for (const key of ["companionsDir", "windowsReceipt", "linuxReceipt"])
    assert.ok(!Object.hasOwn(result, key));
});
