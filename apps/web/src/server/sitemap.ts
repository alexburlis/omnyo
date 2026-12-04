import {
  comparisonMetas,
  comparisonPath,
  comparisonPaths,
} from "../compare/comparisons.js";
import { featureMetas, featurePaths } from "../features/features.js";
import { exploreCatalog } from "../explore/entries.server.js";
import { marketplaceConnectors } from "../explore/marketplace.server.js";
import { publicSkills } from "../explore/public-skill-catalog.server.js";
import { marketplacePaths } from "../explore/marketplace.js";
import { docsPaths } from "../docs/docs-areas.js";
import { contentPaths } from "../landing/content-links.js";
import { workflowCatalog } from "../workflow-catalog/entries.server.js";

export const sitemapPaths = () => [
  ...new Set([
    ...Object.values(marketplacePaths),
    ...featurePaths(),
    ...comparisonPaths(),
    ...contentPaths(),
    ...workflowCatalog.sitemapPaths,
    ...exploreCatalog.sitemapPaths,
    ...marketplaceConnectors.map(({ detailPath }) => detailPath),
    ...publicSkills
      .filter((skill) => skill.source === "omnyo")
      .map((skill) => skill.detailPath),
  ]),
];

/**
 * Real last-changed dates by path. Only pages that record a date get one:
 * comparisons carry the date their facts were checked, and feature pages
 * carry an optional updatedOn date.
 */
export const sitemapLastModified = (): ReadonlyMap<string, string> =>
  new Map([
    ...comparisonMetas().map(
      (meta) => [comparisonPath(meta.slug), meta.checkedOn] as const,
    ),
    ...featureMetas().flatMap((meta) =>
      meta.updatedOn
        ? [[`/features/${meta.slug}`, meta.updatedOn] as const]
        : [],
    ),
  ]);

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}

export function sitemapXml(
  origin: string,
  contentPaths: readonly string[],
  lastModified: ReadonlyMap<string, string> = new Map(),
): string {
  const paths = [
    "/",
    ...docsPaths,
    "/privacy",
    "/cookies",
    "/terms",
    "/imprint",
    "/abuse",
    ...contentPaths,
  ];

  const urls = paths
    .map((path) => {
      const lastmod = lastModified.get(path);

      return `  <url><loc>${escapeXml(`${origin}${path}`)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ""}</url>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
