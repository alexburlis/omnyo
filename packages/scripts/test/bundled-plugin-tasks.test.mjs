import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_PLUGINS } from "../../../apps/server/src/services/plugins/builtin-registry.ts";
import {
  expectedPluginTurboTasks,
  isManagedPluginTaskKey,
  parseTurboJson,
} from "../../../scripts/sync-turbo-plugin-tasks.mjs";

const root = resolve(import.meta.dirname, "../../..");

const turbo = parseTurboJson(root);

describe("bundled plugin task graph", () => {
  it("prepares every registered plugin before assembly with separate output ownership", () => {
    const expected = BUNDLED_PLUGINS.map(({ name, repoDir }) => {
      const manifest = JSON.parse(
        readFileSync(
          resolve(root, repoDir ?? "plugins", name, "package.json"),
          "utf8",
        ),
      );

      expect(manifest.scripts["prepare:bundled"]).toBe(
        "omnyo-plugin-build prepare-bundled",
      );
      expect(manifest.devDependencies["@omnyo/plugin-build"]).toBe(
        "workspace:*",
      );

      return manifest.name;
    });

    const bundle = JSON.parse(
      readFileSync(
        resolve(root, "packages/bundled-plugins/package.json"),
        "utf8",
      ),
    );

    expect(Object.keys(bundle.dependencies).sort()).toEqual(expected.sort());
    const assembly = turbo.tasks["@omnyo/bundled-plugins#build"];
    expect(assembly.dependsOn).toEqual([
      "^prepare:bundled",
      "@omnyo/server#generate:omnyo-official-marketplace",
    ]);
    expect(assembly.outputs).toEqual(["dist/**"]);
    const plugin = turbo.tasks["prepare:bundled"];
    expect(plugin.outputs).toEqual([".bundled-runtime/**"]);
    expect(plugin.dependsOn).toEqual(["topo", "^build"]);
    expect(plugin.inputs).toContain("!.bundled-runtime/**");
    expect(plugin.inputs).toContain("!dist/**");
    expect(
      plugin.inputs.some((input) => input.includes("$TURBO_ROOT$/plugins/")),
    ).toBe(false);
  });

  it("keeps release version bumps from invalidating bundled plugin builds", () => {
    const builder = turbo.tasks["@omnyo/plugin-build#build"];

    expect(
      builder.inputs.some((input) => input.includes("omnyo-app/package.json")),
    ).toBe(false);
    expect(
      readFileSync(resolve(root, "packages/plugin-build/src/cli.ts"), "utf8"),
    ).not.toContain("omnyo-app/package.json");
  });

  it("stages the current Canvas codec before loading the registered Luna sources", () => {
    const server = turbo.tasks["@omnyo/server#test"];
    expect(server.dependsOn).toContain("omnyo-plugin-canvas#test:prepare");
    expect(turbo.tasks["omnyo-plugin-canvas#test:prepare"].cache).toBe(false);
    expect(turbo.tasks["omnyo-plugin-canvas#test"].dependsOn).toContain(
      "test:prepare",
    );
    expect(server.inputs).toEqual(
      expect.arrayContaining([
        "$TURBO_ROOT$/plugins/team-chat/**",
        "$TURBO_ROOT$/standalone-plugins/canvas/**",
      ]),
    );
  });

  it("keeps every workspace plugin typecheck and test task in sync with turbo.json", () => {
    const actual = Object.fromEntries(
      Object.entries(turbo.tasks)
        .filter(([key]) => isManagedPluginTaskKey(key))
        .sort(([a], [b]) => a.localeCompare(b)),
    );

    const expected = Object.fromEntries(
      Object.entries(expectedPluginTurboTasks(root)).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    );

    expect(actual).toEqual(expected);
  });

  it("hashes lint plugin rules and caches Vitest reports in turbo.json", () => {
    expect(turbo.tasks.lint.inputs).toContain("$TURBO_ROOT$/tools/oxlint/**");
    expect(turbo.tasks.lint.inputs).toContain(
      "$TURBO_ROOT$/scripts/lib/semantic-comment.mjs",
    );
    expect(turbo.tasks.test.outputs).toContain(".vitest-report/**");

    for (const [taskKey, task] of Object.entries(turbo.tasks)) {
      if (taskKey.endsWith("#test")) {
        expect(task.outputs, taskKey).toContain(".vitest-report/**");
      }
    }
  });

  it("declares @omnyo/plugin-sdk#build:types before typechecks that omit source conditions", () => {
    const webTypecheck = turbo.tasks["@omnyo/web#typecheck"];
    expect(webTypecheck).toBeDefined();
    expect(webTypecheck.dependsOn).toContain("@omnyo/plugin-sdk#build:types");
    expect(webTypecheck.dependsOn).toContain("topo");
    expect(webTypecheck.inputs).toContain(
      "$TURBO_ROOT$/standalone-plugins/skill-discovery/marketplace-contract.ts",
    );

    for (const group of ["apps", "packages", "tests"]) {
      const groupDir = resolve(root, group);

      if (!existsSync(groupDir)) continue;

      for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;

        const dir = resolve(groupDir, entry.name);
        const manifestPath = resolve(dir, "package.json");
        const tsconfigPath = resolve(dir, "tsconfig.json");

        if (!existsSync(manifestPath) || !existsSync(tsconfigPath)) continue;

        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

        if (!manifest.scripts?.typecheck) continue;

        const tsconfigText = readFileSync(tsconfigPath, "utf8");

        if (
          tsconfigText.includes("typecheck-overrides") ||
          tsconfigText.includes('"source"')
        ) {
          continue;
        }

        const task = turbo.tasks[`${manifest.name}#typecheck`];
        expect(task, `${manifest.name}#typecheck`).toBeDefined();
        expect(task.dependsOn, `${manifest.name}#typecheck`).toContain(
          "@omnyo/plugin-sdk#build:types",
        );
        expect(task.dependsOn, `${manifest.name}#typecheck`).toContain("topo");
      }
    }
  });
});
