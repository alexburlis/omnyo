import { execFile, fork } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { z } from "zod";

const run = promisify(execFile);

const workerMessage = z.object({
  type: z.string(),
  callId: z.string().optional(),
  output: z.unknown().optional(),
});

test("the Local Voice worker decodes AAC recordings", async () => {
  test.skip(process.platform !== "darwin", "AAC decoding requires macOS afconvert");
  const dir = await mkdtemp("/tmp/omnyo-local-voice-aac-");

  try {
    const recording = join(dir, "recording.m4a");
    await run(
      "/usr/bin/afconvert",
      ["-f", "m4af", "-d", "aac", "e2e/fixtures/english.wav", recording],
      {
        timeout: 15_000,
      },
    );
    const audio = (await readFile(recording)).toString("base64");

    const child = fork(
      "apps/host-daemon/src/plugin-host-worker.ts",
      [resolve("host.ts"), "local-voice", "aac-regression", dir, dir],
      { cwd: resolve("../.."), execArgv: ["--conditions=source", "--import", "tsx"] },
    );

    const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
    let output: unknown;

    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
        child.on("message", (value) => {
          const parsed = workerMessage.safeParse(value);

          if (!parsed.success) return;

          if (parsed.data.type === "ready") {
            child.send({
              type: "call",
              callId: "aac",
              method: "transcribe",
              input: { audio },
              envVars: {},
            });
          } else if (parsed.data.type === "result" && parsed.data.callId === "aac") {
            output = parsed.data.output;
            child.send({ type: "dispose" });
          }
        });
      });

      expect(code).toBe(0);
    } finally {
      clearTimeout(timeout);
    }

    expect(output).toMatchObject({
      ok: false,
      reason: "unready",
      audio: {
        decodedSampleRate: 16_000,
        decodedChannels: 1,
        nonFiniteSamples: 0,
        decodedSamples: expect.any(Number),
      },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
