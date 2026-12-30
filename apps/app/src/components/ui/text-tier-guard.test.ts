// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "theme.css"), "utf8");

const repoRoot = resolve(__dirname, "../../../../..");

function cssEscapeClass(ident: string): string {
  let out = "";

  for (let i = 0; i < ident.length; i += 1) {
    const ch = ident[i]!;
    const code = ident.charCodeAt(i);

    if (/[a-zA-Z0-9_-]/.test(ch)) {
      if (i === 0 && /[0-9]/.test(ch)) out += `\\3${ch} `;
      else out += ch;
    } else if (code >= 0x80) {
      out += ch;
    } else {
      out += `\\${ch}`;
    }
  }

  return out;
}

const guards = [
  ...css.matchAll(
    /((?::where\([^;{}]+\)\s*,?\s*)+)\{\s*--muted-foreground:\s*var\(--muted-foreground-on-fill\);\s*--subtle-foreground:\s*var\(--(subtle|muted)-foreground-on-fill\);\s*\}/g,
  ),
];

const normal = guards
  .find((match) => match[2] === "subtle")?.[1]
  ?.replace(/\s+/g, " ");

const strong = guards
  .find((match) => match[2] === "muted")?.[1]
  ?.replace(/\s+/g, " ");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasClassSelector(
  selectorList: string | undefined,
  utility: string,
): boolean {
  if (!selectorList) return false;
  const needle = `.${cssEscapeClass(utility)}`;

  const pattern = new RegExp(
    `(?:^|[\\s(>~.])${escapeRegExp(needle)}(?=[\\s):\\[,]|$)`,
  );

  return pattern.test(selectorList);
}

function matches(
  classes: string,
  attributes: Record<string, string> = {},
  stronger = false,
): boolean {
  const element = document.createElement("div");
  element.className = classes;

  for (const [key, value] of Object.entries(attributes))
    element.setAttribute(key, value);
  const selector = stronger ? strong : normal;

  if (!selector) throw new Error("Missing zero-specificity text guard");

  return element.matches(selector);
}

describe("text tiers on filled surfaces", () => {
  it("avoids linear-scan [class~=] attribute selectors in text-tier guards", () => {
    expect(css).not.toContain("[class~=");
    expect(guards.length).toBeGreaterThanOrEqual(2);
  });
  it("matches whole resting utility tokens and opacity forms, leaving a ghost label widened", () => {
    expect(matches("bg-muted")).toBe(true);
    expect(matches("bg-foreground/15")).toBe(true);
    expect(matches("bg-muted-foreground")).toBe(false);
    expect(matches("bg-muted-foreground/15")).toBe(false);
    expect(matches("hover:bg-muted")).toBe(false);
    expect(matches("", { "data-on-fill": "" })).toBe(true);
    expect(matches("omnyo-sidebar-selected-row")).toBe(true);
    expect(matches("omnyo-glass-popover")).toBe(true);
  });
  it("applies pressed and open fills only while their corresponding state is true", () => {
    expect(matches("aria-pressed:bg-state-active")).toBe(false);
    expect(
      matches("aria-pressed:bg-state-active", { "aria-pressed": "true" }),
    ).toBe(true);
    expect(
      matches("data-[state=open]:bg-muted", { "data-state": "closed" }),
    ).toBe(false);
    expect(
      matches("data-[state=open]:bg-muted", { "data-state": "open" }),
    ).toBe(true);
    expect(matches("bg-state-active", {}, true)).toBe(true);
    expect(matches("bg-surface-selected", {}, true)).toBe(true);
    expect(matches("aria-pressed:bg-state-active", {}, true)).toBe(false);
    expect(
      matches("aria-pressed:bg-state-active", { "aria-pressed": "true" }, true),
    ).toBe(true);
  });
  it("keeps each committed shared tint utility represented in the guard", () => {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "apps/app/src",
        "packages/shared-ui/src",
        "plugins",
        "standalone-plugins",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter(
        (path) =>
          /\.(?:tsx?|css)$/.test(path) &&
          !/\.(?:test|stories|spec)\./.test(path),
      );

    const omitted = new Set<string>();

    for (const file of files) {
      if (!existsSync(resolve(repoRoot, file))) continue;
      const source = readFileSync(resolve(repoRoot, file), "utf8");

      const utilities = source.matchAll(
        /(?<![\w-])bg-(?:\(--[\w-]+\)|[\w-]+)(?:\/(?:\d+(?:\.\d+)?|\[[^\]\s]+\]))?/g,
      );

      for (const [utility] of utilities) {
        const opacity =
          utility.includes("/") &&
          !/^bg-(?:[a-z-]+-foreground|[a-z-]+-text)/.test(utility);

        const tint =
          /^(?:bg-(?:muted|secondary|accent|sidebar|sidebar-accent|state-hover|surface-[\w-]+)|bg-\(--(?:material-raised|state-hover)\))$/.test(
            utility,
          ) || opacity;

        if (
          tint &&
          !hasClassSelector(normal, utility) &&
          !hasClassSelector(strong, utility)
        )
          omitted.add(`${file}: ${utility}`);
      }
    }

    expect([...omitted].sort()).toEqual([]);
  });
  it("keeps every state variant used by a committed tint represented", () => {
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "apps/app/src",
        "packages/shared-ui/src",
        "plugins",
        "standalone-plugins",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter(
        (path) =>
          /\.tsx?$/.test(path) &&
          !/\.(?:test|stories|spec)\./.test(path) &&
          existsSync(resolve(repoRoot, path)),
      );

    const omitted = new Set<string>();
    let checked = 0;

    for (const file of files) {
      const source = readFileSync(resolve(repoRoot, file), "utf8");

      for (const match of source.matchAll(
        /([^\s"'`{}]+):bg-((?:\(--[\w-]+\)|[\w-]+)(?:\/[\d.]+)?)/g,
      )) {
        const [utility, prefix, fill] = match;

        if (
          !/^(?:muted|secondary|accent|sidebar|sidebar-accent|state-hover|state-active|surface-[\w-]+|\(--(?:material-raised|state-hover|state-active)\))$/.test(
            fill,
          ) &&
          !(fill.includes("/") && !/(foreground|text)/.test(fill))
        )
          continue;

        if (/(?:^|:)(?:before|after|selection|file)$/.test(prefix)) continue;
        checked += 1;

        if (
          hasClassSelector(normal, utility) ||
          hasClassSelector(strong, utility)
        )
          continue;

        const lastState = prefix.match(
          /(?:^|:)(hover|focus|focus-visible|focus-within|active|disabled|open|data-dragging|aria-pressed|aria-expanded|aria-\[[^\]]+\]|data-\[[^\]]+\])$/,
        )?.[1];

        if (lastState && normal?.includes(`[class*="${lastState}:bg-"]`))
          continue;
        omitted.add(`${file}: ${utility}`);
      }
    }

    expect(checked).toBeGreaterThan(40);
    expect([...omitted].sort()).toEqual([]);
  });
  it("keeps explicit on-fill roles in every CSS-owned plugin surface family", () => {
    for (const file of [
      "standalone-plugins/state-machines/app.css",
      "standalone-plugins/workdesk/app.css",
      "standalone-plugins/canvas/app.css",
      "standalone-plugins/canvas/project.css",
      "standalone-plugins/chat-groups/app.css",
      "standalone-plugins/chat-topics/app.css",
      "plugins/storage-retention/src/worktrees/style.css",
    ]) {
      expect(readFileSync(resolve(repoRoot, file), "utf8"), file).toContain(
        "--muted-foreground-on-fill",
      );
    }
  });
});
