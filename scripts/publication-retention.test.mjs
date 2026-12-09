import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  acquirePublicationReader,
  planDesktopPublicationRetention,
} from "../packages/process-utils/src/publication-retention.mjs";

test("a recovery-only generation reports its receipt hold alongside live publication roles", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "publication-holds-")),
  );

  t.after(() => rm(root, { recursive: true, force: true }));
  const sources = ["a", "b", "c", "d", "e"].map((letter) => letter.repeat(40));
  const bytes = Buffer.from("installer");

  const payload = {
    platform: "windows",
    name: "installer.exe",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };

  for (const [index, sourceCommit] of sources.entries()) {
    const directory = join(root, sourceCommit);
    await mkdir(join(directory, "windows"), { recursive: true });
    await writeFile(join(directory, "windows", payload.name), bytes);

    const manifest = {
      schema: 1,
      approved: true,
      channel: "latest",
      sourceCommit,
      files: [payload],
    };

    const marker = {
      schema: 1,
      owner: "omnyo-desktop-publication",
      jobId: sourceCommit,
      phase: "verified",
      sourceCommit,
      manifest,
      receiptPath: join(root, sourceCommit + ".receipt"),
      retainedSources: index === 2 ? [sources[4]] : [],
    };

    await writeFile(
      join(directory, ".publication.json"),
      JSON.stringify(marker),
    );

    if (index !== 2)
      await writeFile(
        marker.receiptPath,
        JSON.stringify({ id: sourceCommit, status: "complete", sourceCommit }),
      );

    if (index < 2)
      await writeFile(
        join(root, index === 0 ? "approved.json" : "previous-approved.json"),
        JSON.stringify(manifest),
      );
  }

  const releaseReader = await acquirePublicationReader(root, sources[3]);

  try {
    const plan = await planDesktopPublicationRetention(root);
    assert.deepEqual(plan.remove, []);
    assert.deepEqual(
      plan.held.map((entry) => entry.reason),
      [
        "approved publication",
        "rollback publication",
        "publisher completion receipt is missing",
        "open publication reader",
        "retained input of an unresolved publisher job",
      ],
    );
  } finally {
    await releaseReader();
  }
});
