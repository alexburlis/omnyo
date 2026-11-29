import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export function loadBrowserResizablePanels(fromUrl: string) {
  const require = createRequire(fromUrl);

  return require(
    join(
      dirname(require.resolve("react-resizable-panels/package.json")),
      "dist/react-resizable-panels.browser.cjs.js",
    ),
  ) as Record<string, unknown>;
}
