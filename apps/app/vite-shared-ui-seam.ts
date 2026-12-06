import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const appDir = dirname(fileURLToPath(import.meta.url));

export function sharedUiEnvSeam(): Plugin {
  const portalScope = resolve(appDir, "./src/lib/portal-scope.ts");

  return {
    name: "omnyo:shared-ui-env-seam",
    enforce: "pre",
    resolveId: {
      filter: {
        id: /portal-scope/,
      },
      handler(source, importer) {
        if (
          !importer ||
          !importer.replace(/\\/g, "/").includes("/packages/shared-ui/")
        ) {
          return null;
        }

        if (/(^|\/)lib\/portal-scope(\.js)?$/.test(source)) return portalScope;

        return null;
      },
    },
  };
}
