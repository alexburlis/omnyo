import blogCss from "../blog/blog.css?url";
import compareCss from "../compare/compare.css?url";
import { canonicalPath } from "../landing/content-links";
import { pageMeta, siteHeadLinks } from "../landing/page-head";
import { SITE_URL } from "../landing/site";
import { faqJsonLd } from "./guide-prose";
import type { Guide } from "./guide-types";
import guidesCss from "./guides.css?url";

/** Build route `<head>` metadata, stylesheets, and FAQ JSON-LD for a guide page. */
export function guideHead(guide: Guide) {
  return {
    meta: pageMeta(
      `${guide.title} — Omnyo`,
      guide.description,
      `/guides/${guide.slug}`,
    ),
    links: [
      {
        rel: "canonical",
        href: `${SITE_URL}${canonicalPath(`/guides/${guide.slug}`)}`,
      },
      ...siteHeadLinks(blogCss, compareCss, guidesCss),
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: faqJsonLd([...guide.troubleshooting, ...guide.faq]),
      },
    ],
  };
}
