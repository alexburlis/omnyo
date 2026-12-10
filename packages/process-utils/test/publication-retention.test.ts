import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { assertPublicationStorageBudget } from "../src/publication-retention.mjs";

async function withFixture(run: (root: string) => Promise<void>) {
  const parent = path.join(os.homedir(), "scratch", "omnyo");
  await fs.mkdir(parent, { recursive: true });

  const root = await fs.realpath(
    await fs.mkdtemp(path.join(parent, "pub-budget-test-")),
  );

  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

it("accepts a payload within the publication storage budget", async () => {
  await withFixture(async (root) => {
    await fs.writeFile(path.join(root, "payload.bin"), Buffer.alloc(16));

    const result = await assertPublicationStorageBudget(root, 32, 64);

    expect(result).toEqual({
      retainedBytes: 16,
      expectedBytes: 32,
      limitBytes: 64,
    });
  });
});

it("rejects non-positive budgets and exceeded limits", async () => {
  await withFixture(async (root) => {
    await fs.writeFile(path.join(root, "payload.bin"), Buffer.alloc(40));

    for (const [expected, limit] of [
      [0, 100],
      [-1, 100],
      [10, 0],
      [10, -5],
    ]) {
      await expect(
        assertPublicationStorageBudget(root, expected, limit),
      ).rejects.toThrow("finite positive budgets");
    }

    await expect(assertPublicationStorageBudget(root, 25, 64)).rejects.toThrow(
      "Publication retention budget is full",
    );
  });
});
