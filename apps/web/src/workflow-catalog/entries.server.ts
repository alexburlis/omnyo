import {
  sentryAutoSolveRelease,
  sentryAutoSolveWorkflow,
  weeklyContentFeedRelease,
  weeklyContentFeedWorkflow,
} from "@omnyo/domain/workflow-catalog-release";
import { MACOS_DOWNLOAD_URL } from "../landing/site";
import { createWorkflowCatalog, type CatalogEntry } from "./catalog.server";
import { sentryAutoSolvePreview } from "./sentry-auto-solve-preview";
import sentryAutoSolvePreviewImage from "./sentry-auto-solve-preview.png?inline";
import { weeklyContentFeedPreview } from "./weekly-content-feed-preview";
import previewImage from "./weekly-content-feed-preview.png?inline";

const defaultDailyLimit: unknown = JSON.parse(sentryAutoSolveWorkflow)
  ?.initialContext?.dailyLimit;

if (
  typeof defaultDailyLimit !== "number" ||
  !Number.isInteger(defaultDailyLimit) ||
  defaultDailyLimit < 1
) {
  throw new Error("Missing Sentry Auto-Solve daily limit");
}

export const workflowEntries: readonly CatalogEntry[] = [
  {
    state: "published",
    position: 0,
    listing: {
      slug: "weekly-content-feed",
      title: "Weekly Content Feed",
      description:
        "Turn your product notes into a week of reviewed drafts. Guide topic selection with keywords you’ve already saved in OpenSEO.",
      category: "Content",
      cadence: "Weekly",
      outputSummary:
        "Seven reviewed Markdown drafts and a seven-day delivery calendar",
      compatibility: {
        platform: "Apple silicon Mac",
        minimumVersion: "1.0.143",
      },
      installerPath: "/downloads/Omnyo-Weekly-Content-Feed-Setup.zip",
      preview: weeklyContentFeedPreview,
      openGraph: {
        width: 1200,
        height: 630,
        alt: "Weekly Content Feed example: seven draft topics and a review pass for fictional Mosslight Workshop.",
      },
    },
    releases: [
      {
        state: "current",
        summary: weeklyContentFeedRelease,
        canonical: weeklyContentFeedWorkflow,
      },
    ],
    previewPng: previewImage.slice("data:image/png;base64,".length),
  },
  {
    state: "published",
    position: 1,
    listing: {
      slug: "sentry-auto-solve",
      title: "Sentry Auto-Solve",
      description:
        "Poll Sentry every 10 minutes or wake on a signed webhook, replicate the bug first, fix and independently review it, deliver a local commit, PR, or auto-merged PR, and update Sentry.",
      category: "Engineering",
      cadence: "Every 10 min + webhook",
      outputSummary:
        "Replicated fix, independent review, configurable PR or auto-merge, and Sentry issue triage",
      workflowKind: "state-machine",
      stateMachineTemplate: "sentry-auto-solve",
      defaultDailyLimit,
      compatibility: {
        platform: "Omnyo for Mac",
        minimumVersion: "0.46.24",
      },
      installerPath: MACOS_DOWNLOAD_URL,
      preview: sentryAutoSolvePreview,
      openGraph: {
        width: 1200,
        height: 630,
        alt: "Sentry Auto-Solve state machine workflow: poll or webhook, replicate, solve, review, deliver PR or auto-merge, triage, and cleanup.",
      },
    },
    releases: [
      {
        state: "current",
        summary: sentryAutoSolveRelease,
        canonical: sentryAutoSolveWorkflow,
      },
    ],
    previewPng: sentryAutoSolvePreviewImage.slice(
      "data:image/png;base64,".length,
    ),
  },
];

export const workflowCatalog = createWorkflowCatalog(workflowEntries);
