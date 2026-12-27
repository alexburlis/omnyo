import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { plainSurfaceCopy } from "omnyo-plugin-plugin-api-docs/surface-copy";
import { SURFACE_GROUPS } from "omnyo-plugin-plugin-api-docs/surfaces";
import { pluginDocAreaForSlide, pluginDocPath } from "../docs/docs-areas";
import { PluginSurfaceIndex } from "./plugin-surface-index";

function groupHref(groupId: string): string {
  const area = pluginDocAreaForSlide(groupId);

  if (!area) throw new Error(`No docs page for plugin area ${groupId}`);

  return pluginDocPath(area);
}

const pluginsDir = new URL("../../../../plugins/", import.meta.url);

const guideSourceDir = new URL("plugin-api-docs/src/", pluginsDir);

const webTheme = readFileSync(
  new URL("../components/ui/theme.css", import.meta.url),
  "utf8",
);

const TAILWIND_COLORS = /^(?:black|white|transparent|current|inherit)$/u;

const NON_COLOR_SUFFIXES =
  /^(?:[trblxyse](?:-\d+)?|[xy]|\d.*|none|inset|offset-\d+|solid|dashed|dotted|left|center|right|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty|xs|sm|base|lg|[2-9]?xl|mode-(?:none|forwards|backwards|both))$/u;

const TAILWIND_SHADOWS = /^(?:2xs|xs|sm|md|lg|xl|2xl|none|inner)$/u;

const TEXT_SIZE = /^(?:\d*xs|sm|base|lg|\d*xl)$/u;

const TAILWIND_TEXT_SIZES = /^(?:xs|sm|base|lg|[2-9]?xl)$/u;

function guideSource(): string {
  return readdirSync(guideSourceDir, { recursive: true })
    .map(String)
    .filter((file) => /\.tsx?$/u.test(file))
    .map((file) => readFileSync(new URL(file, guideSourceDir), "utf8"))
    .join("\n");
}

function definedTokens(namespace: string): Set<string> {
  const pattern = new RegExp(`--${namespace}-([a-z0-9-]+):`, "gu");

  return new Set(
    Array.from(webTheme.matchAll(pattern), (match) => match[1] ?? ""),
  );
}

function utilitySuffixes(source: string, prefixes: string): Set<string> {
  const pattern = new RegExp(
    `(?<![\\w-])(?:[a-z0-9@&_\\[\\]-]+:)*(?:${prefixes})-([a-z0-9][a-z0-9-]*)(?:/[\\d.]+)?(?![\\w-])`,
    "gu",
  );

  return new Set(
    Array.from(source.matchAll(pattern), (match) => match[1] ?? ""),
  );
}

function unknownColors(source: string, colors: Set<string>) {
  return [
    ...utilitySuffixes(
      source,
      "bg|text|border-[trblxyse]|border|ring|fill|stroke|outline|divide|from|via|to|decoration|placeholder|caret|accent",
    ),
  ].filter(
    (suffix) =>
      !colors.has(suffix) &&
      !TAILWIND_COLORS.test(suffix) &&
      !NON_COLOR_SUFFIXES.test(suffix),
  );
}

describe("Plugin Guide on the web", () => {
  it("reports an undefined color even when other utilities are valid", () => {
    expect(
      unknownColors(
        "bg-file-accent hover:text-missing-token",
        definedTokens("color"),
      ),
    ).toEqual(["missing-token"]);
  });

  it("defines every theme color, shadow and text size the Guide uses", () => {
    const source = guideSource();
    const colors = definedTokens("color");
    const shadows = definedTokens("shadow");
    const textSizes = definedTokens("text");

    expect(utilitySuffixes(source, "bg")).toContain("file-accent");
    expect(utilitySuffixes(source, "text")).toContain("background");

    const missingColors = unknownColors(source, colors);

    const missingShadows = [...utilitySuffixes(source, "shadow")].filter(
      (suffix) => !shadows.has(suffix) && !TAILWIND_SHADOWS.test(suffix),
    );

    const missingTextSizes = [...utilitySuffixes(source, "text")].filter(
      (suffix) =>
        TEXT_SIZE.test(suffix) &&
        !textSizes.has(suffix) &&
        !TAILWIND_TEXT_SIZES.test(suffix),
    );

    expect({ missingColors, missingShadows, missingTextSizes }).toEqual({
      missingColors: [],
      missingShadows: [],
      missingTextSizes: [],
    });
  });

  it("gives every bundled plugin a unique display name", () => {
    const names = readdirSync(pluginsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => new URL(`${entry.name}/package.json`, pluginsDir))
      .filter((manifestUrl) => existsSync(manifestUrl))
      .flatMap((manifestUrl) => {
        const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as {
          omnyo?: { name?: string };
        };

        return manifest.omnyo?.name ? [manifest.omnyo.name] : [];
      });

    const duplicates = names.filter(
      (name, index) => names.indexOf(name) !== index,
    );

    expect(names).toContain("Tasks");
    expect(duplicates).toEqual([]);
  });

  it("lists every slide and surface in the visible surface index", () => {
    const html = renderToStaticMarkup(createElement(PluginSurfaceIndex));

    const escape = (text: string) =>
      text
        .replace(/&/gu, "&amp;")
        .replace(/</gu, "&lt;")
        .replace(/>/gu, "&gt;")
        .replace(/"/gu, "&quot;")
        .replace(/'/gu, "&#x27;");

    const surfaces = SURFACE_GROUPS.flatMap((group) => group.surfaces);

    const missing = [
      ...SURFACE_GROUPS.map(
        (group) => `href="${groupHref(group.id)}">${escape(group.title)}</a>`,
      ),
      ...surfaces.map(
        (surface) =>
          `<span class="surface-index-name">${escape(surface.title)}</span>`,
      ),
    ].filter((fragment) => !html.includes(fragment));

    expect(missing).toEqual([]);
    expect(html).not.toMatch(
      /`|\]\(|\{experimental\}|With this, a plugin can/u,
    );
    expect(html).not.toContain("sr-only");
  });

  it.each([
    ["Run `omnyo <name>` from a shell.", "Run omnyo <name> from a shell."],
    [
      "Open it from a [side-panel tab](thread-panel).",
      "Open it from a side-panel tab.",
    ],
    ["Add a banner. {experimental}", "Add a banner."],
  ])("turns surface copy %j into plain text", (copy, plain) => {
    expect(plainSurfaceCopy(copy)).toBe(plain);
  });
});
