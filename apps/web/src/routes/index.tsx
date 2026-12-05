import { createFileRoute } from "@tanstack/react-router";

import { QUESTIONS } from "../home/content";
import LandingPage from "../home/page";
import { getPublicMacDownload } from "../landing/mac-download";
import { pageMeta } from "../landing/page-head";
import {
  MACOS_DOWNLOAD_URL,
  type PublicMacDownload,
  REPO_URL,
  SITE_URL,
} from "../landing/site";

const PAGE_TITLE = "Omnyo: run Claude Code and Codex side by side";

const PAGE_DESCRIPTION =
  "Omnyo is a free app that runs Claude Code and Codex side by side on your own machines. See which agent needs you, check its work and steer it from your phone.";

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
    meta: pageMeta(PAGE_TITLE, PAGE_DESCRIPTION, "/"),
    scripts: [
      { type: "application/ld+json", children: structuredData(loaderData) },
    ],
  }),
  component: LandingRoute,
});

function LandingRoute() {
  return <LandingPage macDownload={Route.useLoaderData()} />;
}
