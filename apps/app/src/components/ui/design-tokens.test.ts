import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

/** The code other people copy. App screens are checked when they are migrated. */
const COPIED_SOURCES = [
  "packages/shared-ui/src",
  "apps/app/.ladle/catalog/examples",
];

const LITERALS: readonly [RegExp, string][] = [
  [/rounded(?:-[a-z]{1,2})?-\[(?:4|6|8|10|12|16)px\]/g, "a rounded-* step"],
  [/(?<![\w-])text-\[(?:10|11|12|13|15|17)px\]/g, "a text-* size"],
  [/focus-visible:ring-(?:\d|ring)\b/g, "a class from focus-ring"],
];

function tokenLiterals(source: string): string[] {
  return LITERALS.flatMap(([pattern, replacement]) =>
    Array.from(
      source.matchAll(pattern),
      (match) =>
        `${source.slice(0, match.index).split("\n").length} ${match[0]}: use ${replacement}`,
    ),
  );
}

it("builds shared components and examples from design tokens", () => {
  expect(
    COPIED_SOURCES.flatMap((root) =>
      readdirSync(join(repoRoot, root), { recursive: true, encoding: "utf8" })
        .filter((name) => /\.tsx?$/.test(name))
        .flatMap((name) => {
          const path = join(repoRoot, root, name);

          return tokenLiterals(readFileSync(path, "utf8")).map(
            (problem) => `${relative(repoRoot, path)}:${problem}`,
          );
        }),
    ),
  ).toEqual([]);
});

it("finds a literal that has a token", () => {
  expect(
    tokenLiterals(
      'cn("rounded-[10px]",\n"text-[11px] focus-visible:ring-1 rounded-[3px] text-[42px]")',
    ),
  ).toEqual([
    "1 rounded-[10px]: use a rounded-* step",
    "2 text-[11px]: use a text-* size",
    "2 focus-visible:ring-1: use a class from focus-ring",
  ]);
});
