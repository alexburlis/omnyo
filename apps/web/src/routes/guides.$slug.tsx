import { createFileRoute, notFound } from "@tanstack/react-router";

import exploreCss from "../explore/explore.css?url";
import { getStaticExploreRelated } from "../explore/related-links";
import { getBundledGuide } from "../guides/guide-bundle";
import { GuidePage } from "../guides/guide-page";
import { loadGuideBundle } from "../guides/load-guide-bundle";

export const Route = createFileRoute("/guides/$slug")({
  staticData: { ownsCanonical: true },
  loader: async ({ params }) => {
    const bundle = await loadGuideBundle();
    const guide = bundle.getBundledGuide(params.slug);

    if (!guide) throw notFound();

    const related = getStaticExploreRelated("guide", guide.slug);

    return { slug: guide.slug, head: bundle.guideHead(guide), related };
  },
  head: ({ loaderData }) =>
    loaderData
      ? {
          ...loaderData.head,
          links: [
            ...loaderData.head.links,
            ...(loaderData.related.length
              ? [{ rel: "stylesheet", href: exploreCss }]
              : []),
          ],
        }
      : { meta: [{ title: "Omnyo" }] },
  component: GuidesRoute,
});

function GuidesRoute() {
  const { slug, related } = Route.useLoaderData();
  const guide = getBundledGuide(slug);

  if (!guide) throw notFound();

  return <GuidePage guide={guide} related={related} />;
}
