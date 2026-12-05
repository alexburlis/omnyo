import { createFileRoute } from "@tanstack/react-router";

import { getPublicMacDownload } from "../landing/mac-download";
import {
  MACOS_DOWNLOAD_URL,
  type PublicMacDownload,
  REPO_URL,
  SITE_URL,
  unfurlMeta,
} from "../landing/site";
import {
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  QUESTIONS,
  SHARE_IMAGE,
} from "../launch/content";
import LaunchPage from "../launch/page";

const structuredData = (macDownload?: PublicMacDownload | null) =>
  JSON.stringify([
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "Omnyo",
      url: `${SITE_URL}/`,
      description: PAGE_DESCRIPTION,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "macOS",
      downloadUrl: macDownload?.url ?? MACOS_DOWNLOAD_URL,
      ...(macDownload ? { softwareVersion: macDownload.version } : {}),
      license: "https://opensource.org/licenses/MIT",
      sameAs: [REPO_URL],
      publisher: { "@id": `${SITE_URL}/#organization` },
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "Omnyo",
      url: `${SITE_URL}/`,
      logo: `${SITE_URL}/logo.png`,
      sameAs: [REPO_URL],
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: QUESTIONS.map((entry) => ({
        "@type": "Question",
        name: entry.question,
        acceptedAnswer: { "@type": "Answer", text: entry.answer },
      })),
    },
  ]).replace(/</g, "\\u003c");

export const Route = createFileRoute("/")({
  loader: () => getPublicMacDownload(),
  head: ({ loaderData }) => ({
    meta: [
      { title: PAGE_TITLE },
      { name: "description", content: PAGE_DESCRIPTION },
      ...unfurlMeta(PAGE_TITLE, PAGE_DESCRIPTION, "/", SHARE_IMAGE),
    ],
    scripts: [
      { type: "application/ld+json", children: structuredData(loaderData) },
    ],
  }),
  component: LandingRoute,
});

function LandingRoute() {
  return <LaunchPage macDownload={Route.useLoaderData()} />;
}
