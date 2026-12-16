import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CATALOG,
  CATALOG_EXCLUSIONS,
  importsFor,
} from "../../../.ladle/catalog/manifest";

const uiRoot = dirname(fileURLToPath(import.meta.url));

const catalogRoot = join(uiRoot, "../../../.ladle/catalog");

const packagesRoot = join(uiRoot, "../../../../../packages");

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(packagesRoot, path), "utf8")) as T;
}

const appModules = Object.keys(
  readJson<{ exports: Record<string, unknown> }>("shared-ui/package.json")
    .exports,
).map((name) => name.replace(/^\.\//, ""));

const registryModules = readJson<{ uiItems: string[] }>(
  "plugin-registry/registry.json",
).uiItems;

/** Every path a plugin can import once it has installed the registry. */
const pluginImports = new Set(
  readdirSync(join(packagesRoot, "plugin-registry/r"))
    .flatMap(
      (name) =>
        readJson<{ files?: { path: string; target?: string }[] }>(
          `plugin-registry/r/${name}`,
        ).files ?? [],
    )
    .map(({ path, target }) => `@/${(target ?? path).replace(/\.tsx?$/, "")}`),
);

function kebab(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, "$1-$2")
    .trim()
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
}

/** The ids Ladle gives the stories in one file. */
function storyIds(source: string): string[] {
  const title = /title:\s*"([^"]+)"/.exec(source)?.[1];

  if (title === undefined) return [];
  const prefix = title.split("/").map(kebab).join("--");

  return Array.from(
    source.matchAll(/^export (?:function|const) (\w+)/gm),
    (match) => `${prefix}--${kebab(match[1] ?? "")}`,
  );
}

const pages = [uiRoot, catalogRoot].flatMap((root) =>
  readdirSync(root)
    .filter((name) => name.endsWith(".stories.tsx"))
    .map((name) => readFileSync(join(root, name), "utf8")),
);

function pageFor(story: string): string | undefined {
  return pages.find((source) => storyIds(source).includes(story));
}

describe("component catalog", () => {
  it("has a page or a reason for every shared module", () => {
    const covered = new Set([
      ...CATALOG.flatMap((entry) => entry.modules),
      ...Object.keys(CATALOG_EXCLUSIONS),
    ]);

    const published = new Set([...appModules, ...registryModules]);

    expect([...published].filter((module) => !covered.has(module))).toEqual([]);
    expect([...covered].filter((module) => !published.has(module))).toEqual([]);
  });

  it("names each module once", () => {
    const modules = CATALOG.flatMap((entry) => entry.modules);

    expect(
      modules.filter(
        (module, index) =>
          modules.indexOf(module) !== index || module in CATALOG_EXCLUSIONS,
      ),
    ).toEqual([]);
  });

  it("links every entry to a page that shows it", () => {
    expect(
      CATALOG.filter(
        ({ id, story }) =>
          pageFor(story)?.includes(`<CatalogPage id="${id}"`) !== true,
      ).map(({ story }) => story),
    ).toEqual([]);
  });

  it("gives every component and pattern an example to copy", () => {
    expect(
      CATALOG.filter(
        ({ family, story }) =>
          family !== "Foundation" &&
          pageFor(story)?.includes("<Example") !== true,
      ).map(({ id }) => id),
    ).toEqual([]);
  });

  it("keeps examples to imports that the app and a plugin both have", () => {
    const examplesRoot = join(catalogRoot, "examples");

    const importsOf = (source: string) =>
      Array.from(
        source.matchAll(/from "([^"]+)"/g),
        (match) => match[1] ?? "",
      ).filter((specifier) => specifier !== "react");

    const missing = readdirSync(examplesRoot).flatMap((name) => {
      const source = readFileSync(join(examplesRoot, name), "utf8");

      return [
        ...importsOf(source).filter(
          (specifier) =>
            !appModules.includes(specifier.replace("@omnyo/shared-ui/", "")),
        ),
        ...importsOf(importsFor(source, "plugin")).filter(
          (specifier) => !pluginImports.has(specifier),
        ),
      ].map((specifier) => `${name}: ${specifier}`);
    });

    expect(missing).toEqual([]);
  });
});
