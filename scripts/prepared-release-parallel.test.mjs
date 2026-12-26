import assert from "node:assert/strict";
import test from "node:test";
import {
  runChecksInParallel,
  shouldSkipNativeOverlaySmoke,
} from "./prepared-release.mjs";

test("runs independent release checks concurrently within bounded concurrency", async () => {
  let active = 0;
  let maxActive = 0;
  const checkList = [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]];

  const result = await runChecksInParallel({
    checkList,
    concurrency: 3,
    runCheck: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 60));
      active -= 1;
    },
  });

  assert.equal(maxActive, 3);
  assert.equal(result.timings.length, 6);

  assert.ok(
    result.totalMs < 260,
    `expected parallel checks <260ms, got ${result.totalMs}ms`,
  );
});

test("shouldSkipNativeOverlaySmoke avoids git show on missing added/deleted revisions", async () => {
  const base = "1".repeat(40);
  const head = "2".repeat(40);
  const calls = [];

  const effects = {
    async git(args) {
      calls.push(args.join(" "));

      if (args[0] === "log") return base + "\n";

      if (args[0] === "diff") {
        return "A\0apps/server/src/new-file.mjs\0D\0apps/server/src/old-file.mjs\0M\0apps/server/src/mod.mjs\0";
      }

      if (args[0] === "show") {
        const ref = args[1];

        if (ref === `${base}:apps/server/src/new-file.mjs`) {
          throw new Error("should not show added file at base");
        }

        if (ref === `${head}:apps/server/src/old-file.mjs`) {
          throw new Error("should not show deleted file at head");
        }

        return "export const ok = true;\n";
      }

      throw new Error("unexpected git call: " + args.join(" "));
    },
  };

  assert.equal(
    await shouldSkipNativeOverlaySmoke("/repo", effects, head),
    true,
  );
  assert.equal(
    calls.includes(`show ${base}:apps/server/src/new-file.mjs`),
    false,
  );
  assert.equal(
    calls.includes(`show ${head}:apps/server/src/old-file.mjs`),
    false,
  );
  assert.equal(
    calls.includes(`show ${head}:apps/server/src/new-file.mjs`),
    true,
  );
  assert.equal(
    calls.includes(`show ${base}:apps/server/src/old-file.mjs`),
    true,
  );

  const desktopCalls = [];

  const desktopEffects = {
    async git(args) {
      desktopCalls.push(args.join(" "));

      if (args[0] === "log") return base + "\n";

      if (args[0] === "diff") return "A\0apps/desktop/src/new.ts\0";

      if (args[0] === "show") {
        if (args[1] === `${base}:apps/desktop/src/new.ts`) {
          throw new Error("should not show added desktop file at base");
        }

        return "export const desktop = true;\n";
      }

      throw new Error("unexpected git call: " + args.join(" "));
    },
  };

  assert.equal(
    await shouldSkipNativeOverlaySmoke("/repo", desktopEffects, head),
    false,
  );
  assert.equal(
    desktopCalls.some((call) => call.startsWith("show ")),
    false,
  );
});

test("an incomplete diff or unreadable tracked source keeps native smoke enabled", async () => {
  for (const raw of [
    "M\0",
    "M\0README.md",
    "M\0apps/server/src/change.mjs\0",
  ]) {
    const effects = {
      async git([action]) {
        if (action === "log") return "1".repeat(40);

        if (action === "diff") return raw;
        throw new Error("Missing tracked content");
      },
    };

    assert.equal(
      await shouldSkipNativeOverlaySmoke("/repo", effects, "2".repeat(40)),
      false,
    );
  }
});
