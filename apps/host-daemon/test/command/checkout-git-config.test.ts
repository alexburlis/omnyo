import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkoutRemoteIdentity } from "@omnyo/host-daemon-contract";
import * as processUtils from "@omnyo/process-utils";
import * as git from "../../src/workspace/git.js";
import {
  checkoutClaim,
  cloneProject,
  inspectCheckout,
} from "../../src/command-handlers/project.js";
import { cleanupTempDirs, makeTempDir } from "./dispatch-helpers.js";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  devNull: "\\\\.\\nul",
}));

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTempDirs();
});

it("uses Git's portable null path for managed clones and isolated reads", async () => {
  const root = await realpath(await makeTempDir("checkout-git-config-"));
  const remoteUrl = join(root, "origin.git");
  await git.runGit(["init", "-b", "main", remoteUrl], { cwd: root });
  await git.runGit(
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    ],
    { cwd: remoteUrl },
  );

  const scope = {
    projectId: "project",
    ownerUserId: "owner",
    generation: "initial",
    expectedRemote: checkoutRemoteIdentity(remoteUrl)!,
  };

  const path = join(root, "target");
  const request = { ...scope, path, type: "project.inspect_checkout" as const };
  const initial = await inspectCheckout(request, root);

  if (initial.state !== "missing") throw new Error("Expected missing target");
  const operationId = "clone-config";
  const checkout = { ...scope, fingerprint: initial.fingerprint };
  expect(
    await checkoutClaim(
      {
        ...checkout,
        path,
        type: "project.checkout_claim",
        action: "reserve",
        operationId,
      },
      root,
    ),
  ).toMatchObject({ ok: true });

  const clone = vi.spyOn(git, "runGit");
  const reads = vi.spyOn(processUtils, "execPortableFile");
  await cloneProject({
    operationId,
    checkout,
    targetPath: path,
    remoteUrl,
    dataDir: root,
    projectSlug: "portable",
  });
  await expect(inspectCheckout(request, root)).resolves.toMatchObject({
    state: "ready",
  });
  const invocation = clone.mock.calls.find(([args]) => args.includes("clone"));
  expect(invocation?.[1]?.env).toMatchObject({
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  });
  expect(invocation?.[0]).toContain("core.hooksPath=/dev/null");

  const config = reads.mock.calls.find(
    ([tool, args]) => tool === "git" && args.includes("--no-includes"),
  );

  expect(config?.[2]?.env).toMatchObject({
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  });
  expect(config?.[1]).toEqual(
    expect.arrayContaining([
      "core.hooksPath=/dev/null",
      "core.attributesFile=/dev/null",
      "core.excludesFile=/dev/null",
    ]),
  );
});
