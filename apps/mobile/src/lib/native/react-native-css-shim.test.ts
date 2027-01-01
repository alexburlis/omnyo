import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

function extractGetterNames(source: string, pattern: RegExp): Set<string> {
  const names = new Set<string>();

  for (const match of source.matchAll(pattern)) {
    if (match[1]) {
      names.add(match[1]);
    }
  }

  return names;
}

describe("react-native-css react-native shim", () => {
  it("re-exports every getter exposed by react-native", () => {
    const rnEntryPath = path.join(
      path.dirname(require.resolve("react-native/package.json")),
      "index.js",
    );

    const rnSource = readFileSync(rnEntryPath, "utf8");

    const rnGetters = extractGetterNames(
      rnSource,
      /^\s+get\s+([A-Za-z0-9_$]+)\s*\(\)/gmu,
    );

    expect(rnGetters.size).toBeGreaterThan(0);
    expect(rnGetters.has("NativeComponentRegistry")).toBe(true);

    const shimPackageDir = path.dirname(
      require.resolve("react-native-css/package.json"),
    );

    const shimFiles = [
      "dist/commonjs/components/index.cjs",
      "dist/module/components/index.cjs",
      "src/components/index.cts",
    ];

    for (const relPath of shimFiles) {
      const shimSource = readFileSync(
        path.join(shimPackageDir, relPath),
        "utf8",
      );

      const shimGetters = extractGetterNames(
        shimSource,
        /\bget\s+([A-Za-z0-9_$]+)\s*\(\)/gu,
      );

      const missing = [...rnGetters].filter((name) => !shimGetters.has(name));

      expect(missing, `Missing exports in react-native-css/${relPath}`).toEqual(
        [],
      );
    }
  });
});
