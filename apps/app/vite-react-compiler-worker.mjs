import { createRequire } from "node:module";
import { basename } from "node:path";
import { parentPort } from "node:worker_threads";

const HOOK_NAME_PATTERN =
  "^(?:experimental_)?((?!(?:useForm|useReactTable|useVirtualizer)$)use[A-Z0-9].*)$";

const appRequire = createRequire(new URL("./package.json", import.meta.url));

const babelRequire = createRequire(
  appRequire.resolve("@rolldown/plugin-babel"),
);

const babel = babelRequire("@babel/core");

const reactCompilerPlugin = appRequire.resolve("babel-plugin-react-compiler");

const preloadedByKind = new Map();

function parserPluginsForKind(kind) {
  if (kind === "tsx") return ["typescript", "jsx"];

  if (kind === "ts") return ["typescript"];

  if (kind === "jsx") return ["jsx"];

  return [];
}

function kindForFilename(id) {
  const clean = id.split("?", 1)[0] ?? id;

  if (clean.endsWith(".tsx")) return "tsx";

  if (
    clean.endsWith(".ts") ||
    clean.endsWith(".mts") ||
    clean.endsWith(".cts")
  ) {
    return "ts";
  }

  if (clean.endsWith(".jsx")) return "jsx";

  return "js";
}

function getPreloadedOptions(kind) {
  let cached = preloadedByKind.get(kind);

  if (cached === undefined) {
    cached = babel.loadOptions({
      babelrc: false,
      configFile: false,
      plugins: [
        [
          reactCompilerPlugin,
          { environment: { hookPattern: HOOK_NAME_PATTERN } },
        ],
      ],
      parserOpts: {
        sourceType: "module",
        allowAwaitOutsideFunction: true,
        plugins: parserPluginsForKind(kind),
      },
      sourceMaps: true,
      filename: `/virtual.${kind}`,
    });
    preloadedByKind.set(kind, cached);
  }

  return cached;
}

export function transformWithReactCompiler(code, id) {
  const kind = kindForFilename(id);
  const baseOptions = getPreloadedOptions(kind);

  const result = babel.transformSync(code, {
    ...baseOptions,
    filename: id,
    sourceFileName: basename(id),
  });

  if (!result || typeof result.code !== "string") {
    return { noop: true };
  }

  if (
    !result.code.includes("react/compiler-runtime") &&
    !result.code.includes("react-compiler-runtime")
  ) {
    return { noop: true };
  }

  return {
    noop: false,
    result: {
      code: result.code,
      map: result.map ?? null,
    },
  };
}

if (parentPort !== null) {
  parentPort.on("message", ({ reqId, code, id }) => {
    try {
      const outcome = transformWithReactCompiler(code, id);
      parentPort.postMessage({ reqId, ok: true, outcome });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));

      parentPort.postMessage({
        reqId,
        ok: false,
        error: {
          message: err.message,
          loc: Reflect.get(err, "loc"),
          pos: Reflect.get(err, "pos"),
          code: Reflect.get(err, "code"),
          reasonCode: Reflect.get(err, "reasonCode"),
        },
      });
    }
  });
}
