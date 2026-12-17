import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface ForkablePluginPaths {
  root: string;
  paths: [pattern: string, target: string][];
}

function readForkablePluginPaths(
  otherPlugins: readonly string[],
): ForkablePluginPaths[] {
  const { plugins } = JSON.parse(
    readFileSync(join(repoRoot, "scripts", "forkable-plugins.json"), "utf8"),
  ) as { plugins: string[] };

  return [...plugins, ...otherPlugins].map((pluginDir) => {
    const root = join(repoRoot, pluginDir);

    const tsconfig = JSON.parse(
      readFileSync(join(root, "tsconfig.json"), "utf8"),
    ) as { compilerOptions?: { paths?: Record<string, string[]> } };

    const paths = Object.entries(tsconfig.compilerOptions?.paths ?? {}).map(
      ([pattern, [target]]): [string, string] => [
        pattern,
        resolve(root, target),
      ],
    );

    return { root: `${normalizePath(root)}/`, paths };
  });
}

function mapPath(
  specifier: string,
  paths: ForkablePluginPaths["paths"],
): string | null {
  const exact = paths.find(([pattern]) => pattern === specifier);

  if (exact !== undefined) return exact[1];

  const [match] = paths
    .filter(
      ([pattern]) =>
        pattern.endsWith("*") && specifier.startsWith(pattern.slice(0, -1)),
    )
    .sort(([left], [right]) => right.length - left.length);

  // INVARIANT: TypeScript allows one "*" per paths target, so replacing every "*" substitutes exactly that one.
  return match === undefined
    ? null
    : match[1].replaceAll("*", specifier.slice(match[0].length - 1));
}

/**
 * @param otherPlugins Directories of plugins that map `@/` in their own
 * tsconfig without being forkable, such as one the catalog draws.
 */
export function forkablePluginPaths(
  appSourceDir: string,
  otherPlugins: readonly string[] = [],
): Plugin {
  const plugins = readForkablePluginPaths(otherPlugins);
  const appSourcePrefix = `${normalizePath(appSourceDir)}/`;

  return {
    name: "omnyo:forkable-plugin-paths",
    enforce: "pre",
    resolveId(source, importer, options) {
      if (importer === undefined) return null;
      const normalizedSource = normalizePath(source);

      if (!normalizedSource.startsWith(appSourcePrefix)) return null;
      const normalizedImporter = normalizePath(importer);

      const plugin = plugins.find(({ root }) =>
        normalizedImporter.startsWith(root),
      );

      if (plugin === undefined) return null;

      const target = mapPath(
        `@/${normalizedSource.slice(appSourcePrefix.length)}`,
        plugin.paths,
      );

      return target === null
        ? null
        : this.resolve(target, importer, { ...options, skipSelf: true });
    },
  };
}
