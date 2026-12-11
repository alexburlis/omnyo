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

export function cssDependencyChunkHash(): Plugin {
  const stylesheets = new Map<string, string>();
  let root = process.cwd();
  let fingerprint: string | null = null;

  return {
    name: "omnyo:css-dependency-chunk-hash",
    apply: "build",
    configResolved(resolved) {
      root = resolved.root;
    },
    buildStart() {
      stylesheets.clear();
      fingerprint = null;
    },
    transform: {
      filter: { id: CSS_REQUEST },
      handler(code, id) {
        stylesheets.set(normalizeStylesheetId(root, id), code);
        fingerprint = null;

        return null;
      },
    },
    augmentChunkHash(chunk) {
      if (chunk.dynamicImports.length === 0 || stylesheets.size === 0)
        return undefined;

      if (fingerprint === null) {
        const hash = createHash("sha256");

        for (const id of [...stylesheets.keys()].sort()) {
          hash.update(id);
          hash.update("\0");
          hash.update(stylesheets.get(id) ?? "");
          hash.update("\0");
        }

        fingerprint = hash.digest("hex");
      }

      return fingerprint;
    },
  };
}
