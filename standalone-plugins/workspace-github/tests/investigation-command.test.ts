import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { launchInvestigationCommand } from "../investigation-command.js";

it.runIf(process.platform === "darwin").each(["read-only", "approved-edit"] as const)(
  "enforces %s at the host and leaves outside files unchanged",
  async (kind) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "investigation-")));

    try {
      vi.stubEnv("TEST_PUBLISH_AUTH", "synthetic");
      await writeFile(join(root, "private"), "unchanged\n");
      await writeFile(join(root, "input"), "selected\n");
      const entry = await stat(root, { bigint: true });

      const child = await launchInvestigationCommand(
        {
          operationId: "op",
          root,
          identity: [entry.dev, entry.ino, entry.birthtimeNs].join("-"),
          deadline: Date.now() + 15000,
          reads: ["input"],
          executionConfinement: kind === "read-only" ? { kind } : { kind, files: ["input"] },
          command: [
            "/bin/dash",
            "-c",
            `
          test -z "$TEST_PUBLISH_AUTH" || exit 2
          read -r line < input || exit 3
          test "$line" = selected || exit 4
          if read -r other < private; then exit 5; fi
          if echo publish > private; then exit 6; fi
          if echo edited > input; then exit 10; fi
          exit 0
        `,
          ],
        },
        async () => true,
        new AbortController().signal,
      );

      let error = "";
      child.stderr.on("data", (chunk) => {
        error += chunk;
      });
      const [code] = await once(child, "close");
      expect(code, error).toBe(kind === "read-only" ? 0 : 10);
      expect(await readFile(join(root, "input"), "utf8")).toBe(
        kind === "read-only" ? "selected\n" : "edited\n",
      );

      const descendant = await launchInvestigationCommand(
        {
          operationId: "descendant",
          root,
          identity: [entry.dev, entry.ino, entry.birthtimeNs].join("-"),
          deadline: Date.now() + 15000,
          reads: [],
          executionConfinement: kind === "read-only" ? { kind } : { kind, files: ["input"] },
          command: ["/bin/dash", "-c", "/bin/dash -c 'echo publish > private'; exit 0"],
        },
        async () => true,
        new AbortController().signal,
      );

      let denied = "";
      descendant.stderr.on("data", (chunk) => {
        denied += chunk;
      });
      const [exitCode] = await once(descendant, "close");

      expect(exitCode).not.toBe(0);
      expect(denied).toMatch(/cannot fork/i);
      expect(await readFile(join(root, "private"), "utf8")).toBe("unchanged\n");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);
