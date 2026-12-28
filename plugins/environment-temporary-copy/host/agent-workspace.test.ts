import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { expect, it, onTestFinished } from "vitest";
import host from "../host.js";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-agent-workspace-"));

  const harness = experimental_createHostEntryHarness(host, {
    experimental_paths: { dataDir, tempDir: join(dataDir, "tmp") },
  });

  onTestFinished(async () => {
    await harness.experimental_dispose();
    await rm(dataDir, { recursive: true, force: true });
  });

  return harness;
}

async function setupWorkspace() {
  const harness = await setup();
  const pathKey = "thr_1-1";

  const create = () =>
    harness.experimental_call("createAgentWorkspace", { pathKey });

  const workspace = { pathKey, ...(await create()) };

  const remove = (value = workspace) =>
    harness.experimental_call("removeAgentWorkspace", value);

  return { create, remove, workspace };
}

it("advertises agent workspaces only to coordinators that request the capability", async () => {
  const harness = await setup();
  const input = { simulator: false, xcode: false };

  expect(
    await harness.experimental_call("capabilities", input),
  ).not.toHaveProperty("agentWorkspace");
  expect(
    await harness.experimental_call("capabilities", {
      ...input,
      agentWorkspace: true,
    }),
  ).toMatchObject({ agentWorkspace: true });
});

it("creates a fresh empty directory per attempt and retires it idempotently", async () => {
  const { create, remove, workspace } = await setupWorkspace();

  expect(await readdir(workspace.path)).toEqual([]);

  if (process.getuid)
    expect((await stat(workspace.path)).mode & 0o777).toBe(0o700);
  await expect(create()).rejects.toThrow();
  await expect(remove({ ...workspace, pathKey: "thr_2-1" })).rejects.toThrow(
    /path changed/,
  );
  await expect(remove()).resolves.toEqual({ ok: true });
  await expect(stat(workspace.path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(remove()).resolves.toEqual({ ok: true });
});

it("preserves files and refuses a directory that replaced the original", async () => {
  const { workspace, remove } = await setupWorkspace();
  const file = join(workspace.path, "keep");

  await writeFile(file, "unsaved");
  await expect(remove()).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("unsaved");
  await rename(workspace.path, workspace.path + "-saved");
  await mkdir(workspace.path, { mode: 0o700 });
  await expect(remove()).rejects.toThrow(/identity changed/);
  expect(await readdir(workspace.path)).toEqual([]);
});

it("refuses a redirected workspace root even when the child still matches", async () => {
  const { workspace, remove } = await setupWorkspace();
  const root = dirname(workspace.path);
  const moved = root + "-moved";

  await rename(root, moved);
  await symlink(moved, root, process.platform === "win32" ? "junction" : "dir");
  await expect(remove()).rejects.toThrow(/ownership/);
  expect(await readdir(workspace.path)).toEqual([]);
});
