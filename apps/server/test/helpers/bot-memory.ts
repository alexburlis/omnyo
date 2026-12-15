import { expect } from "vitest";
import { z } from "zod";
import type { TestAppHarness } from "./test-app.js";

export async function installProjectMemory({
  pluginService,
}: Pick<TestAppHarness, "pluginService">) {
  const installed = await pluginService.install("builtin:memory", {
    kind: "root",
  });

  expect(installed.status, installed.statusDetail ?? undefined).toBe("running");

  const result = await pluginService.runCliCommand(
    "memory",
    [
      "add",
      "--scope",
      "project",
      "--name",
      "review-checks",
      "--summary",
      "Review test results",
      "--details",
      "Keep the original test attempt.",
      "--reason",
      "Private project preference",
      "--kind",
      "fact",
      "--json",
    ],
    { projectId: "proj_personal", threadId: "private-fixture" },
  );

  expect(result.exitCode, result.stderr).toBe(0);

  return z
    .object({ memory: z.object({ id: z.string() }) })
    .parse(JSON.parse(result.stdout)).memory.id;
}
