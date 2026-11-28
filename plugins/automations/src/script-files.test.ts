import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { ingestLegacyImport } from "./legacy-import.js";
import {
  automationScriptDir,
  ensureContained,
  resolveAutomationScriptPath,
} from "./script-files.js";

describe("script path containment", () => {
  it("allows double-dot-prefixed filenames inside root and rejects traversal", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "automations-script-files-"));

    try {
      const dir = automationScriptDir(dataDir, "auto-1");
      await mkdir(dir, { recursive: true });
      const dotted = join(dir, "..script.sh");
      await writeFile(dotted, "#!/bin/sh\necho ok\n");

      expect(ensureContained(dir, dotted)).toBe(dotted);
      expect(ensureContained(dir, join(dir, ".."))).toBeNull();
      expect(ensureContained(dir, join(dir, "../escape.sh"))).toBeNull();

      const resolved = await resolveAutomationScriptPath({
        dataDir,
        automationId: "auto-1",
        scriptFile: "..script.sh",
      });

      expect(resolved.endsWith("..script.sh")).toBe(true);
      await expect(
        resolveAutomationScriptPath({
          dataDir,
          automationId: "auto-1",
          scriptFile: "../escape.sh",
        }),
      ).rejects.toThrow(/escapes/i);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects legacy import scripts that escape via automationId or fileName", async () => {
    for (const scripts of [
      { "../escape": { fileName: "run.sh", content: "echo bad" } },
      { "auto-1": { fileName: "../../escape.sh", content: "echo bad" } },
      { "auto-1": { fileName: "sub/run.sh", content: "echo bad" } },
    ]) {
      const dataDir = await mkdtemp(join(tmpdir(), "automations-legacy-"));

      try {
        await mkdir(join(dataDir, "import"), { recursive: true });
        await writeFile(
          join(dataDir, "import", "legacy-automations.json"),
          JSON.stringify({ automations: [], runs: [], scripts }),
        );
        const fake = createFakePluginHost();
        const db = fake.api.storage.database();

        await expect(
          ingestLegacyImport({ api: fake.api, db, pluginDataDir: dataDir }),
        ).rejects.toThrow(/escapes/i);
        await expect(
          readFile(join(dataDir, "escape.sh"), "utf8"),
        ).rejects.toThrow();
      } finally {
        await rm(dataDir, { recursive: true, force: true });
      }
    }
  });
});
