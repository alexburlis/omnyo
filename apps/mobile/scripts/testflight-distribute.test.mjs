import assert from "node:assert/strict";
import test from "node:test";
import { assertGroupAllowed, parseArgs } from "./testflight-distribute.mjs";

test("parseArgs requires an explicit --group without defaulting to external testers", () => {
  assert.throws(
    () => parseArgs(["--version", "1.0.344", "--build", "144"]),
    /--group is required \(internal TestFlight is the default/u,
  );
});

test("parseArgs accepts --allow-external at any position without consuming adjacent option values", () => {
  const before = parseArgs([
    "--allow-external",
    "--version",
    "1.0.344",
    "--build",
    "144",
    "--group",
    "External testers",
  ]);

  assert.deepEqual(before, {
    version: "1.0.344",
    build: "144",
    group: "External testers",
    allowExternal: true,
    keyPath: "./asc-api-key.p8",
    timeoutMinutes: 45,
  });

  const between = parseArgs([
    "--version",
    "1.0.344",
    "--allow-external",
    "--build",
    "144",
    "--group",
    "External testers",
  ]);

  assert.deepEqual(between, before);

  const after = parseArgs([
    "--version",
    "1.0.344",
    "--build",
    "144",
    "--group",
    "External testers",
    "--allow-external",
  ]);

  assert.deepEqual(after, before);
});

test("assertGroupAllowed permits internal groups by default and blocks external groups unless unlocked", () => {
  assert.doesNotThrow(() =>
    assertGroupAllowed(
      { id: "g-int", isInternal: true },
      { groupName: "Internal testers", allowExternal: false },
    ),
  );

  assert.throws(
    () =>
      assertGroupAllowed(
        { id: "g-ext", isInternal: false },
        { groupName: "External testers", allowExternal: false },
      ),
    /Refusing to distribute to external TestFlight group 'External testers' without --allow-external/u,
  );

  assert.doesNotThrow(() =>
    assertGroupAllowed(
      { id: "g-ext", isInternal: false },
      { groupName: "External testers", allowExternal: true },
    ),
  );
});
