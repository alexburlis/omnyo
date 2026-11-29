#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const PLUGIN_SCAN_ROOTS = [
  "plugins",
  "examples/plugins",
  "standalone-plugins",
  "tests",
];

const BEGIN_MARKER = "    // ---- BEGIN GENERATED PLUGIN TASKS ----";

const END_MARKER = "    // ---- END GENERATED PLUGIN TASKS ----";

export function discoverWorkspacePlugins(root = repoRoot) {
  const discovered = [];

  for (const base of PLUGIN_SCAN_ROOTS) {
    const baseDir = join(root, base);

    if (!existsSync(baseDir)) continue;

    for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(baseDir, entry.name, "package.json");

      if (!existsSync(pkgPath)) continue;
      const manifest = JSON.parse(readFileSync(pkgPath, "utf8"));

      if (base !== "plugins" && !manifest.name?.startsWith("omnyo-plugin-")) {
        continue;
      }

      const tsconfigPath = join(baseDir, entry.name, "tsconfig.json");

      const tsconfig = existsSync(tsconfigPath)
        ? readFileSync(tsconfigPath, "utf8")
        : "";

      discovered.push({
        dir: `${base}/${entry.name}`,
        name: manifest.name,
        hasTypecheck: Boolean(manifest.scripts?.typecheck),
        hasTest: Boolean(manifest.scripts?.test),
        usesFlavors: tsconfig.includes("plugin-registry/flavors"),
      });
    }
  }

  return discovered.sort((a, b) => a.name.localeCompare(b.name));
}

export function expectedPluginTurboTasks(root = repoRoot) {
  const tasks = {};

  for (const plugin of discoverWorkspacePlugins(root)) {
    const flavorInputs = plugin.usesFlavors
      ? ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/plugin-registry/flavors/**"]
      : null;

    if (plugin.hasTypecheck) {
      tasks[`${plugin.name}#typecheck`] = {
        dependsOn: ["@omnyo/plugin-sdk#build:types", "topo"],
        ...(flavorInputs ? { inputs: flavorInputs } : {}),
      };
    }

    if (plugin.hasTest) {
      tasks[`${plugin.name}#test`] = {
        dependsOn: [
          "//#ensure-native-modules",
          "@omnyo/plugin-sdk#build",
          "topo",
        ],
        ...(flavorInputs ? { inputs: flavorInputs } : {}),
        outputs: [".vitest-report/**"],
      };
    }
  }

  return tasks;
}

export function isManagedPluginTaskKey(taskKey) {
  return /^omnyo-plugin-[^#]+#(?:typecheck|test)$/u.test(taskKey);
}

export function parseTurboJson(root = repoRoot) {
  const source = readFileSync(join(root, "turbo.json"), "utf8");

  return JSON.parse(source.replace(/^\s*\/\/.*$/gm, ""));
}

function formatGeneratedBlock(tasks) {
  const entries = Object.entries(tasks).map(([key, value]) => {
    const body = JSON.stringify(value, null, 2)
      .split("\n")
      .map((line, index) => (index === 0 ? line : `    ${line}`))
      .join("\n");

    return `    ${JSON.stringify(key)}: ${body},`;
  });

  return [BEGIN_MARKER, ...entries, END_MARKER].join("\n");
}

function syncTurboJson(root = repoRoot, { write = false } = {}) {
  const turboPath = join(root, "turbo.json");
  const source = readFileSync(turboPath, "utf8");
  const current = parseTurboJson(root);
  const expected = expectedPluginTurboTasks(root);

  const currentPluginEntries = Object.fromEntries(
    Object.entries(current.tasks)
      .filter(([key]) => isManagedPluginTaskKey(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );

  const expectedPluginEntries = Object.fromEntries(
    Object.entries(expected).sort(([a], [b]) => a.localeCompare(b)),
  );

  const inSync =
    JSON.stringify(currentPluginEntries) ===
    JSON.stringify(expectedPluginEntries);

  if (write) {
    const start = source.indexOf(BEGIN_MARKER);
    const end = source.indexOf(END_MARKER);

    if (start === -1 || end === -1 || end < start) {
      throw new Error(
        "Missing BEGIN/END GENERATED PLUGIN TASKS markers in turbo.json",
      );
    }

    const updated =
      source.slice(0, start) +
      formatGeneratedBlock(expected) +
      source.slice(end + END_MARKER.length);

    if (updated !== source) {
      writeFileSync(turboPath, updated, "utf8");
    }
  }

  return { inSync, currentPluginEntries, expectedPluginEntries };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes("--write");
  const { inSync } = syncTurboJson(repoRoot, { write });

  if (!inSync && !write) {
    process.stderr.write(
      "turbo.json plugin tasks are out of sync. Run: node scripts/sync-turbo-plugin-tasks.mjs --write\n",
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      write
        ? "Synchronized turbo.json plugin tasks.\n"
        : "turbo.json plugin tasks are in sync.\n",
    );
  }
}
