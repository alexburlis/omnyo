import { readFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { sourceSites } from "../../../scripts/lib/overlay-coverage.mjs";
import {
  markers,
  overlayMarkers,
  overlayRegistry,
} from "../../app/tests/overlay-registry.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const sites = new Set(markers.keys());

const nativeSites = new Set(
  overlayRegistry
    .filter((entry) => entry.kind === "native")
    .flatMap((entry) => entry.sites),
);

const files = new Set(Array.from(sites, (site) => site.split("#")[0]));

function sourceFile(id) {
  const file = relative(root, id.split("?")[0]).split(sep).join("/");

  return files.has(file) ? file : null;
}

/** Record the expression when it runs, never merely when its module is loaded. */
export function traceSites(source, file, registered = sites) {
  const edits = [];
  const names = registered === sites ? markers : overlayMarkers(registered);
  sourceSites(source, file, (key, node) => {
    if (!registered.has(key)) return;
    const mark = "globalThis.__overlayHits?.add(" + JSON.stringify(key) + ")";

    const name = names.get(key);
    const attribute = " data-" + name + '="" ';

    if (node?.asset === "css") {
      edits.push([node.at, ";--" + name + ":1;"]);
    } else if (node?.asset === "markup") {
      edits.push([node.at, attribute]);
    } else if (
      node &&
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))
    ) {
      const dom =
        /^[a-z]/u.test(node.tagName.getText()) ||
        /Content(?: #\d+)?$/u.test(key);

      edits.push([
        node.attributes.pos,
        dom && !nativeSites.has(key) ? attribute : " {...(" + mark + ", {})} ",
      ]);
    } else if (node && ts.isPropertyAssignment(node)) {
      edits.push(
        [node.initializer.getStart(), "(" + mark + ", "],
        [node.initializer.end, ")"],
      );
    } else if (node && ts.isShorthandPropertyAssignment(node)) {
      edits.push(
        [node.getStart(), node.name.text + ": (" + mark + ", "],
        [node.end, ")"],
      );
    } else if (node && ts.isExpression(node)) {
      edits.push([node.getStart(), "(" + mark + ", "], [node.end, ")"]);
    } else {
      throw new Error("Missing test instrumentation for " + key);
    }
  });

  for (const [at, text] of edits.sort(([a], [b]) => b - a)) {
    source = source.slice(0, at) + text + source.slice(at);
  }

  return source;
}

export const rendererTrace = {
  name: "overlay-fixture-coverage",
  enforce: "pre",
  transformIndexHtml: {
    order: "pre",
    handler(source, { filename }) {
      const file = sourceFile(filename);

      return file ? traceSites(source, file) : source;
    },
  },
  transform: {
    // INVARIANT: Trace source owners before React Compiler rewrites JSX in its own pre-plugin.
    order: "pre",
    handler(source, id) {
      const file = sourceFile(id);

      return file ? traceSites(source, file) : null;
    },
  },
};

export const nativeTrace = {
  name: "overlay-native-coverage",
  setup(build) {
    build.onLoad({ filter: /\.[cm]?[jt]s$/ }, async ({ path }) => {
      const file = sourceFile(path);

      if (!file) return;

      return {
        contents: traceSites(await readFile(path, "utf8"), file),
        loader: path.endsWith("ts") ? "ts" : "js",
      };
    });
  },
};
