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

const NATIVE_MODULE_TEST_PATTERN =
  /better-sqlite3|@omnyo\/db|@omnyo\/plugin-sdk\/testing["'`]/u;

const SDK_DIST_TEST_PATTERN =
  /plugin-sdk\/dist|buildPluginHost|resolvePluginBuildToolchain|build-plugin-host|provider-bridge/u;

const SOURCE_FILE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/u;

function walkPluginSourceFiles(dir) {
  const files = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".bundled-runtime" ||
      entry.name === ".turbo"
    ) {
      continue;
    }

    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...walkPluginSourceFiles(fullPath));
    } else if (SOURCE_FILE_EXTENSIONS.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

function inspectPluginTestDeps(pluginDir, manifest) {
  let usesNativeModules = Boolean(
    manifest.dependencies?.["better-sqlite3"] ||
    manifest.devDependencies?.["better-sqlite3"],
  );

  let usesSdkDist = !(
    manifest.scripts?.test?.includes("vitest") &&
    existsSync(join(pluginDir, "vitest.config.ts")) &&
    readFileSync(join(pluginDir, "vitest.config.ts"), "utf8").includes(
      "defineWorkspaceTestConfig",
    )
  );

  for (const filePath of walkPluginSourceFiles(pluginDir)) {
    if (usesNativeModules && usesSdkDist) break;
    const content = readFileSync(filePath, "utf8");

    if (!usesNativeModules && NATIVE_MODULE_TEST_PATTERN.test(content)) {
      usesNativeModules = true;
    }

    if (!usesSdkDist && SDK_DIST_TEST_PATTERN.test(content)) {
      usesSdkDist = true;
    }
  }

  return { usesNativeModules, usesSdkDist };
}

export function discoverWorkspacePlugins(root = repoRoot) {
  const discovered = [];

  for (const base of PLUGIN_SCAN_ROOTS) {
    const baseDir = join(root, base);

    if (!existsSync(baseDir)) continue;

    for (const entry of readdirSync(baseDir, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (!entry.isDirectory()) continue;
      const pluginDir = join(baseDir, entry.name);
      const pkgPath = join(pluginDir, "package.json");

      if (!existsSync(pkgPath)) continue;
      const manifest = JSON.parse(readFileSync(pkgPath, "utf8"));

      if (base !== "plugins" && !manifest.name?.startsWith("omnyo-plugin-")) {
        continue;
      }

      const tsconfigPath = join(pluginDir, "tsconfig.json");

      const tsconfig = existsSync(tsconfigPath)
        ? readFileSync(tsconfigPath, "utf8")
        : "";

      const hasTest = Boolean(manifest.scripts?.test);

      const testDeps = hasTest
        ? inspectPluginTestDeps(pluginDir, manifest)
        : { usesNativeModules: false, usesSdkDist: false };

      discovered.push({
        dir: `${base}/${entry.name}`,
        name: manifest.name,
        hasTypecheck: Boolean(manifest.scripts?.typecheck),
        hasTest,
        prepareTest: Boolean(manifest.scripts?.["test:prepare"]),
        usesFlavors: tsconfig.includes("plugin-registry/flavors"),
        ...testDeps,
      });
    }
  }

  return discovered.sort((a, b) => a.name.localeCompare(b.name));
}

// INVARIANT: Root globs declare Turbo inputs. The generator does not read them.
function rootInput(pattern) {
  return "$TURBO_ROOT$/" + pattern;
}

export function expectedPluginTurboTasks(root = repoRoot) {
  const tasks = {};

  for (const plugin of discoverWorkspacePlugins(root)) {
    const flavorInputs = plugin.usesFlavors
      ? [
          "$TURBO_DEFAULT$",
          ...(plugin.name === "omnyo-plugin-team-chat"
            ? [
                rootInput(
                  "apps/server/src/services/threads/team-bot-access.ts",
                ),
                rootInput("plugins/automations/src/bot-team-grants.ts"),
              ]
            : []),
          rootInput("packages/plugin-registry/flavors/**"),
        ]
      : null;

    const stateMachines = plugin.name === "omnyo-plugin-state-machines";

    const eventInputs = stateMachines
      ? {
          inputs: [
            "$TURBO_DEFAULT$",
            rootInput("plugins/automations/src/bot-event-contract.ts"),
            rootInput("plugins/automations/src/bot-event-fixture.ts"),
            rootInput("plugins/automations/src/bot-events.ts"),
            rootInput("plugins/automations/src/data.ts"),
            rootInput("plugins/automations/src/ids.ts"),
            rootInput("plugins/automations/src/limits.ts"),
            rootInput("plugins/automations/src/rpc-types.ts"),
            rootInput("standalone-plugins/sentry/src/workflow-webhook.ts"),
            rootInput("standalone-plugins/sentry/src/state-machine.ts"),
          ],
        }
      : {};

    if (plugin.hasTypecheck) {
      tasks[`${plugin.name}#typecheck`] = {
        ...eventInputs,
        dependsOn: ["@omnyo/plugin-sdk#build:types", "topo"],
        ...(flavorInputs ? { inputs: flavorInputs } : {}),
      };
    }

    if (plugin.hasTest) {
      const dependsOn = stateMachines ? ["@omnyo/plugin-sdk#build"] : [];

      if (plugin.prepareTest) {
        tasks[`${plugin.name}#test:prepare`] = {
          cache: false,
          outputs: [],
        };
        dependsOn.push("test:prepare");
      }

      if (plugin.usesNativeModules) dependsOn.push("//#ensure-native-modules");

      if (plugin.usesSdkDist && !stateMachines)
        dependsOn.push("@omnyo/plugin-sdk#build");
      dependsOn.push("topo");

      const inputs =
        plugin.name === "omnyo-plugin-automations"
          ? [
              rootInput("standalone-plugins/state-machines/src/**"),
              rootInput(
                "standalone-plugins/state-machines/tests/bot-wait-fixture.ts",
              ),
              rootInput(
                "standalone-plugins/state-machines/tests/runtime-fixtures.ts",
              ),
              rootInput("standalone-plugins/state-machines/templates/**"),
              rootInput("plugins/wait-sources/**"),
              ...(flavorInputs ?? ["$TURBO_DEFAULT$"]),
            ]
          : flavorInputs;

      tasks[`${plugin.name}#test`] = {
        ...eventInputs,
        dependsOn,
        ...(inputs ? { inputs } : {}),
        outputs: [".vitest-report/**"],
      };
    }
  }

  return tasks;
}

export function isManagedPluginTaskKey(taskKey) {
  return /^omnyo-plugin-[^#]+#(?:typecheck|test|test:prepare)$/u.test(taskKey);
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
