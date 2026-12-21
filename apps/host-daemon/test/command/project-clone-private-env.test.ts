import {
  mkdir,
  realpath,
  symlink,
  writeFile,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SharedAgentExecution } from "../../src/shared-agent-execution.js";
import { drainIsolatedFilesystemReaders } from "../../src/workspace-read-client.js";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "../../src/command-dispatch.js";
import {
  cleanupTempDirs,
  createHarness,
  makeTempDir,
} from "./dispatch-helpers.js";

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupTempDirs();
});

it("strips daemon-private inherited variables and returns clone failures as-is", async () => {
  const dir = await makeTempDir("omnyo-clone-private-");
  const helper = join(dir, "helper.sh");
  const capture = join(dir, "environment");
  await writeFile(
    helper,
    `env > '${capture}'\nprintf '%s\\n' "$CONTRIBUTED_SECRET" 'private-daemon-token' >&2\nexit 77\n`,
  );
  vi.stubEnv(
    "OMNYO_SERVER_HEADERS",
    JSON.stringify({ "x-omnyo-connect-machine": "private-daemon-token" }),
  );
  vi.stubEnv("OMNYO_PRIVATE_TEST", "other-daemon-private");

  const contributedEnv = Object.entries({
    GIT_SSH_COMMAND: `/bin/sh '${helper}'`,
    CONTRIBUTED_SECRET: "contributed-private",
  }).map(([name, value]) => ({
    name,
    value,
    source: { core: "machine-environment" as const },
    reason: "test",
  }));

  let failure = "";

  try {
    await dispatchCommand(
      {
        type: "project.clone",
        operationId: "private-clone",
        projectSlug: "test",
        remoteUrl: "ssh://git@invalid.example/repo",
        targetPath: join(dir, "clone"),
        contributedEnv,
      },
      createHarness().dispatchOptions({ dataDir: dir }),
    );
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  const environment = await readFile(capture, "utf8");
  expect(environment).not.toContain("OMNYO_SERVER_HEADERS");
  expect(environment).not.toContain("OMNYO_PRIVATE_TEST");
  expect(environment).toContain("CONTRIBUTED_SECRET=contributed-private");
  expect(failure).toContain("private-daemon-token");
  expect(failure).toContain("contributed-private");
});

it("routes inspection to the isolated reader and applies protection to explicit and derived targets", async () => {
  const root = await realpath(await makeTempDir("omnyo-checkout-dispatch-"));
  const dataDir = join(root, "daemon");
  const shared = dataDir + "-shared-workspaces";
  await Promise.all([mkdir(dataDir), mkdir(shared)]);
  await symlink(
    shared,
    join(dataDir, "checkouts"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const options = createHarness().dispatchOptions({ dataDir });
  options.sharedExecution = new SharedAgentExecution({
    dataDir,
    serverUrl: "http://localhost",
    serverHeaders: {},
    runtimeManager: options.runtimeManager,
    getSessionId: () => null,
  });
  await options.sharedExecution.verify();

  const inspect = {
    type: "project.inspect_checkout" as const,
    path: join(root, "safe"),
    projectId: "project",
    ownerUserId: "owner",
    generation: "probe",
    expectedRemote: "github:org/repo",
  };

  try {
    await expect(
      dispatchOnlineRpcCommand(inspect, options),
    ).resolves.toMatchObject({ state: "missing", generation: "probe" });
    await expect(
      dispatchOnlineRpcCommand(
        { ...inspect, path: join(shared, "project") },
        options,
      ),
    ).rejects.toMatchObject({ code: "shared_execution_unavailable" });
    await expect(
      dispatchOnlineRpcCommand(
        { type: "project.clone_default_path", projectSlug: "fixture" },
        options,
      ),
    ).rejects.toMatchObject({ code: "shared_execution_unavailable" });
    await expect(
      dispatchCommand(
        {
          type: "project.clone",
          operationId: "clone",
          projectSlug: "fixture",
          remoteUrl: join(root, "absent.git"),
          contributedEnv: [],
        },
        options,
      ),
    ).rejects.toMatchObject({ code: "shared_execution_unavailable" });
  } finally {
    await drainIsolatedFilesystemReaders();
  }
}, 30_000);
