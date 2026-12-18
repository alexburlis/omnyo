import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const packageRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

const registryDir = path.join(packageRoot, "r");

/**
 * A fork installs each item's npm dependencies; the installs of shared-ui
 * (which has the React types) and of this package stand in for them.
 */
const installedFrom = [
  path.join(packageRoot, "..", "shared-ui", "package.json"),
  path.join(packageRoot, "package.json"),
];

const TYPED_EXTENSIONS = new Set<string>([
  ts.Extension.Ts,
  ts.Extension.Tsx,
  ts.Extension.Dts,
  ts.Extension.Mts,
  ts.Extension.Cts,
  ts.Extension.Dmts,
  ts.Extension.Dcts,
]);

let forkDir: string;

function isInFork(fileName: string): boolean {
  return fileName
    .replaceAll("\\", "/")
    .startsWith(`${forkDir.replaceAll("\\", "/")}/`);
}

beforeAll(async () => {
  forkDir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "omnyo-registry-typecheck-")),
  );
});

afterAll(async () => {
  await rm(forkDir, { recursive: true, force: true });
});

interface RegistryItem {
  files: { content: string; target: string }[];
}

describe("plugin component registry outside this repository", () => {
  it("every item type-checks without @omnyo/shared-ui installed", async () => {
    const vendoredFiles: string[] = [];

    for (const fileName of await readdir(registryDir)) {
      if (fileName === "index.json") continue;

      const item = JSON.parse(
        await readFile(path.join(registryDir, fileName), "utf8"),
      ) as RegistryItem;

      for (const file of item.files) {
        const target = path.join(forkDir, file.target);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.content);
        vendoredFiles.push(target);
      }
    }

    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      types: [],
      customConditions: ["source"],
    };

    const host = ts.createCompilerHost(options);

    function resolveInFork(
      specifier: string,
      containingFile: string,
    ): ts.ResolvedModuleWithFailedLookupLocations {
      if (!isInFork(containingFile)) {
        return ts.resolveModuleName(specifier, containingFile, options, host);
      }

      if (specifier.startsWith("@/")) {
        return ts.resolveModuleName(
          `./${specifier.slice(2)}`,
          path.join(forkDir, "index.ts"),
          options,
          host,
        );
      }

      if (specifier.startsWith(".")) {
        return ts.resolveModuleName(specifier, containingFile, options, host);
      }

      if (specifier.startsWith("@omnyo/shared-ui")) {
        return { resolvedModule: undefined };
      }

      for (const from of installedFrom) {
        const resolution = ts.resolveModuleName(specifier, from, options, host);
        const extension = resolution.resolvedModule?.extension;

        if (extension !== undefined && TYPED_EXTENSIONS.has(extension)) {
          return resolution;
        }
      }

      return { resolvedModule: undefined };
    }

    host.resolveModuleNameLiterals = (literals, containingFile) =>
      literals.map((literal) => resolveInFork(literal.text, containingFile));

    /**
     * A fork's tsconfig need not include declaration files, so each one has to
     * be reached through the reference in the file that needs it.
     */
    const program = ts.createProgram(
      vendoredFiles.filter((file) => !file.endsWith(".d.ts")),
      options,
      host,
    );

    const checkedFiles = program
      .getSourceFiles()
      .filter((file) => isInFork(file.fileName));

    expect(checkedFiles).toHaveLength(vendoredFiles.length);

    const diagnostics = checkedFiles.flatMap((file) => [
      ...program.getSyntacticDiagnostics(file),
      ...program.getSemanticDiagnostics(file),
    ]);

    expect(
      ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (fileName) => fileName,
        getCurrentDirectory: () => forkDir,
        getNewLine: () => "\n",
      }),
    ).toBe("");
  });
});
