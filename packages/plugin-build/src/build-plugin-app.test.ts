import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "esbuild";
import {
  buildPluginApp,
  sharedUiRuntimeModuleFor,
  runtimeShimPlugin,
  RUNTIME_SLOT_BY_SPECIFIER,
} from "./build-plugin-app.js";
import { RUNTIME_EXPORT_MANIFEST } from "./generated/runtime-export-manifest.generated.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

function testToolchain() {
  return resolvePluginBuildToolchain(join(tmpdir(), "omnyo-toolchain-unused"));
}

describe("plugin app runtime shim", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("re-derives @omnyo/plugin-sdk/app exports for every rebuild", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-shim-"));
    tempDirs.push(dir);
    const facadePath = join(dir, "app-facade.mjs");
    const facadeUrl = pathToFileURL(facadePath).href;

    async function bundle(importName: string): Promise<string> {
      const result = await build({
        stdin: {
          contents: `import { ${importName} } from "@omnyo/plugin-sdk/app"; export { ${importName} };`,
          loader: "js",
          resolveDir: dir,
        },
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
        logLevel: "silent",
        plugins: [runtimeShimPlugin(facadeUrl)],
      });

      return result.outputFiles[0]?.text ?? "";
    }

    await writeFile(facadePath, "export const first = 1;\n");
    await expect(bundle("first")).resolves.toContain("first");

    await writeFile(
      facadePath,
      "export const first = 1; export const addedLater = 2;\n",
    );
    await expect(bundle("addedLater")).resolves.toContain("addedLater");

    await writeFile(facadePath, 'throw new Error("broken SDK entry");');
    await expect(bundle("addedLater")).rejects.toThrow("broken SDK entry");
  });

  it("uses the host drawer and React in an independently bundled SDK consumer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-drawer-"));
    tempDirs.push(dir);
    const entryPath = join(dir, "app.js");
    await writeFile(
      entryPath,
      [
        'import { createElement } from "react";',
        'import { experimental_ResponsiveDrawerShell } from "@omnyo/plugin-sdk/app";',
        "export { experimental_ResponsiveDrawerShell };",
        "export const renderDrawer = (props) => createElement(experimental_ResponsiveDrawerShell, props);",
      ].join("\n"),
    );

    const result = await build({
      absWorkingDir: dir,
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "browser",
      metafile: true,
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    expect(Object.keys(result.metafile.inputs).sort()).toEqual(
      [
        "app.js",
        "omnyo-plugin-runtime-shim:@omnyo/plugin-sdk/app",
        "omnyo-plugin-runtime-shim:react",
      ].sort(),
    );

    const HostDrawer = () => null;
    const runtimeHost = globalThis as { __omnyoPluginRuntime?: unknown };
    const previousRuntime = runtimeHost.__omnyoPluginRuntime;
    runtimeHost.__omnyoPluginRuntime = {
      react: {
        createElement: (type: unknown, props: unknown) => ({ type, props }),
      },
      pluginSdkApp: { experimental_ResponsiveDrawerShell: HostDrawer },
    };

    try {
      const bundlePath = join(dir, "bundle.mjs");
      await writeFile(bundlePath, result.outputFiles[0]?.text ?? "");

      const loaded = (await import(pathToFileURL(bundlePath).href)) as Record<
        string,
        unknown
      >;

      expect(loaded.experimental_ResponsiveDrawerShell).toBe(HostDrawer);
      const renderDrawer = loaded.renderDrawer;

      if (typeof renderDrawer !== "function") {
        throw new Error("independent plugin did not export renderDrawer");
      }

      const props = {
        open: true,
        onOpenChange: () => {},
        srLabel: "Independent drawer",
        children: "Plugin-owned content",
      };

      expect(renderDrawer(props)).toEqual({ type: HostDrawer, props });
    } finally {
      if (previousRuntime === undefined) {
        delete runtimeHost.__omnyoPluginRuntime;
      } else {
        runtimeHost.__omnyoPluginRuntime = previousRuntime;
      }
    }
  });

  it("has an export-manifest entry for every non-SDK slot", () => {
    for (const specifier of Object.keys(RUNTIME_SLOT_BY_SPECIFIER)) {
      if (specifier.endsWith("/plugin-sdk/app")) continue;
      expect(RUNTIME_EXPORT_MANIFEST[specifier], specifier).toBeDefined();
    }

    expect(RUNTIME_EXPORT_MANIFEST.zod).toBeDefined();
    expect(RUNTIME_EXPORT_MANIFEST.zod).toContain("z");
  });

  it("shims bare zod v4 imports to runtime.zod while bundling zod v3 locally", async () => {
    const v4Dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-zod4-"));
    tempDirs.push(v4Dir);

    await mkdir(join(v4Dir, "node_modules", "zod"), { recursive: true });
    await writeFile(
      join(v4Dir, "node_modules", "zod", "package.json"),
      JSON.stringify({ name: "zod", version: "4.1.0" }),
    );
    await writeFile(
      join(v4Dir, "node_modules", "zod", "index.js"),
      "export const z = { local: true }; export default z;\n",
    );

    const v4Result = await build({
      stdin: {
        contents: `import { z } from "zod"; export { z };`,
        loader: "js",
        resolveDir: v4Dir,
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    const v4Js = v4Result.outputFiles[0]?.text ?? "";
    expect(v4Js).toMatch(/runtime\d*\.zod\b/);

    const hostZod = { fromHost: true };
    (globalThis as { __omnyoPluginRuntime?: unknown }).__omnyoPluginRuntime = {
      zod: { default: hostZod, z: hostZod },
    };

    try {
      const bundlePath = join(v4Dir, "bundle.mjs");
      await writeFile(bundlePath, v4Js);

      const loaded = (await import(pathToFileURL(bundlePath).href)) as Record<
        string,
        unknown
      >;

      expect(loaded.z).toBe(hostZod);
    } finally {
      delete (globalThis as { __omnyoPluginRuntime?: unknown })
        .__omnyoPluginRuntime;
    }

    const v3Dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-zod3-"));
    tempDirs.push(v3Dir);

    await mkdir(join(v3Dir, "node_modules", "zod"), { recursive: true });
    await writeFile(
      join(v3Dir, "node_modules", "zod", "package.json"),
      JSON.stringify({ name: "zod", version: "3.24.0" }),
    );
    await writeFile(
      join(v3Dir, "node_modules", "zod", "index.js"),
      `export const z = { versionMarker: "zod-v3-bundled" }; export default z;\n`,
    );

    const v3Result = await build({
      stdin: {
        contents: `import { z } from "zod"; export { z };`,
        loader: "js",
        resolveDir: v3Dir,
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    const v3Js = v3Result.outputFiles[0]?.text ?? "";
    expect(v3Js).not.toMatch(/runtime\d*\.zod\b/);
    expect(v3Js).toContain("zod-v3-bundled");
  });

  it("routes host-resident libraries to runtime slots and forwards real default exports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-libs-"));
    tempDirs.push(dir);

    const result = await build({
      stdin: {
        contents: [
          `import clsx from "clsx";`,
          `import { twMerge } from "tailwind-merge";`,
          `import { cva } from "class-variance-authority";`,
          `import { Icon } from "@omnyo/shared-ui/icon";`,
          `import { useQuestionFormHost } from "@omnyo/shared-ui/question-form-host";`,
          `import { useNativePresentation } from "@omnyo/shared-ui/native-presentation-context";`,
          `import { NativeMenuBridgeContext } from "@omnyo/shared-ui/native-context-menu";`,
          `export { clsx, twMerge, cva, Icon, useQuestionFormHost, useNativePresentation, NativeMenuBridgeContext };`,
        ].join("\n"),
        loader: "js",
        resolveDir: dir,
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    const js = result.outputFiles[0]?.text ?? "";

    for (const slot of [
      "clsx",
      "tailwindMerge",
      "classVarianceAuthority",
      "sharedUiIcon",
      "questionFormHost",
      "nativePresentation",
      "nativeContextMenu",
    ]) {
      expect(js).toMatch(new RegExp(`runtime\\d*\\.${slot}\\b`));
    }

    const clsxFn = () => "clsx";
    const twMergeFn = () => "merged";
    const cvaFn = () => "cva";
    const IconComponent = () => null;
    const useQuestionFormHost = () => null;
    const useNativePresentation = () => ({ haptic() {} });
    const NativeMenuBridgeContext = { Provider: () => null };
    (globalThis as { __omnyoPluginRuntime?: unknown }).__omnyoPluginRuntime = {
      clsx: { default: clsxFn, clsx: clsxFn },
      tailwindMerge: { twMerge: twMergeFn },
      classVarianceAuthority: { cva: cvaFn },
      sharedUiIcon: { Icon: IconComponent, ICON_NAMES: [] },
      questionFormHost: { useQuestionFormHost },
      nativePresentation: { useNativePresentation },
      nativeContextMenu: { NativeMenuBridgeContext },
    };

    try {
      const bundlePath = join(dir, "bundle.mjs");
      await writeFile(bundlePath, js);

      const loaded = (await import(pathToFileURL(bundlePath).href)) as Record<
        string,
        unknown
      >;

      expect(loaded.clsx).toBe(clsxFn);
      expect(loaded.twMerge).toBe(twMergeFn);
      expect(loaded.cva).toBe(cvaFn);
      expect(loaded.Icon).toBe(IconComponent);
      expect(loaded.useQuestionFormHost).toBe(useQuestionFormHost);
      expect(loaded.useNativePresentation).toBe(useNativePresentation);
      expect(loaded.NativeMenuBridgeContext).toBe(NativeMenuBridgeContext);
    } finally {
      delete (globalThis as { __omnyoPluginRuntime?: unknown })
        .__omnyoPluginRuntime;
    }
  });

  it("shims shared-ui's relative ./icon import but bundles a plugin's own icon module", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-icon-rel-"));
    tempDirs.push(dir);
    const sharedUiDir = join(dir, "node_modules", "@omnyo", "shared-ui");

    const files: Record<string, string> = {
      [join(sharedUiDir, "package.json")]: JSON.stringify({
        name: "@omnyo/shared-ui",
        type: "module",
        exports: {
          "./empty-state": "./src/components/ui/empty-state.tsx",
          "./icon": "./src/components/ui/icon.tsx",
        },
      }),
      [join(sharedUiDir, "src", "components", "ui", "icon.tsx")]:
        `export function Icon() { return "shared-ui-hugeicons-map"; }\n`,
      [join(sharedUiDir, "src", "components", "ui", "empty-state.tsx")]:
        `import { Icon } from "./icon";\nexport function EmptyState() { return Icon; }\n`,
      [join(dir, "components", "ui", "icon.tsx")]:
        `export function Icon() { return "plugin-owned-icon-map"; }\n`,
      [join(dir, "components", "ui", "button.tsx")]:
        `import { Icon } from "./icon";\nexport function Button() { return Icon; }\n`,
      [join(dir, "app.tsx")]:
        `import { EmptyState } from "@omnyo/shared-ui/empty-state";\nimport { Button } from "./components/ui/button";\nexport { EmptyState, Button };\n`,
    };

    for (const [filePath, contents] of Object.entries(files)) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, contents);
    }

    const result = await build({
      entryPoints: [join(dir, "app.tsx")],
      bundle: true,
      format: "esm",
      platform: "browser",
      jsx: "automatic",
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    const js = result.outputFiles[0]?.text ?? "";
    expect(js).not.toContain("shared-ui-hugeicons-map");
    expect(js).toMatch(/runtime\d*\.sharedUiIcon\b/);
    expect(js).toContain("plugin-owned-icon-map");
  });

  it("shims shared-ui's relative ./question-form-host import to the host's context", async () => {
    const dir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-question-host-rel-"),
    );

    tempDirs.push(dir);
    const sharedUiDir = join(dir, "node_modules", "@omnyo", "shared-ui");

    const files: Record<string, string> = {
      [join(sharedUiDir, "package.json")]: JSON.stringify({
        name: "@omnyo/shared-ui",
        type: "module",
        exports: {
          "./question-form": "./src/components/ui/question-form.tsx",
        },
      }),
      [join(sharedUiDir, "src", "components", "ui", "question-form-host.tsx")]:
        `export function useQuestionFormHost() { return "bundled-default-context"; }\n`,
      [join(sharedUiDir, "src", "components", "ui", "question-form.tsx")]:
        `import { useQuestionFormHost } from "./question-form-host";\nexport function QuestionForm() { return useQuestionFormHost(); }\n`,
      [join(dir, "app.tsx")]:
        `import { QuestionForm } from "@omnyo/shared-ui/question-form";\nexport { QuestionForm };\n`,
    };

    for (const [filePath, contents] of Object.entries(files)) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, contents);
    }

    const result = await build({
      entryPoints: [join(dir, "app.tsx")],
      bundle: true,
      format: "esm",
      platform: "browser",
      jsx: "automatic",
      write: false,
      logLevel: "silent",
      plugins: [runtimeShimPlugin()],
    });

    const js = result.outputFiles[0]?.text ?? "";
    expect(js).not.toContain("bundled-default-context");
    expect(js).toMatch(/runtime\d*\.questionFormHost\b/);
  });

  it("recognizes only shared-ui's own host-backed modules as relative imports", () => {
    const sharedUiComponent =
      "/repo/packages/shared-ui/src/components/ui/empty-state.tsx";

    expect(sharedUiRuntimeModuleFor("./icon", sharedUiComponent)).toBe(
      "@omnyo/shared-ui/icon",
    );
    expect(sharedUiRuntimeModuleFor("./icon.js", sharedUiComponent)).toBe(
      "@omnyo/shared-ui/icon",
    );
    expect(
      sharedUiRuntimeModuleFor(
        "../components/ui/icon",
        "/repo/packages/shared-ui/src/hooks/use-thing.ts",
      ),
    ).toBe("@omnyo/shared-ui/icon");
    expect(
      sharedUiRuntimeModuleFor(
        "./question-form-host",
        "/repo/packages/shared-ui/src/components/ui/question-form.tsx",
      ),
    ).toBe("@omnyo/shared-ui/question-form-host");
    expect(
      sharedUiRuntimeModuleFor(
        "./voice-input-textarea",
        "/repo/packages/shared-ui/src/components/ui/question-form.tsx",
      ),
    ).toBe("@omnyo/shared-ui/voice-input-textarea");
    expect(
      sharedUiRuntimeModuleFor(
        "./native-presentation-context",
        sharedUiComponent,
      ),
    ).toBe("@omnyo/shared-ui/native-presentation-context");
    expect(
      sharedUiRuntimeModuleFor("./native-context-menu", sharedUiComponent),
    ).toBe("@omnyo/shared-ui/native-context-menu");
    expect(
      sharedUiRuntimeModuleFor("./native-context-menu.js", sharedUiComponent),
    ).toBe("@omnyo/shared-ui/native-context-menu");
    expect(sharedUiRuntimeModuleFor("./button", sharedUiComponent)).toBe(null);
    expect(
      sharedUiRuntimeModuleFor(
        "./icon",
        "/plugins/acme/components/ui/button.tsx",
      ),
    ).toBe(null);
    expect(
      sharedUiRuntimeModuleFor(
        "./question-form-host",
        "/plugins/acme/components/ui/question-form.tsx",
      ),
    ).toBe(null);
  });

  it("scopes Tailwind utilities while preserving imported CSS unscoped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-css-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-css-fixture",
        version: "0.0.0",
        omnyo: {
          name: "CSS fixture",
          description: "Verifies plugin CSS emission.",
          branding: { icon: "Paintbrush" },
          server: "./server.ts",
          app: "./app.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "app.ts"),
      'import "./app.css";\n' +
        'export const utilityClass = "flex-col hover:underline has-[:focus]:opacity-50 group-has-[input:checked]/host:opacity-50 hover:group-has-[input:checked]/host:opacity-50 group-has-[input:checked]/host:[&>svg]:hidden space-y-3 [[data-scope-host]_&]:opacity-50 [[data-scope-host]~&]:opacity-50";\n' +
        'export const siblingClass = "[&~*]:hidden";\n',
    );
    await writeFile(
      join(dir, "app.css"),
      ".bb71-authored-decoration { text-decoration: underline; }\n" +
        "@keyframes bb71-authored-pulse { to { opacity: 0.5; } }\n",
    );

    const result = await buildPluginApp(
      dir,
      "0.9.0-test",
      await testToolchain(),
    );

    const css = await readFile(result.cssPath, "utf8");

    const scope =
      ":where([data-omnyo-plugin=css-fixture],[data-omnyo-plugin-root]:not([data-omnyo-plugin]))";

    expect(css).toContain(`${scope} .flex-col`);
    expect(css).toContain(`${scope}.flex-col`);
    const sibling = String.raw`.\[\&\~\*\]\:hidden`;
    expect(css).toContain(`${scope} ${sibling}`);
    expect(css).not.toContain(`${scope}${sibling}`);
    expect(css).not.toContain("@scope");
    expect(css).not.toContain(String.raw`:is(${scope} .hover\:underline`);
    expect(css).toContain(`${scope} :where(.space-y-3>:not(:last-child))`);
    expect(css).not.toContain(String.raw`:is(${scope} .group-has`);
    expect(css).toContain(
      String.raw`${scope}:is(:where(.group\/host):has(:is(input:checked)) .group-has-\[input\:checked\]\/host\:opacity-50)`,
    );
    expect(css).toContain(
      String.raw`.hover\:group-has-\[input\:checked\]\/host\:opacity-50:hover`,
    );
    expect(css).toContain(
      String.raw`${scope}:is(:where(.group\/host):has(:is(input:checked)) .group-has-\[input\:checked\]\/host\:\[\&\>svg\]\:hidden)>svg`,
    );
    expect(css).toContain(`[data-scope-host] ${scope}`);
    expect(css).toContain(`[data-scope-host]~${scope}`);
    expect(css).toContain(String.raw`${scope} .hover\:underline:hover`);
    expect(css).toContain(
      String.raw`${scope}.has-\[\:focus\]\:opacity-50:has(:focus)`,
    );
    expect(css).not.toContain(`${scope} .bb71-authored-decoration`);
    expect(css).not.toContain(`${scope}.bb71-authored-decoration`);
    expect(css.indexOf(".bb71-authored-decoration{")).toBeGreaterThan(
      css.lastIndexOf("@layer utilities{"),
    );
    expect(css).toContain("@keyframes bb71-authored-pulse");
  });

  it("minifies app.js and app.css unless the caller asks for readable output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-minify-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-minify-fixture",
        version: "0.0.0",
        omnyo: {
          name: "Minify fixture",
          description: "Verifies artifact minification.",
          branding: { icon: "Zap" },
          server: "./server.ts",
          app: "./app.ts",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "app.ts"),
      [
        "/*! fixture-legal-comment */",
        'import "./app.css";',
        "function computeFixtureLabel(fixtureInputValue: string) {",
        '  const fixtureLocalResult = [fixtureInputValue, "flex-col"].join(" ");',
        "  return fixtureLocalResult;",
        "}",
        'export default computeFixtureLabel("omnyo-minify");',
        "",
      ].join("\n"),
    );
    await writeFile(
      join(dir, "app.css"),
      ".bb71-authored {\n  color: hotpink;\n  margin: 0px;\n}\n",
    );
    const toolchain = await testToolchain();

    const minified = await buildPluginApp(dir, "0.9.0-test", toolchain);
    const minifiedJs = await readFile(minified.jsPath, "utf8");
    const minifiedCss = await readFile(minified.cssPath, "utf8");
    expect(minifiedJs).not.toContain("fixtureLocalResult");
    expect(minifiedJs).not.toContain("fixture-legal-comment");
    expect(minifiedJs).toContain("omnyo-minify");
    expect(minifiedCss).toContain(".flex-col{flex-direction:column}");
    expect(minifiedCss).toContain(".bb71-authored{color:#ff69b4;margin:0}");
    expect(minifiedCss).not.toContain("\n  ");

    const readable = await buildPluginApp(dir, "0.9.0-test", toolchain, {
      minify: false,
    });

    const readableJs = await readFile(readable.jsPath, "utf8");
    const readableCss = await readFile(readable.cssPath, "utf8");
    expect(readableJs).toContain("fixtureLocalResult");
    expect(readableCss).toMatch(/\.flex-col \{\n\s+flex-direction: column;/);
    expect(readableCss).toContain(".bb71-authored {");
    expect(readableJs.length).toBeGreaterThan(minifiedJs.length);
    expect(readableCss.length).toBeGreaterThan(minifiedCss.length);
  });

  it("scans bundled Tailwind content from a symlinked workspace dependency by filesystem identity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-scan-"));
    tempDirs.push(dir);
    const uiPackageDir = join(dir, "packages", "fixture-ui");
    await mkdir(join(uiPackageDir, "src", "excluded"), { recursive: true });
    await mkdir(join(uiPackageDir, "actual-src"), { recursive: true });
    await writeFile(
      join(uiPackageDir, "package.json"),
      JSON.stringify({
        name: "fixture-ui",
        version: "0.0.0",
        type: "module",
        omnyo: { pluginTailwindContent: ["src/**/*", "!src/excluded/**/*"] },
      }),
    );
    await writeFile(
      join(uiPackageDir, "actual-src", "used.ts"),
      'export const usedClass = "tracking-widest";\n',
    );
    await symlink(
      "../actual-src/used.ts",
      join(uiPackageDir, "src", "used.ts"),
    );
    await writeFile(
      join(uiPackageDir, "src", "unused.ts"),
      'export const unusedClass = "tracking-tighter";\n',
    );
    await writeFile(
      join(uiPackageDir, "src", "excluded", "bundled-but-excluded.ts"),
      'export const excludedClass = "tracking-normal";\n',
    );
    const pluginDir = join(dir, "plugin");
    await mkdir(join(pluginDir, "node_modules"), { recursive: true });
    await symlink(uiPackageDir, join(pluginDir, "node_modules", "fixture-ui"));
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-scan-fixture",
        version: "0.0.0",
        type: "module",
        omnyo: {
          name: "Scan fixture",
          description: "Verifies dependency content scanning.",
          branding: { icon: "Zap" },
          server: "./server.ts",
          app: "./app.ts",
        },
        dependencies: { "fixture-ui": "0.0.0" },
      }),
    );
    await writeFile(
      join(pluginDir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(pluginDir, "app.ts"),
      [
        'import { usedClass } from "fixture-ui/src/used.ts";',
        'import { excludedClass } from "fixture-ui/src/excluded/bundled-but-excluded.ts";',
        'export default [usedClass, excludedClass, "leading-loose"];',
        "",
      ].join("\n"),
    );
    await writeFile(
      join(pluginDir, "notes.ts"),
      'export const ownUnimported = "leading-tight";\n',
    );

    const aliasContainer = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-scan-alias-"),
    );

    tempDirs.push(aliasContainer);
    const aliasedRoot = join(aliasContainer, "fixture");
    await symlink(dir, aliasedRoot);

    const result = await buildPluginApp(
      join(aliasedRoot, "plugin"),
      "0.9.0-test",
      await testToolchain(),
    );

    const css = await readFile(result.cssPath, "utf8");

    expect(css).toContain(".tracking-widest{");
    expect(css).toContain(".leading-loose{");
    expect(css).toContain(".leading-tight{");
    expect(css).not.toContain(".tracking-tighter{");
    expect(css).not.toContain(".tracking-normal{");
    expect(css).toMatch(/:root,:host\{[^}]*--tracking-widest:/);
    expect(css).not.toContain("--color-background:");
  });

  it.each([
    [
      "entity declarations",
      '<!DOCTYPE svg [<!ENTITY mark "x">]><svg>&mark;</svg>',
      /must not contain a doctype declaration/,
    ],
  ])(
    "rejects %s in a path-shaped branding.icon before building",
    async (_case, icon, expectedError) => {
      const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-icon-"));
      tempDirs.push(dir);
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "omnyo-plugin-icon-fixture",
          version: "0.0.0",
          omnyo: {
            name: "Icon fixture",
            description: "Verifies compact icon validation.",
            branding: { icon: "./icon.svg" },
            server: "./server.ts",
            app: "./app.ts",
          },
        }),
      );
      await writeFile(
        join(dir, "server.ts"),
        "export default function plugin() {}\n",
      );
      await writeFile(join(dir, "app.ts"), "export default {};\n");
      await writeFile(join(dir, "icon.svg"), icon);

      await expect(
        buildPluginApp(dir, "0.9.0-test", await testToolchain()),
      ).rejects.toThrow(expectedError);
    },
  );

  it("reuses cached plugin Tailwind CSS byte-for-byte and invalidates on class edits", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-plugin-tw-cache-"));
    const cacheDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-tw-store-"));
    tempDirs.push(dir, cacheDir);

    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "omnyo-plugin-tw-cache-fixture",
        version: "0.0.0",
        omnyo: {
          name: "Tailwind cache fixture",
          description: "Verifies byte-identical Tailwind cache hits.",
          branding: { icon: "Puzzle" },
          server: "./server.ts",
          app: "./app.tsx",
        },
      }),
    );
    await writeFile(
      join(dir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await writeFile(
      join(dir, "app.tsx"),
      'export default function App() { return <div className="container flex p-2" />; }\n',
    );

    const installed = await testToolchain();
    const tailwindCssDir = join(cacheDir, "tailwindcss");
    await mkdir(tailwindCssDir);
    await copyFile(
      join(installed.tailwindCssDir, "theme.css"),
      join(tailwindCssDir, "theme.css"),
    );
    const manifest = join(tailwindCssDir, "package.json");
    await writeFile(manifest, JSON.stringify({ version: "4.3.0" }));
    const toolchain = { ...installed, tailwindCssDir };
    const options = { minify: true, cacheDir };
    const first = await buildPluginApp(dir, "0.9.0-test", toolchain, options);

    const firstCss = await readFile(first.cssPath, "utf8");
    expect(firstCss).toContain(".flex{");
    expect(firstCss).toContain(".container{");

    await rm(join(dir, "dist"), { recursive: true, force: true });

    const trap = join(cacheDir, "unexpected-compiler.mjs");
    await writeFile(trap, 'throw new Error("Tailwind compiler loaded");');

    const withoutCompiler = {
      ...toolchain,
      tailwindNode: pathToFileURL(trap).href,
    };

    const second = await buildPluginApp(
      dir,
      "0.9.0-test",
      withoutCompiler,
      options,
    );

    expect(await readFile(second.cssPath, "utf8")).toBe(firstCss);

    await writeFile(manifest, JSON.stringify({ version: "4.3.1" }));
    await expect(
      buildPluginApp(dir, "0.9.0-test", withoutCompiler, options),
    ).rejects.toThrow("Tailwind compiler loaded");
    await writeFile(manifest, JSON.stringify({ version: "4.3.0" }));

    await writeFile(
      join(dir, "app.tsx"),
      'export default function App() { return <div className="flex p-2 mt-9" />; }\n',
    );

    const third = await buildPluginApp(dir, "0.9.0-test", toolchain, options);

    const thirdCss = await readFile(third.cssPath, "utf8");
    expect(thirdCss).toContain(".mt-9{");
    expect(thirdCss.includes(".container{")).toBe(false);
    expect(thirdCss).not.toBe(firstCss);

    await writeFile(
      join(dir, "app.tsx"),
      'export default function App() { const container = document.body; return <div className="@container flex" />; }\n',
    );

    const bundled = await buildPluginApp(dir, "bundled", toolchain, {
      minify: true,
      cacheDir,
    });

    const builtinCss = await readFile(bundled.cssPath, "utf8");
    expect(builtinCss).toContain("container-type:inline-size");
    expect(builtinCss).not.toContain(".container{");
  });
});
