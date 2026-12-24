import { execFileSync } from "node:child_process";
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
  [
    /(?<![\w-])-?(?:p[trblxyse]?|m[trblxyse]?|gap(?:-[xy])?|inset(?:-[xy])?|top|left|right|bottom)-\[\d+(?:\.\d+)?(?:px|rem)\]/g,
    "a spacing step",
  ],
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

it("keeps spacing, placement, timing overrides and switch semantics in shared UI", () => {
  const sources = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps/app/src",
      "packages/shared-ui/src",
      "packages/thread-view/src",
      "plugins",
      "standalone-plugins",
    ],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  ).split("\0");

  const inline =
    /\b(?:sideOffset|alignOffset|collisionPadding|openDelay|closeDelay|delayDuration|skipDelayDuration)\s*=\s*\{\s*-?\d+(?:\.\d+)?\s*\}/g;

  expect(
    sources
      .filter(
        (file) =>
          /\.(?:tsx|css)$/.test(file) &&
          !/\.(?:test|stories|spec)\./.test(file),
      )
      .flatMap((file) => {
        const text = readFileSync(join(repoRoot, file), "utf8");

        if (file.endsWith(".css")) {
          const literal =
            /^\s*(?:(?:row-|column-)?gap|(?:padding|margin)(?:-[a-z-]+)?):\s*((?:-?\d+px|0|auto)(?:[ \t]+(?:-?\d+px|0|auto))*)\s*;/gm;

          return Array.from(text.matchAll(literal))
            .filter((m) => m[1]?.includes("px"))
            .map((m) => file + " use --spacing for " + m[0].trim());
        }

        if (
          !file.endsWith("/ui/switch.tsx") &&
          /<\w+[^<>]*\srole=["']switch["']/.test(text)
        )
          return [file + " use Switch or Switch asChild"];

        return Array.from(
          text.matchAll(inline),
          (match) => file + " " + match[0],
        );
      }),
  ).toEqual([]);
});
