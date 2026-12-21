import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomicWriteJson,
  COW_INSTANCE_METADATA_FILE,
  COW_SCHEMA_VERSION,
} from "omnyo-environment-provider-host/cow-workspace";
import {
  invalidateWorktreeStorage,
  measureWorktreeStorage,
} from "./storage.js";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    invalidateWorktreeStorage(dir);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("measureWorktreeStorage for CoW disk image worktrees", () => {
  it("reports backing image private bytes without walking node_modules", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-sr-cow-"));
    dirs.push(parent);
    const wt = path.join(parent, "repo");
    const imagePath = path.join(parent, "ws-test.asif");
    await fs.mkdir(wt, { recursive: true });
    await fs.writeFile(imagePath, Buffer.alloc(64 * 1024, 1));

    await atomicWriteJson(path.join(parent, COW_INSTANCE_METADATA_FILE), {
      schemaVersion: COW_SCHEMA_VERSION,
      instanceId: "ws-test",
      baseId: "base-test",
      cowRoot: parent,
      imagePath,
      backendKind: "macos-asif",
      worktreePath: wt,
      createdAt: new Date().toISOString(),
    });

    const storage = await measureWorktreeStorage(wt, []);
    expect(storage.status).toBe("measured");
    expect(storage.allocatedBytes).toBeGreaterThan(0);
    expect(storage.reclaimableBytes).toBe(storage.allocatedBytes);
    expect(storage.error).toBeNull();
  });
});
