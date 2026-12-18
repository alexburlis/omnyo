import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "../../..");

const SCANNED_DIRS = ["apps/host-daemon/src", "packages/process-utils/src"];

const WINDOWS_ONLY_PROCESS_FILES = new Set([
  "packages/process-utils/src/windows-host-job.ts",
  "packages/process-utils/src/windows-process-tree.ts",
  "apps/host-daemon/src/git-bash-process-group.ts",
]);

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
      continue;
    }

    if (
      /\.(?:ts|mts|js|mjs)$/u.test(entry.name) &&
      !/\.test\./u.test(entry.name)
    ) {
      results.push(full);
    }
  }

  return results;
}

describe("workload QoS spawn coverage guard", () => {
  it("wraps or routes every child_process / node-pty / execa launch in daemon, host-workspace, and process-utils", () => {
    const violations: string[] = [];

    for (const relDir of SCANNED_DIRS) {
      for (const file of walkSourceFiles(join(repoRoot, relDir))) {
        const relPath = relative(repoRoot, file).replace(/\\/gu, "/");

        if (
          relPath === "packages/process-utils/src/workload-qos.ts" ||
          relPath === "packages/process-utils/src/process-group.ts" ||
          WINDOWS_ONLY_PROCESS_FILES.has(relPath)
        ) {
          continue;
        }

        const content = readFileSync(file, "utf8");

        const importsSpawnApi =
          /from\s+["'](?:node:)?child_process["']/u.test(content) ||
          /from\s+["']node-pty["']/u.test(content) ||
          /from\s+["']execa["']/u.test(content);

        if (!importsSpawnApi) continue;

        const onlyTypeImport =
          /import\s+type\s+\{[^}]*\}\s+from\s+["'](?:node:)?child_process["']/u.test(
            content,
          ) &&
          !/import\s+(?!type\b)/u.test(
            content
              .split("\n")
              .filter((line) => /child_process|node-pty|execa/u.test(line))
              .join("\n"),
          );

        if (onlyTypeImport) continue;

        const usesQosWrapper =
          content.includes("resolveWorkloadQosLaunch") ||
          content.includes("resolveWorkloadQosForkOptions") ||
          content.includes("execAbsoluteFileWithQos(");

        if (!usesQosWrapper) {
          violations.push(relPath);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
