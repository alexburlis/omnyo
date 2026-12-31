import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildPluginHost } from "./build-plugin-host.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

function testToolchain() {
  return resolvePluginBuildToolchain(join(process.cwd(), ".unused-toolchain"));
}

describe("plugin host build", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("builds a self-contained Node artifact with identity and digest metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-host-build-test-"));
    tempDirs.push(dir);
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-build-fixture",
        version: "1.2.3",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Host fixture",
          description: "Exercises the host artifact builder.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "host.ts"),
      [
        'import { experimental_defineHostEntry, type ExperimentalHostEntry } from "@omnyo/plugin-sdk/host";',
        'import { defineRpcContract } from "@omnyo/plugin-sdk";',
        'const schema = { "~standard": { validate(value: unknown) { return { value }; } } };',
        "const contract = defineRpcContract({ echo: {",
        "  input: schema,",
        "  output: schema,",
        "} });",
        "const entry: ExperimentalHostEntry<typeof contract> = experimental_defineHostEntry({",
        "  contract,",
        "  experimental_signals: { changed: { payload: schema } },",
        "  handlers: { echo: (input) => input },",
        "});",
        "export default entry;",
        "",
      ].join("\n"),
    );

    const result = await buildPluginHost(
      dir,
      "0.9.0-test",
      await testToolchain(),
    );

    const bytes = await readFile(result.jsPath);
    const bundle = bytes.toString("utf8");

    const metadata = JSON.parse(await readFile(result.metaPath, "utf8")) as {
      pluginId: string;
      pluginVersion: string;
      builtWith: { coreVersion: string };
      artifactDigest: string;
    };

    expect(bundle).not.toMatch(/from\s+["']@get-bb\/plugin-sdk/u);
    expect(metadata).toMatchObject({
      pluginId: "host-build-fixture",
      pluginVersion: "1.2.3",
      builtWith: { coreVersion: "0.9.0-test" },
      artifactDigest: result.artifactDigest,
    });
    expect(result.artifactDigest).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );

    const builtEntry = (await import(result.jsPath)) as {
      default: {
        experimental_apiVersion: number;
        experimental_signals: { changed: { payload: unknown } };
        handlers: { echo: (input: string) => string };
      };
    };

    expect(builtEntry.default.experimental_apiVersion).toBe(1);
    expect(builtEntry.default.experimental_signals).toHaveProperty("changed");
    expect(builtEntry.default.handlers.echo("from-artifact")).toBe(
      "from-artifact",
    );
  });

  it.each([
    { name: "escaped public imports", privateImport: "" },
    {
      name: "adjacent private type imports",
      privateImport: 'import type { JsonValue } from "@omnyo/domain";',
    },
    {
      name: "adjacent escaped private requires",
      privateImport: String.raw`if (false) require("@\u006fmnyo/domain");`,
    },
  ])("preserves long encoded bytes beside $name", async ({ privateImport }) => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-host-encoded-test-"));
    tempDirs.push(dir);
    const data = Buffer.alloc(1024 * 1024, 0xa5);
    const encoded = data.toString("base64");
    const quotedBoundary = 'quote" and slash\\ beside import("@omnyo/domain")';
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-encoded-fixture",
        version: "1.0.0",
        type: "module",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Encoded host fixture",
          description: "Exercises encoded host data and import ownership.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "host.ts"),
      [
        `export const encoded = ${JSON.stringify(encoded)};`,
        `export const quotedBoundary = ${JSON.stringify(quotedBoundary)};`,
        String.raw`import { experimental_defineHostEntry } from "@\u006fmnyo/plugin-sdk/host";`,
        privateImport,
        "export default experimental_defineHostEntry({ contract: {}, handlers: {} });",
      ].join("\n"),
    );
    const toolchain = await testToolchain();

    if (privateImport) {
      await expect(
        buildPluginHost(dir, "0.9.0-test", toolchain),
      ).rejects.toThrow(/cannot import private Omnyo workspace package/u);

      return;
    }

    const result = await buildPluginHost(dir, "0.9.0-test", toolchain);
    const built = await import(pathToFileURL(result.jsPath).href);
    expect(built.encoded).toBe(encoded);
    expect(built.quotedBoundary).toBe(quotedBoundary);
    expect(
      createHash("sha256")
        .update(Buffer.from(built.encoded, "base64"))
        .digest("hex"),
    ).toBe(createHash("sha256").update(data).digest("hex"));
    expect(built.default.experimental_apiVersion).toBe(1);
  });

  it("removes old host staging directories without deleting an active concurrent build", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-host-stage-cleanup-test-"));
    tempDirs.push(dir);
    const distDir = join(dir, "dist");
    await mkdir(join(distDir, ".host-stage-abandoned"), { recursive: true });
    await writeFile(
      join(distDir, ".host-stage-abandoned", "partial-host.js"),
      "partial artifact\n",
    );
    const abandonedAt = new Date(Date.now() - 2 * 60 * 60 * 1_000);
    await utimes(
      join(distDir, ".host-stage-abandoned"),
      abandonedAt,
      abandonedAt,
    );
    await mkdir(join(distDir, ".host-stage-active"));
    await writeFile(
      join(distDir, ".host-stage-active", "partial-host.js"),
      "active build artifact\n",
    );
    await mkdir(join(distDir, ".stage-app-build"));
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-stage-cleanup-fixture",
        version: "1.0.0",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Host stage cleanup fixture",
          description: "Exercises stale host staging directory cleanup.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(join(dir, "host.ts"), "export default {};\n");

    await buildPluginHost(dir, "0.9.0-test", await testToolchain());

    const distEntries = await readdir(distDir);
    expect(distEntries).not.toContain(".host-stage-abandoned");
    expect(distEntries).toContain(".host-stage-active");
    expect(distEntries).toContain(".stage-app-build");
    expect(
      distEntries.filter(
        (entry) =>
          entry.startsWith(".host-stage-") && entry !== ".host-stage-active",
      ),
    ).toEqual([]);
  });

  it("keeps the previous host artifact when an input changes during the build", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".host-build-bridge-test-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-build-race",
        version: "1.0.0",
        type: "module",
        omnyo: {
          name: "Host build race",
          description: "Build input race fixture",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}",
    );
    await writeFile(
      join(dir, "host.ts"),
      'import { value } from "./value.ts"; export default { value };',
    );
    const input = join(dir, "value.ts");
    await writeFile(input, 'export const value = "initial";');
    const toolchain = await testToolchain();
    const initial = await buildPluginHost(dir, "0.9.0-test", toolchain);
    const artifact = await readFile(initial.jsPath);
    const metadata = await readFile(initial.metaPath);
    const bridge = join(dir, "esbuild-bridge.mjs");
    await writeFile(
      bridge,
      [
        `import { build as actualBuild } from ${JSON.stringify(toolchain.esbuild)};`,
        'import { writeFile } from "node:fs/promises";',
        "export async function build(options) {",
        "  const result = await actualBuild(options);",
        `  await writeFile(${JSON.stringify(input)}, 'export const value = "changed";');`,
        "  return result;",
        "}",
      ].join("\n"),
    );

    await expect(
      buildPluginHost(dir, "0.9.0-test", {
        ...toolchain,
        esbuild: pathToFileURL(bridge).href,
      }),
    ).rejects.toThrow("inputs changed while building");
    expect(await readFile(initial.jsPath)).toEqual(artifact);
    expect(await readFile(initial.metaPath)).toEqual(metadata);
  });

  it("rejects a host entry outside the plugin directory", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".host-build-escape-test-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-escape-fixture",
        version: "1.0.0",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Escape fixture",
          description: "Invalid host path.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "../host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );

    await expect(
      buildPluginHost(dir, "0.9.0-test", await testToolchain()),
    ).rejects.toThrow(/escapes the plugin directory/u);
  });

  it.each([
    'import type { JsonValue } from "@omnyo/domain";\nexport default function helper(value: JsonValue) { return value; }\n',
    'const label = /[/"]/.test("/") ? "to" : "from";\nif (false) require("@omnyo/domain");\nexport default label;',
    'if (false) console.log(1 / require("@omnyo/domain").value / 2);\nexport default 1;',
    String.raw`import type { JsonValue } from "@\u006fmnyo/domain"; export default function helper(value: JsonValue) { return value; }`,
    String.raw`export type { JsonValue } from "@\u006fmnyo/domain"; export default function helper() { return 1; }`,
    String.raw`if(false) require("@\u006fmnyo/domain"); export default function helper() { return 1; }`,
  ])(
    "rejects private Omnyo workspace imports from host entries (%#)",
    async (helperSource) => {
      const dir = await mkdtemp(
        join(process.cwd(), ".host-build-private-test-"),
      );

      tempDirs.push(dir);
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "omnyo-plugin-host-private-fixture",
          version: "1.0.0",
          engines: { omnyo: ">=0.0" },
          omnyo: {
            name: "Private import fixture",
            description: "Invalid host dependency.",
            branding: { icon: "Cpu" },
            server: "./server.ts",
            host: "./host.ts",
          },
        }),
      );
      await writeFile(
        join(dir, "server.ts"),
        "export default function plugin() {}\n",
      );
      await writeFile(
        join(dir, "host.ts"),
        'import value from "./helper.js";\nexport default value;\n',
      );
      await writeFile(join(dir, "helper.ts"), helperSource);

      await expect(
        buildPluginHost(dir, "0.9.0-test", await testToolchain()),
      ).rejects.toThrow(/cannot import private Omnyo workspace package/u);
    },
  );

  it("bundles the published bridge surface without stubbing it", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".host-build-bridge-test-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-bridge-fixture",
        version: "1.0.0",
        type: "module",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Bridge surface fixture",
          description: "Imports the published bridge surface.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "host.ts"),
      [
        'import { experimental_compareVersions, experimental_defineProviderBridge, threadDeltaSchema, threadStartParamsSchema } from "@omnyo/plugin-sdk/provider-bridge";',
        "export const compareVersions = experimental_compareVersions;",
        "export const experimental_providerBridge = experimental_defineProviderBridge({",
        "  handleLine(line) {",
        "    threadStartParamsSchema.safeParse(JSON.parse(line));",
        '    process.stdout.write(JSON.stringify(threadDeltaSchema.parse({ kind: "turn.open" })));',
        "  },",
        "});",
        "export default {};",
      ].join("\n"),
    );

    const result = await buildPluginHost(
      dir,
      "0.9.0-test",
      await testToolchain(),
    );

    const bundle = await readFile(result.jsPath, "utf8");
    expect(bundle).not.toMatch(/from\s*"@omnyo\//u);
    expect(bundle).toContain("experimental_apiVersion");
    expect(bundle).not.toMatch(/(?:from\s*|require\()["']semver/u);

    const builtEntry = await import(
      `${pathToFileURL(result.jsPath).href}?test=${Date.now()}`
    );

    expect(
      builtEntry.compareVersions("1.0.0-beta.9", "1.0.0-beta.10"),
    ).toBeLessThan(0);
    expect(
      builtEntry.compareVersions("1.0.0-rc.10", "1.0.0-rc.2"),
    ).toBeGreaterThan(0);
    expect(() => builtEntry.compareVersions("invalid", "0.0.0")).toThrow();
  });

  describe("host contract imports without a usable SDK", () => {
    const manifest = {
      name: "omnyo-plugin-host-contract-fixture",
      version: "1.0.0",
      engines: { omnyo: ">=0.0" },
      omnyo: {
        name: "Host contract fixture",
        description: "Imports a host contract from the SDK.",
        branding: { icon: "Cpu" },
        server: "./server.ts",
        host: "./host.ts",
      },
    };

    const hostSource = [
      "import {",
      "  experimental_defineHostEntry,",
      "  experimental_nativeRootsHostContract,",
      "  type ExperimentalHostEntry,",
      '} from "@omnyo/plugin-sdk/host";',
      "export default experimental_defineHostEntry({",
      "  contract: experimental_nativeRootsHostContract,",
      "  handlers: { resolveNativeRoots: () => ({ roots: [] }) },",
      "});",
      "",
    ].join("\n");

    async function writeFixture(dir: string): Promise<void> {
      await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
      await writeFile(
        join(dir, "server.ts"),
        "export default function plugin() {}\n",
      );
      await writeFile(join(dir, "host.ts"), hostSource);
    }

    it("names the missing SDK dependency when the plugin has no node_modules", async () => {
      const dir = await mkdtemp(join(tmpdir(), "omnyo-host-no-sdk-test-"));
      tempDirs.push(dir);
      await writeFixture(dir);

      await expect(
        buildPluginHost(dir, "0.9.0-test", await testToolchain()),
      ).rejects.toThrow(
        '"@omnyo/plugin-sdk/host" is not installed for this plugin (no node_modules/@omnyo/plugin-sdk); a host entry that imports experimental_nativeRootsHostContract needs the SDK as a dependency',
      );
    });

    it("names the unbuilt SDK dist when the package is installed without it", async () => {
      const dir = await mkdtemp(join(tmpdir(), "omnyo-host-unbuilt-sdk-test-"));
      tempDirs.push(dir);
      await writeFixture(dir);
      const sdkDir = join(dir, "node_modules", "@omnyo", "plugin-sdk");
      await mkdir(sdkDir, { recursive: true });
      await writeFile(
        join(sdkDir, "package.json"),
        JSON.stringify({
          name: "@omnyo/plugin-sdk",
          version: "0.0.0-test",
          type: "module",
          exports: {
            "./host": {
              types: "./bundled-types/omnyo-plugin-sdk-host.d.ts",
              import: "./dist/host.js",
              default: "./dist/host.js",
            },
          },
        }),
      );

      await expect(
        buildPluginHost(dir, "0.9.0-test", await testToolchain()),
      ).rejects.toThrow(
        `"@omnyo/plugin-sdk/host" is installed for this plugin but its dist is not built: run the SDK build (${join(await realpath(sdkDir), "dist", "host.js")} is missing); a host entry that imports experimental_nativeRootsHostContract needs the built SDK`,
      );
    });
  });

  it.each([
    [
      "dead dynamic import",
      'if (false) import("../private-package/index.js"); export default 1;',
    ],
    [
      "dead require",
      'if (false) require("../private-package/index.js"); export default 1;',
    ],
    [
      "relative value",
      'import { value } from "../private-package/index.js"; export default value;',
    ],
    [
      "erased value",
      'import { value } from "../private-package/index.js"; export default 1;',
    ],
    [
      "relative re-export",
      'export { value as default } from "../private-package/index.js";',
    ],
    [
      "dynamic import",
      'export default () => import("../private-package/index.js");',
    ],
    ["require", 'export default require("../private-package/index.js");'],
    [
      "JSON",
      'import value from "../private-package/value.json"; export default value;',
    ],
    [
      "symlink",
      'import { value } from "./linked/index.js"; export default value;',
    ],
    [
      "erased symlink",
      'import type { Value } from "./linked/index.js"; export default 1;',
    ],
    ["alias", 'import { value } from "private-alias"; export default value;'],
    ["transitive", 'export { default } from "./helper.js";'],
  ])("rejects private packages reached by %s", async (_name, source) => {
    const parent = await mkdtemp(join(tmpdir(), "omnyo-host-private-graph-"));
    tempDirs.push(parent);
    const dir = join(parent, "plugin");
    const privatePackage = join(parent, "private-package");
    await mkdir(dir);
    await mkdir(privatePackage);
    await writeFile(
      join(privatePackage, "package.json"),
      JSON.stringify({ name: "@omnyo/private-fixture", type: "module" }),
    );
    await writeFile(
      join(privatePackage, "index.ts"),
      "export const value = 1; export type Value = number;",
    );
    await writeFile(join(privatePackage, "value.json"), '{"value":1}');
    await symlink(privatePackage, join(dir, "linked"), "dir");
    await writeFile(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          paths: { "private-alias": ["../private-package/index.ts"] },
        },
      }),
    );
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-private-graph",
        version: "1.0.0",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Private graph",
          description: "Private graph fixture",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(join(dir, "server.ts"), "export default () => {};");
    await writeFile(join(dir, "host.ts"), source);
    await mkdir(join(dir, "dist"));
    await writeFile(
      join(dir, "dist", "host.js"),
      "previous validated artifact",
    );
    await writeFile(
      join(dir, "helper.ts"),
      'import { value } from "../private-package/index.js"; export default value;',
    );
    await expect(
      buildPluginHost(dir, "0.9.0-test", await testToolchain()),
    ).rejects.toThrow(/@omnyo\/private-fixture/u);
    expect(await readFile(join(dir, "dist", "host.js"), "utf8")).toBe(
      "previous validated artifact",
    );
    expect(await readdir(join(dir, "dist"))).toEqual(["host.js"]);
  });

  it("allows unresolved relative type imports without replacing runtime validation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-host-erased-missing-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-erased-missing",
        version: "1.0.0",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Erased missing",
          description: "Erased missing fixture",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(join(dir, "server.ts"), "export default () => {};");
    await writeFile(
      join(dir, "host.ts"),
      'import type { Missing } from "./missing.js"; export default 1;',
    );
    await expect(
      buildPluginHost(dir, "0.9.0-test", await testToolchain()),
    ).resolves.toMatchObject({ artifactDigest: expect.any(String) });
  });

  it("allows private package names in comments and diagnostic strings", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".host-build-prose-test-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-host-prose-fixture",
        version: "1.0.0",
        engines: { omnyo: ">=0.0" },
        omnyo: {
          name: "Prose fixture",
          description: "Valid host source.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "host.ts"),
      '// Do not import from "@omnyo/domain".\nexport default "import type X from \'@omnyo/domain\'";\n',
    );

    await expect(
      buildPluginHost(dir, "0.9.0-test", await testToolchain()),
    ).resolves.toMatchObject({ artifactDigest: expect.any(String) });
  });
});
