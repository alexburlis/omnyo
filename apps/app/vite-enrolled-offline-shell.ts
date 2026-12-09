import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

export function enrolledOfflineShell(): Plugin {
  return {
    name: "omnyo-enrolled-offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const index = bundle["index.html"];

        if (index?.type !== "asset")
          throw new Error("Missing public app shell");
        const files: Record<string, string> = {};

        for (const output of Object.values(bundle)) {
          if (
            output.fileName !== "index.html" &&
            !/^assets\/[^/]+\.(?:m?js|css|woff2?|svg|png)$/.test(
              output.fileName,
            )
          )
            continue;
          const bytes = output.type === "chunk" ? output.code : output.source;
          files["/" + output.fileName] =
            "sha256-" + createHash("sha256").update(bytes).digest("base64");
        }

        const required = new Set(["/index.html"]);

        const visit = (name: string) => {
          if (required.has("/" + name) || !files["/" + name]) return;
          required.add("/" + name);
          const output = bundle[name];

          if (output?.type === "chunk") {
            output.imports.forEach(visit);
            output.viteMetadata?.importedCss.forEach(visit);
            output.viteMetadata?.importedAssets.forEach(visit);
          }
        };

        const coreModules = [
          "src/app-entry.tsx",
          "src/components/layout/AppLayout.tsx",
          "src/views/SplitWorkspaceRoute.tsx",
          "src/views/thread-detail/ThreadDetailView.tsx",
        ];

        for (const output of Object.values(bundle)) {
          if (
            output.type === "chunk" &&
            (output.isEntry ||
              coreModules.some((path) =>
                Object.keys(output.modules).some((id) =>
                  id.endsWith("/" + path),
                ),
              ))
          )
            visit(output.fileName);
        }

        const html =
          typeof index.source === "string"
            ? index.source
            : Buffer.from(index.source).toString("utf8");

        for (const tag of html.matchAll(/<link\b[^>]*>/giu)) {
          if (!/\brel=["']stylesheet["']/iu.test(tag[0])) continue;
          const href = /\bhref=["']\/([^"']+\.css)["']/iu.exec(tag[0]);

          if (href?.[1]) visit(href[1]);
        }

        const release = createHash("sha256")
          .update(JSON.stringify(files))
          .digest("hex");

        const manifest = { release, files, required: [...required] };

        const code = readFileSync(
          new URL("./scripts/enrolled-shell-worker.js", import.meta.url),
          "utf8",
        );

        this.emitFile({
          type: "asset",
          fileName: "enrolled-shell-worker.js",
          source:
            "const shellManifest = " + JSON.stringify(manifest) + ";\n" + code,
        });
      },
    },
  };
}
