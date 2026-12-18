import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import ts from "typescript";
import { mobileLockfileImpact } from "./pnpm-lock-scope.mjs";

const MOBILE_ENTRY_ROOTS = ["apps/mobile/app", "apps/mobile/src"];

const TEST_OR_STORY_PATH =
  /(?:^|\/)(?:test|tests|__tests__|__fixtures__|__snapshots__|\.ladle)\/|\.(?:test|spec|stories|e2e)\.[cm]?[jt]sx?$/u;

const SOURCE_FILE_EXTENSION = /\.[cm]?[jt]sx?$/u;

const RESOLVE_CANDIDATE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

function runGitText(repository, args) {
  return execFileSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function tryReadGitBlob(repository, revision, path) {
  try {
    return execFileSync("git", ["show", `${revision}:${path}`], {
      cwd: repository,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function batchReadGitBlobs(repository, entries) {
  const contents = new Map();

  if (entries.length === 0) return contents;

  const batch = execFileSync("git", ["cat-file", "--batch"], {
    cwd: repository,
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
    input: entries.map(({ oid }) => `${oid}\n`).join(""),
  });

  let offset = 0;

  for (const { path, oid } of entries) {
    const headerEnd = batch.indexOf(10, offset);

    if (headerEnd === -1) {
      throw new Error(`Malformed git cat-file header for ${path}.`);
    }

    const [hash, type, sizeText] = batch
      .toString("ascii", offset, headerEnd)
      .split(" ");

    const end = headerEnd + 1 + Number(sizeText);

    if (
      hash !== oid ||
      type !== "blob" ||
      !Number.isSafeInteger(end) ||
      batch[end] !== 10
    ) {
      throw new Error(`Incomplete git object for ${path}.`);
    }

    contents.set(path, batch.toString("utf8", headerEnd + 1, end));
    offset = end + 1;
  }

  return contents;
}

function listCommittedTreeBlobs(repository, revision) {
  const raw = runGitText(repository, [
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    "apps/mobile/app",
    "apps/mobile/src",
    "packages",
  ]);

  const files = new Map();

  if (!raw) return files;

  for (const entry of raw.split("\0")) {
    if (!entry) continue;

    const tab = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);

    if (type !== "blob" || !mode.startsWith("100")) continue;
    files.set(path, oid);
  }

  return files;
}

function ownerPackageDirectory(path) {
  if (!path.startsWith("packages/")) return null;

  const parts = path.split("/");

  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
}

function resolveFileInTree(basePath, fileSet) {
  const candidates = [basePath];

  if (/\.[cm]?jsx?$/u.test(basePath)) {
    const stem = basePath.replace(/\.[cm]?jsx?$/u, "");
    candidates.push(
      stem + ".ts",
      stem + ".tsx",
      stem + ".mts",
      stem + ".cts",
      stem + ".js",
      stem + ".jsx",
      stem + ".mjs",
      stem + ".cjs",
    );
  } else {
    for (const extension of RESOLVE_CANDIDATE_EXTENSIONS) {
      candidates.push(basePath + extension);
    }
  }

  for (const extension of [
    "/index.ts",
    "/index.tsx",
    "/index.mts",
    "/index.js",
    "/index.jsx",
  ]) {
    candidates.push(basePath + extension);
  }

  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }

  return null;
}

function splitPackageSpecifier(specifier) {
  const parts = specifier.split("/");

  if (specifier.startsWith("@") && parts.length >= 2) {
    return {
      packageName: `${parts[0]}/${parts[1]}`,
      subpath: parts.length > 2 ? `./${parts.slice(2).join("/")}` : ".",
    };
  }

  return {
    packageName: parts[0],
    subpath: parts.length > 1 ? `./${parts.slice(1).join("/")}` : ".",
  };
}

function unwrapExportTarget(entry, depth = 0) {
  if (depth > 4) return null;

  if (typeof entry === "string") return entry;

  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;

  for (const condition of [
    "react-native",
    "source",
    "default",
    "import",
    "types",
  ]) {
    if (condition in entry) {
      const target = unwrapExportTarget(entry[condition], depth + 1);

      if (target) return target;
    }
  }

  return null;
}

function extractRuntimeImports(source, file) {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
  );

  const specifiers = [];
  let hasDynamicSpecifier = false;

  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const clause = statement.importClause;

      if (!clause) {
        specifiers.push(statement.moduleSpecifier.text);
        continue;
      }

      if (clause.isTypeOnly) continue;

      const bindings = clause.namedBindings;

      const hasRuntimeNamed =
        bindings &&
        (ts.isNamespaceImport(bindings) ||
          (ts.isNamedImports(bindings) &&
            bindings.elements.some((element) => !element.isTypeOnly)));

      if (clause.name || hasRuntimeNamed) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      !statement.isTypeOnly
    ) {
      const clause = statement.exportClause;

      const hasRuntimeNamed =
        !clause ||
        ts.isNamespaceExport(clause) ||
        (ts.isNamedExports(clause) &&
          clause.elements.some((element) => !element.isTypeOnly));

      if (hasRuntimeNamed) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      !statement.isTypeOnly &&
      ts.isExternalModuleReference(statement.moduleReference)
    ) {
      if (ts.isStringLiteral(statement.moduleReference.expression)) {
        specifiers.push(statement.moduleReference.expression.text);
      } else {
        hasDynamicSpecifier = true;
      }
    }
  }

  function scanDynamic(node) {
    if (ts.isCallExpression(node)) {
      const isImportCall = node.expression.kind === ts.SyntaxKind.ImportKeyword;

      const isRequireCall =
        ts.isIdentifier(node.expression) && node.expression.text === "require";

      if (isImportCall || isRequireCall) {
        const firstArg = node.arguments[0];

        if (
          firstArg &&
          (ts.isStringLiteral(firstArg) ||
            ts.isNoSubstitutionTemplateLiteral(firstArg))
        ) {
          specifiers.push(firstArg.text);
        } else {
          hasDynamicSpecifier = true;
        }
      }
    }

    ts.forEachChild(node, scanDynamic);
  }

  scanDynamic(sourceFile);

  return { specifiers, hasDynamicSpecifier };
}

/** Trace the committed runtime import closure of `apps/mobile` using AST imports and workspace exports. */
export function computeMobileRuntimeClosure({ repository, commit, graph }) {
  const treeBlobs = listCommittedTreeBlobs(repository, commit);
  const treeFiles = new Set(treeBlobs.keys());

  const entryFiles = [...treeFiles].filter(
    (path) =>
      MOBILE_ENTRY_ROOTS.some((root) => path.startsWith(`${root}/`)) &&
      SOURCE_FILE_EXTENSION.test(path) &&
      !TEST_OR_STORY_PATH.test(path),
  );

  const cachedSources = batchReadGitBlobs(
    repository,
    entryFiles.map((path) => ({ path, oid: treeBlobs.get(path) })),
  );

  const files = new Set();
  const packageDirs = new Set(["apps/mobile"]);
  const fallbackRoots = new Set();
  const queue = [...entryFiles];

  while (queue.length > 0) {
    const file = queue.shift();

    if (files.has(file)) continue;
    files.add(file);

    const ownerDir = ownerPackageDirectory(file);

    if (ownerDir) packageDirs.add(ownerDir);

    if (!SOURCE_FILE_EXTENSION.test(file)) continue;

    let source = cachedSources.get(file);

    if (source === undefined) {
      const oid = treeBlobs.get(file);

      if (!oid) {
        if (ownerDir) fallbackRoots.add(ownerDir);
        continue;
      }

      const loaded = batchReadGitBlobs(repository, [{ path: file, oid }]);
      source = loaded.get(file);
      cachedSources.set(file, source);
    }

    const { specifiers, hasDynamicSpecifier } = extractRuntimeImports(
      source,
      file,
    );

    if (hasDynamicSpecifier && ownerDir) {
      fallbackRoots.add(ownerDir);
    }

    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        const resolved = resolveFileInTree(
          posix.normalize(posix.join(posix.dirname(file), specifier)),
          treeFiles,
        );

        if (resolved) {
          if (!files.has(resolved)) queue.push(resolved);
        } else if (ownerDir) {
          fallbackRoots.add(ownerDir);
        }
      } else if (
        specifier.startsWith("@/") &&
        file.startsWith("apps/mobile/")
      ) {
        const resolved = resolveFileInTree(
          posix.normalize(posix.join("apps/mobile/src", specifier.slice(2))),
          treeFiles,
        );

        if (resolved && !files.has(resolved)) queue.push(resolved);
      } else if (specifier.startsWith("@omnyo/")) {
        const { packageName, subpath } = splitPackageSpecifier(specifier);
        const packageDir = graph.packagesByName.get(packageName);

        if (!packageDir) {
          if (ownerDir) fallbackRoots.add(ownerDir);
          continue;
        }

        packageDirs.add(packageDir);
        const manifest = graph.manifests.get(packageDir);
        const exportsField = manifest?.exports;

        const entry =
          typeof exportsField === "string"
            ? subpath === "."
              ? exportsField
              : null
            : (exportsField?.[subpath] ??
              (subpath === "." ? manifest?.main : null));

        const target = unwrapExportTarget(entry);

        if (!target) {
          fallbackRoots.add(packageDir);
          continue;
        }

        const resolved = resolveFileInTree(
          posix.normalize(posix.join(packageDir, target)),
          treeFiles,
        );

        if (resolved) {
          if (!files.has(resolved)) queue.push(resolved);
        } else {
          fallbackRoots.add(packageDir);
        }
      }
    }
  }

  return { files, packageDirs, fallbackRoots };
}

function isPurePackageNoiseChange(repository, baseline, headCommit, path) {
  const beforeRaw = tryReadGitBlob(repository, baseline, path);
  const afterRaw = tryReadGitBlob(repository, headCommit, path);

  if (beforeRaw === null || afterRaw === null) return false;

  try {
    const normalize = (raw) => {
      const value = JSON.parse(raw);
      delete value.version;

      if (value.scripts) {
        value.scripts = Object.fromEntries(
          Object.entries(value.scripts).filter(
            ([name]) =>
              !/^(?:private:|release:|test(?::|$)|lint(?::|$)|format(?::|$)|codemod:|qa:)/u.test(
                name,
              ),
          ),
        );
      }

      return JSON.stringify(value);
    };

    return normalize(beforeRaw) === normalize(afterRaw);
  } catch {
    return false;
  }
}

/** Filter git diffs between `baseline` and `headCommit` down to inputs relevant to mobile releases. */
export function filterMobileChangedPaths({
  repository,
  baseline,
  headCommit,
  changedPaths,
  headGraph,
  loadGraph,
  isIgnoredDocOrTest,
}) {
  const baseClosure = computeMobileRuntimeClosure({
    repository,
    commit: baseline,
    graph: baseline === headCommit ? headGraph : loadGraph(baseline),
  });

  const headClosure = computeMobileRuntimeClosure({
    repository,
    commit: headCommit,
    graph: headGraph,
  });

  const unionFiles = new Set([...baseClosure.files, ...headClosure.files]);

  const unionPackageDirs = new Set([
    ...baseClosure.packageDirs,
    ...headClosure.packageDirs,
  ]);

  const unionFallbackRoots = new Set([
    ...baseClosure.fallbackRoots,
    ...headClosure.fallbackRoots,
  ]);

  const changedPatchPaths = changedPaths.filter((path) =>
    path.startsWith("patches/"),
  );

  const needsLockfileAnalysis =
    changedPaths.includes("pnpm-lock.yaml") || changedPatchPaths.length > 0;

  const lockImpact = needsLockfileAnalysis
    ? mobileLockfileImpact(
        tryReadGitBlob(repository, baseline, "pnpm-lock.yaml"),
        tryReadGitBlob(repository, headCommit, "pnpm-lock.yaml"),
        changedPatchPaths,
      )
    : null;

  const affectedPatches = new Set(lockImpact?.affectedPatchPaths ?? []);

  return changedPaths.filter((path) => {
    if (
      path === "apps/mobile/scripts/testflight-distribute.mjs" ||
      isIgnoredDocOrTest(path)
    ) {
      return false;
    }

    if (
      path.startsWith("apps/mobile/") ||
      path === "apps/app/src/components/ui/theme.css" ||
      path.startsWith("apps/app/src/lib/themes/")
    ) {
      return true;
    }

    if (path === "pnpm-lock.yaml") {
      return Boolean(lockImpact?.lockfileChanged);
    }

    if (path.startsWith("patches/")) {
      return affectedPatches.has(path);
    }

    if (path.startsWith("packages/templates/src/templates/")) {
      return unionFiles.has(path);
    }

    if (unionFiles.has(path)) {
      return true;
    }

    for (const root of unionFallbackRoots) {
      if (path === root || path.startsWith(`${root}/`)) return true;
    }

    if (path.endsWith("/package.json")) {
      const packageDir = path.slice(0, -"/package.json".length);

      if (unionPackageDirs.has(packageDir)) {
        return !isPurePackageNoiseChange(
          repository,
          baseline,
          headCommit,
          path,
        );
      }
    }

    return false;
  });
}
