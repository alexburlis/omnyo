import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  checkPortAvailable,
  LOOPBACK_HOST,
  resolveExistingRepoRoot,
} from "../src/lib/script-helpers.js";

it.each([false, true])(
  "gates step cursor controls on stdout TTY (%s)",
  (tty) => {
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
        process.stdout.isTTY = ${tty};
        const { endStep } = await import(${JSON.stringify(new URL("../src/lib/script-helpers.ts", import.meta.url).href)});
        endStep("✓", "Finished");
      `,
      ],
      { encoding: "utf8" },
    );

    expect(output).toBe(`${tty ? "\x1b[2K" : ""}  ✓  Finished\n`);
  },
);

it("reports when a loopback port is occupied and accepts free ports", async () => {
  const server = createServer();

  await new Promise<void>((resolveListen) => {
    server.listen(0, LOOPBACK_HOST, () => resolveListen());
  });

  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }

  try {
    await expect(
      checkPortAvailable({ label: "server", port: address.port }, "[dev]"),
    ).rejects.toThrow(`[dev] server port ${address.port} is unavailable:`);
  } finally {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  }

  await expect(
    checkPortAvailable({ label: "server", port: 0 }, "[dev]"),
  ).resolves.toBeUndefined();
});

it("resolves existing roots and rejects missing ones", async () => {
  const current = resolve(import.meta.dirname);
  await expect(resolveExistingRepoRoot(current)).resolves.toBe(current);
  await expect(
    resolveExistingRepoRoot(resolve(current, "nonexistent-root-dir")),
  ).rejects.toThrow();
});
