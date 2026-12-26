import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export const declarationId = (id) =>
  /\.d\.[cm]?ts$/.test(id)
    ? id
    : id.replace(/\.([cm]?ts|tsx)$/, ".d.$1").replace(/\.d\.tsx$/, ".d.ts");

function declarationHost(options) {
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  const sources = new Map();

  host.getSourceFile = (file, target, onError, fresh) => {
    const cached = sources.get(file);

    const languageVersion =
      typeof target === "number" ? target : target.languageVersion;

    if (
      !fresh &&
      cached &&
      cached.languageVersion === languageVersion &&
      cached.impliedNodeFormat === target.impliedNodeFormat
    ) {
      return cached;
    }

    const source = getSourceFile(file, target, onError, fresh);

    if (source) sources.set(file, source);
    else sources.delete(file);

    return source;
  };

  return host;
}

export function sharedDeclarationEmit(entries, resolveSource) {
  const configCache = new Map();
  const programs = new Map();

  function compilerConfig(file) {
    const configPath = ts.findConfigFile(path.dirname(file), ts.sys.fileExists);

    if (!configPath) throw new Error(`Missing tsconfig for ${file}`);

    if (configCache.has(configPath)) return configCache.get(configPath);

    const config = ts.getParsedCommandLineOfConfigFile(
      configPath,
      {
        declaration: true,
        noEmit: false,
        emitDeclarationOnly: true,
        noEmitOnError: true,
        checkJs: false,
        declarationMap: false,
        stripInternal: true,
        skipLibCheck: true,
        preserveSymlinks: false,
        target: ts.ScriptTarget.ESNext,
        resolveJsonModule: true,
      },
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(diagnostic) {
          throw new Error(
            ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
          );
        },
      },
    );

    if (!config || config.errors.length) {
      throw new Error(
        `Invalid tsconfig ${configPath}: ${config?.errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")).join("\n")}`,
      );
    }

    const options = { ...config.options };

    for (const key of [
      "rootDir",
      "outDir",
      "configFilePath",
      "tsBuildInfoFile",
    ]) {
      delete options[key];
    }

    const ambientFiles = config.fileNames.filter((fileName) =>
      /\.d\.[cm]?ts$/.test(fileName),
    );

    const result = {
      options,
      ambientFiles,
      key: JSON.stringify([
        Object.entries(options).sort(([a], [b]) => a.localeCompare(b)),
        ambientFiles,
      ]),
    };

    configCache.set(configPath, result);

    return result;
  }

  function createProgram(config, roots) {
    const previous = programs.get(config.key);
    const host = previous?.host ?? declarationHost(config.options);

    const program = ts.createProgram(
      roots,
      config.options,
      host,
      previous?.program,
    );

    programs.set(config.key, { host, program });

    return program;
  }

  function programFor(file) {
    const config = compilerConfig(file);
    const previous = programs.get(config.key)?.program;
    const source = previous?.getSourceFile(file);

    if (source && !previous.isSourceFileFromExternalLibrary(source)) {
      return previous;
    }

    return createProgram(config, [
      ...new Set([
        ...config.ambientFiles,
        ...(previous?.getRootFileNames() ?? []),
        file,
      ]),
    ]);
  }

  const initialConfig = compilerConfig(entries[0]);

  const discovery = createProgram(initialConfig, [
    ...entries,
    ...initialConfig.ambientFiles,
  ]);

  const declarations = new Map();
  const sourceIds = new Map();

  for (const source of discovery.getSourceFiles()) {
    const id = path.resolve(source.fileName);
    sourceIds.set(declarationId(id), id);
  }

  return {
    name: "shared-declaration-emit",
    getInputFiles() {
      const files = new Set();

      for (const configPath of configCache.keys()) {
        files.add(path.resolve(configPath));
      }

      for (const sourcePath of sourceIds.values()) {
        files.add(path.resolve(sourcePath));
      }

      for (const { program } of programs.values()) {
        for (const sourceFile of program.getSourceFiles()) {
          if (!program.isSourceFileDefaultLibrary(sourceFile)) {
            files.add(path.resolve(sourceFile.fileName));
          }
        }
      }

      return [...files];
    },
    resolveId(id, importer) {
      const source = resolveSource(id, importer && sourceIds.get(importer));

      if (source) {
        sourceIds.set(declarationId(source), source);

        return declarationId(source);
      }

      if (!importer) return declarationId(id);

      if (id.startsWith(".")) {
        const resolved = ts.resolveModuleName(
          id,
          sourceIds.get(importer) ?? importer,
          { moduleResolution: ts.ModuleResolutionKind.Node10 },
          ts.sys,
        ).resolvedModule;

        if (resolved) {
          const real = path.resolve(resolved.resolvedFileName);
          sourceIds.set(declarationId(real), real);

          return declarationId(real);
        }
      }
    },
    load(id) {
      const sourceId = sourceIds.get(id);

      if (!sourceId) return null;

      if (/\.d\.[cm]?ts$/.test(sourceId)) return readFileSync(sourceId, "utf8");

      if (declarations.has(id)) return declarations.get(id);
      const program = programFor(sourceId);
      const source = program.getSourceFile(sourceId);

      if (!source) throw new Error(`Missing source ${sourceId}`);
      let declaration;

      const result = program.emit(
        source,
        (name, text) => {
          if (!name.endsWith(".map")) declaration = text;
        },
        undefined,
        true,
        undefined,
        true,
      );

      if (!declaration || result.emitSkipped) {
        throw new Error(
          `Failed emit ${sourceId}: ${result.diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")).join("\n")}`,
        );
      }

      declarations.set(id, declaration);

      return declaration;
    },
  };
}
