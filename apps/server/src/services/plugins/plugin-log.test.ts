import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendPluginLogLine, readPluginLogTail } from "./plugin-log.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-log-"));
  dirs.push(dir);

  return dir;
}

describe("plugin-log", () => {
  it("flushes queued async writes deterministically before readPluginLogTail returns", async () => {
    const dataDir = await makeDir();

    for (let i = 0; i < 25; i += 1) {
      appendPluginLogLine(dataDir, "demo-plugin", "info", `msg-${i}`);
    }

    const lines = await readPluginLogTail(dataDir, "demo-plugin", 100);
    expect(lines).toHaveLength(25);
    expect(JSON.parse(lines[0]!).message).toBe("msg-0");
    expect(JSON.parse(lines[24]!).message).toBe("msg-24");
  });

  it("bounds queued lines under flood by dropping oldest entries", async () => {
    const dataDir = await makeDir();

    for (let i = 0; i < 2_500; i += 1) {
      appendPluginLogLine(dataDir, "flood-plugin", "warn", `flood-${i}`);
    }

    const lines = await readPluginLogTail(dataDir, "flood-plugin", 3_000);
    expect(lines.length).toBeLessThanOrEqual(2_000);
    expect(JSON.parse(lines.at(-1)!).message).toBe("flood-2499");
  });
});
