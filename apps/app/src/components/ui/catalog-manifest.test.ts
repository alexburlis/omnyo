import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CATALOG, CATALOG_EXCLUSIONS } from "../../../.ladle/catalog/manifest";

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

/** What a plugin can import: the listed modules and everything they pull in. */
const pluginModules = new Set(
  readdirSync(join(packagesRoot, "plugin-registry/r")).map((name) =>
    name.replace(/\.json$/, ""),
  ),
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
    const shared = new Set(
      appModules.filter((module) =>
        pluginModules.has(module.slice(module.lastIndexOf("/") + 1)),
      ),
    );

    const examplesRoot = join(catalogRoot, "examples");

    expect(
      readdirSync(examplesRoot).flatMap((name) =>
        Array.from(
          readFileSync(join(examplesRoot, name), "utf8").matchAll(
            /from "([^"]+)"/g,
          ),
          (match) => match[1] ?? "",
        )
          .filter(
            (specifier) =>
              specifier !== "react" &&
              !shared.has(specifier.replace("@omnyo/shared-ui/", "")),
          )
          .map((specifier) => `${name}: ${specifier}`),
      ),
    ).toEqual([]);
  });
});
