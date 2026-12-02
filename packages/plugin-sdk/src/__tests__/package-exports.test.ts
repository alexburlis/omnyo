import { access, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { pluginPackageJsonSchema } from "@omnyo/domain";
import * as sdk from "../index.js";

interface PackageExport {
  source: string;
  types: string;
  import: string;
  default: string;
}

describe("packed plugin SDK exports", () => {
  it("maps every packed subpath to runtime JavaScript and portable declarations", async () => {
    const packageRoot = new URL("../../", import.meta.url);

    const packageJson = JSON.parse(
      await readFile(new URL("package.json", packageRoot), "utf8"),
    ) as {
      dependencies: Record<string, string>;
      files: string[];
      peerDependencies: Record<string, string>;
      private?: boolean;
      exports: Record<string, PackageExport>;
    };

    expect(packageJson.private).toBe(true);
    expect(packageJson.dependencies.zod).toBe("^4.6.5");
    expect(packageJson.peerDependencies.zod).toBeUndefined();
    expect(packageJson.files).toEqual([
      "bundled-types/omnyo-plugin-sdk*.d.ts",
      "dist",
      "README.md",
    ]);
    expect(Object.keys(packageJson.exports)).toEqual([
      ".",
      "./provider-usage",
      "./workflow-model",
      "./provider-bridge",
      "./provider-bridge/testing",
      "./provider-bridge/acp-next",
      "./environment-provider",
      "./machine-provider",
      "./app",
      "./host",
      "./internal/composer-customization-validation",
      "./internal/composer-handle",
      "./internal/composer-view",
      "./internal/file-navigation-validation",
      "./internal/host-policy",
      "./internal/mcp-elicitation",
      "./internal/plugin-app-collector",
      "./testing",
      "./testing/app",
      "./testing/host",
      "./internal/plugin-resource",
    ]);

    for (const entry of Object.values(packageJson.exports)) {
      expect(entry.import).toMatch(/^\.\/dist\/.*\.js$/u);
      expect(entry.default).toBe(entry.import);
      expect(entry.types).toMatch(/^\.\/bundled-types\/.*\.d\.ts$/u);
      await expect(
        access(new URL(entry.types.slice(2), packageRoot)),
      ).resolves.toBeUndefined();
      expect(entry.source).toMatch(/^\.\/src\//u);
    }
  });

  it("exposes the existing V1 manifest boundary through the root SDK", () => {
    expect(Reflect.get(sdk, "experimental_pluginPackageJsonSchemaV1")).toBe(
      pluginPackageJsonSchema,
    );
  });
});
