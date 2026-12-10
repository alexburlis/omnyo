import { createHash } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import type { Plugin } from "vite";

const CSS_REQUEST = /\.css(?:$|\?)/;

function normalizeStylesheetId(rootDir: string, id: string): string {
  const queryIndex = id.indexOf("?");
  const filePath = queryIndex >= 0 ? id.slice(0, queryIndex) : id;
  const query = queryIndex >= 0 ? id.slice(queryIndex) : "";

  if (!isAbsolute(filePath)) {
    return `${filePath.replaceAll("\\", "/")}${query}`;
  }

  return `${relative(rootDir, filePath).replaceAll("\\", "/")}${query}`;
}

interface StylesheetEntry {
  normId: string;
  code: string;
}

export function cssDependencyChunkHash(): Plugin {
  const stylesheets = new Map<string, StylesheetEntry>();
  const stylesheetsByNormId = new Map<string, string>();
  const chunkCssByFileName = new Map<string, Set<string>>();
  let root = process.cwd();
  let globalFingerprint: string | null = null;

  const cachedSubgraphCss = new Map<
    string,
    { normIds: Set<string>; sawNullInfo: boolean }
  >();

  return {
    name: "omnyo:css-dependency-chunk-hash",
    apply: "build",
    configResolved(resolved) {
      root = resolved.root;
    },
    buildStart() {
      stylesheets.clear();
      stylesheetsByNormId.clear();
      chunkCssByFileName.clear();
      globalFingerprint = null;
      cachedSubgraphCss.clear();
    },
    transform: {
      filter: { id: CSS_REQUEST },
      handler(code, id) {
        const normId = normalizeStylesheetId(root, id);

        stylesheets.set(id, { normId, code });
        stylesheetsByNormId.set(normId, code);
        globalFingerprint = null;
        cachedSubgraphCss.clear();

        return null;
      },
    },
    augmentChunkHash(chunk) {
      if (stylesheets.size === 0) return undefined;

      const visited = new Set<string>();
      const pending = [...chunk.moduleIds];
      const reachableNormIds = new Set<string>();
      let sawNullInfo = false;

      for (const imp of chunk.imports) {
        const importedCss = chunkCssByFileName.get(imp);

        if (importedCss !== undefined) {
          for (const normId of importedCss) {
            reachableNormIds.add(normId);
          }
        }
      }

      while (pending.length > 0) {
        const id = pending.pop();

        if (id === undefined || visited.has(id)) continue;

        const cached = cachedSubgraphCss.get(id);

        if (cached !== undefined) {
          visited.add(id);

          for (const normId of cached.normIds) {
            reachableNormIds.add(normId);
          }

          if (cached.sawNullInfo) {
            sawNullInfo = true;
          }

          continue;
        }

        visited.add(id);

        const direct = stylesheets.get(id);

        if (direct !== undefined) {
          reachableNormIds.add(direct.normId);
        } else if (CSS_REQUEST.test(id)) {
          const normId = normalizeStylesheetId(root, id);

          if (stylesheetsByNormId.has(normId)) {
            reachableNormIds.add(normId);
          }
        }

        const info = this.getModuleInfo(id);

        if (info === null) {
          sawNullInfo = true;
          continue;
        }

        for (const dep of info.importedIds) {
          if (!visited.has(dep)) {
            pending.push(dep);
          }
        }

        for (const dep of info.dynamicallyImportedIds) {
          if (!visited.has(dep)) {
            pending.push(dep);
          }
        }
      }

      if (reachableNormIds.size > 0) {
        chunkCssByFileName.set(chunk.fileName, reachableNormIds);
      }

      if (chunk.dynamicImports.length === 0) return undefined;

      if (reachableNormIds.size === 0 && !sawNullInfo) {
        for (const moduleId of chunk.moduleIds) {
          if (!cachedSubgraphCss.has(moduleId)) {
            cachedSubgraphCss.set(moduleId, {
              normIds: reachableNormIds,
              sawNullInfo: false,
            });
          }
        }

        return undefined;
      }

      if (reachableNormIds.size === 0 && sawNullInfo) {
        if (globalFingerprint === null) {
          const hash = createHash("sha256");

          for (const id of [...stylesheetsByNormId.keys()].sort()) {
            hash.update(id);
            hash.update("\0");
            hash.update(stylesheetsByNormId.get(id) ?? "");
            hash.update("\0");
          }

          globalFingerprint = hash.digest("hex");
        }

        return globalFingerprint;
      }

      const hash = createHash("sha256");

      for (const id of [...reachableNormIds].sort()) {
        hash.update(id);
        hash.update("\0");
        hash.update(stylesheetsByNormId.get(id) ?? "");
        hash.update("\0");
      }

      return hash.digest("hex");
    },
  };
}
