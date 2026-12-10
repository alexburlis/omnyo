import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  ALL_RUNTIME_SHIM_NPM_SPECIFIERS,
  SHARED_UI_ICON_SPECIFIER,
  SHARED_UI_NATIVE_CONTEXT_MENU_SPECIFIER,
  SHARED_UI_NATIVE_PRESENTATION_SPECIFIER,
  SHARED_UI_QUESTION_FORM_HOST_SPECIFIER,
  SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER,
} from "../src/runtime-shims.mjs";

if (typeof globalThis.navigator === "undefined") {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: "node" },
  });
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

const appRequire = createRequire(
  path.join(scriptDir, "..", "..", "..", "apps", "app", "package.json"),
);

const RUNTIME_MODULE_IDS = ALL_RUNTIME_SHIM_NPM_SPECIFIERS;

const RUNTIME_SOURCE_MODULES = {
  [SHARED_UI_NATIVE_PRESENTATION_SPECIFIER]: path.join(
    scriptDir,
    "..",
    "..",
    "shared-ui",
    "src",
    "components",
    "ui",
    "native-presentation-context.tsx",
  ),
  [SHARED_UI_NATIVE_CONTEXT_MENU_SPECIFIER]: path.join(
    scriptDir,
    "..",
    "..",
    "shared-ui",
    "src",
    "components",
    "ui",
    "native-context-menu.tsx",
  ),
  [SHARED_UI_QUESTION_FORM_HOST_SPECIFIER]: path.join(
    scriptDir,
    "..",
    "..",
    "shared-ui",
    "src",
    "components",
    "ui",
    "question-form-host.tsx",
  ),
  [SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER]: path.join(
    scriptDir,
    "..",
    "..",
    "shared-ui",
    "src",
    "components",
    "ui",
    "voice-input-textarea.tsx",
  ),
  [SHARED_UI_ICON_SPECIFIER]: path.join(
    scriptDir,
    "..",
    "..",
    "shared-ui",
    "src",
    "components",
    "ui",
    "icon.tsx",
  ),
};

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

async function loadRuntimeModule(moduleId) {
  try {
    return appRequire(moduleId);
  } catch {
    const parts = moduleId.split("/");

    const pkgName = moduleId.startsWith("@")
      ? parts.slice(0, 2).join("/")
      : parts[0];

    const subpath = `.${moduleId.slice(pkgName.length)}`;

    const pkgDir = path.join(
      scriptDir,
      "..",
      "..",
      "..",
      "apps",
      "app",
      "node_modules",
      pkgName,
    );

    const pkg = JSON.parse(
      await readFile(path.join(pkgDir, "package.json"), "utf8"),
    );

    const entry = pkg.exports?.[subpath];

    const rel =
      typeof entry === "string" ? entry : (entry?.import ?? entry?.default);

    if (typeof rel !== "string") {
      throw new Error(`cannot resolve ${moduleId} from ${pkgDir}`);
    }

    return await import(pathToFileURL(path.join(pkgDir, rel)).href);
  }
}

async function namedExportsOf(moduleId) {
  const mod = await loadRuntimeModule(moduleId);

  return Object.keys(mod)
    .filter(
      (key) =>
        IDENTIFIER_RE.test(key) && key !== "default" && !key.startsWith("__"),
    )
    .sort();
}

async function sourceModuleExports(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: false,
    format: "esm",
    logLevel: "silent",
    metafile: true,
    platform: "neutral",
    write: false,
  });

  const entryOutput = Object.values(result.metafile.outputs).find(
    (output) => output.entryPoint !== undefined,
  );

  if (entryOutput === undefined) {
    throw new Error(`esbuild did not report exports for ${entryPoint}`);
  }

  return entryOutput.exports
    .filter((name) => IDENTIFIER_RE.test(name) && name !== "default")
    .sort();
}

const reactVersion = appRequire("react/package.json").version;

const [sdkAppExports, runtimeModuleEntries, runtimeSourceEntries] =
  await Promise.all([
    sourceModuleExports(
      path.join(scriptDir, "..", "..", "plugin-sdk", "src", "app.ts"),
    ),
    Promise.all(
      RUNTIME_MODULE_IDS.map(async (id) => [id, await namedExportsOf(id)]),
    ),
    Promise.all(
      Object.entries(RUNTIME_SOURCE_MODULES).map(async ([id, entryPoint]) => [
        id,
        await sourceModuleExports(entryPoint),
      ]),
    ),
  ]);

const formatEntry = (id, names) =>
  `  ${JSON.stringify(id)}: [\n${names
    .map((name) => `    ${JSON.stringify(name)},`)
    .join("\n")}\n  ],`;

const entryChunks = [
  formatEntry("@omnyo/plugin-sdk/app", sdkAppExports),
  ...runtimeModuleEntries.map(([id, names]) => formatEntry(id, names)),
  ...runtimeSourceEntries.map(([id, names]) => formatEntry(id, names)),
];

const entries = entryChunks.join("\n");

const output = `// GENERATED FILE — do not edit by hand.
// Named exports of the plugin SDK app facade and shared runtime modules
// (react@${reactVersion}, the shimmed radix/sonner/vaul/pierre packages, the
// host-resident clsx/tailwind-merge/cva libraries, and the shared-ui icon
// module), derived from SDK source/build metadata and the host app's
// installed copies.
// Consumed by
// \`omnyo plugin build\` to emit static ESM re-export shims over
// globalThis.__omnyoPluginRuntime. Generated by
//   packages/plugin-build/scripts/generate-runtime-export-manifest.mjs

export const RUNTIME_EXPORT_MANIFEST: Record<string, readonly string[]> = {
${entries}
};
`;

const outFlagIndex = process.argv.indexOf("--out");

const outPath =
  outFlagIndex === -1
    ? path.join(
        scriptDir,
        "..",
        "src",
        "generated",
        "runtime-export-manifest.generated.ts",
      )
    : path.resolve(process.argv[outFlagIndex + 1]);

const existing = await readFile(outPath, "utf8").catch(() => null);

if (existing === output) {
  console.log(`up to date ${outPath} (react@${reactVersion})`);
} else {
  await mkdir(path.dirname(outPath), { recursive: true });

  const tempPath = `${outPath}.${process.pid}.tmp`;

  try {
    await writeFile(tempPath, output);
    await rename(tempPath, outPath);
  } finally {
    await rm(tempPath, { force: true });
  }

  console.log(`wrote ${outPath} (react@${reactVersion})`);
}
