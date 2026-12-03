import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BENTO_ORDER } from "../../home/content";
import { getFeatureMeta } from "../features";
import { FeatureFrame } from "../feature-frame";
import { HomeFeatureVisual } from "./home-visuals";
import { FeatureVisual } from ".";

const VISUALS_DIR = dirname(fileURLToPath(import.meta.url));

function importedCssFiles(filename: string): string[] {
  const source = readFileSync(resolve(VISUALS_DIR, filename), "utf8");

  return [...source.matchAll(/@import\s+"\.\/([^"]+\.css)"/g)].map(
    (match) => match[1] ?? "",
  );
}

describe("streamed feature artwork", () => {
  it("renders the illustration and its accessible label in server HTML", async () => {
    const stream = await renderToReadableStream(<FeatureVisual id="usage" />);
    const html = await new Response(stream).text();

    expect(html).toContain('class="fv-box" role="img"');
    expect(html).toContain('aria-label="The Account usage popover');
    expect(html).toContain('class="fv fv-usage"');
    expect(html).toContain("Account usage");
  });

  it("keeps the terminal hero interactive while ordinary frames use its artwork", async () => {
    const stream = await renderToReadableStream(
      <>
        <FeatureFrame id="terminal" className="fx-top-frame" interactive />
        <FeatureFrame id="terminal" />
      </>,
    );

    const html = await new Response(stream).text();

    expect(html).toContain('<div class="fx-top-frame">');
    expect(html).toContain("<form");
    expect(html).toContain('class="fx-frame"');
    expect(html).toContain('class="fv-box" role="img"');
  });

  it("renders every home Bento visual via HomeFeatureVisual with identical label", async () => {
    const ids = [
      "terminal",
      ...BENTO_ORDER.map((slug) => {
        const meta = getFeatureMeta(slug);

        expect(meta, slug).toBeDefined();

        return meta!.visual;
      }),
    ];

    for (const id of ids) {
      const [homeStream, fullStream] = await Promise.all([
        renderToReadableStream(<HomeFeatureVisual id={id} />),
        renderToReadableStream(<FeatureVisual id={id} />),
      ]);

      const [homeHtml, fullHtml] = await Promise.all([
        new Response(homeStream).text(),
        new Response(fullStream).text(),
      ]);

      expect(homeHtml, id).toBe(fullHtml);
    }
  });

  it("covers every visual CSS sheet across home-base.css and styles.css without duplicates", () => {
    const diskCss = readdirSync(VISUALS_DIR)
      .filter(
        (file) =>
          file.endsWith(".css") &&
          file !== "home-base.css" &&
          file !== "home-styles.css" &&
          file !== "styles.css",
      )
      .sort();

    const homeBaseImports = importedCssFiles("home-base.css");
    const homeStyleImports = importedCssFiles("home-styles.css");
    const stylesImports = importedCssFiles("styles.css");

    expect(homeStyleImports).toEqual(["home-base.css", "kit.css"]);
    expect(stylesImports[0]).toBe("home-base.css");
    expect(stylesImports.at(-1)).toBe("kit.css");

    const combined = [
      ...homeBaseImports,
      ...stylesImports.filter(
        (file) => file !== "home-base.css" && file !== "kit.css",
      ),
      "kit.css",
    ];

    expect(new Set(combined).size).toBe(combined.length);
    expect([...combined].sort()).toEqual(diskCss);
  });
});
