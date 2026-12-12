import { z } from "zod";
import { useEffect, useMemo, useState } from "react";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { useItems, useStatus, useViewer } from "./data.js";
import { itemKey, triage } from "./launchpad.js";
import type { Item } from "./app-logic.js";

const dismissedSchema = z.array(z.string());

const dismissalKey = (item: Item) => JSON.stringify([itemKey(item), item.updatedAt]);

const storagePrefix = "workspace-github:needs-you:dismissed:";

const EMPTY_ITEMS: readonly ExperimentalNeedsYouItem[] = [];

function readDismissed(viewer: string): string[] {
  const raw = window.localStorage.getItem(storagePrefix + viewer.toLowerCase());

  return raw === null ? [] : dismissedSchema.parse(JSON.parse(raw));
}

export function useGithubNeedsYouItems({
  includeArchivedReviewClaims = false,
}: { includeArchivedReviewClaims?: boolean } = {}): readonly ExperimentalNeedsYouItem[] {
  const navigate = experimental_useAppNavigate();
  const { items, error } = useItems();
  const { login: viewer, failed: viewerUnavailable } = useViewer();
  const { status, error: statusError } = useStatus();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (viewerUnavailable) {
      console.warn(
        "[plugin:workspace-github] needsYou:review-requests unavailable: GitHub owner identity lookup failed",
      );
    }
  }, [viewerUnavailable]);

  const available = !error && !viewerUnavailable && !statusError;

  const dismissed = useMemo(() => {
    void revision;

    return available && viewer ? readDismissed(viewer) : null;
  }, [available, revision, viewer]);

  return useMemo(() => {
    if (!viewer || !items || !status || dismissed === null) return EMPTY_ITEMS;
    const projects = new Map(status.repos.map((repo) => [repo.repo.toLowerCase(), repo.projectId]));

    return items
      .filter(
        (item) =>
          triage(item, viewer).group === "needs-review" &&
          (includeArchivedReviewClaims || !dismissed.includes(dismissalKey(item))),
      )
      .map((item) => ({
        id: itemKey(item),
        space: "tools",
        kind: "review",
        experimental_review: {
          repository: item.repo.toLowerCase(),
          number: item.number,
          reviewer: viewer.toLowerCase(),
          source: "github",
          archived: dismissed.includes(dismissalKey(item)),
        },
        title: item.title,
        description: `${item.repo} #${item.number} · Your review is requested`,
        projectId: projects.get(item.repo.toLowerCase()) ?? null,
        since: Date.parse(item.updatedAt),
        open: () =>
          navigate.toPluginPanel("github", { subPath: `pulls/${item.repo}/${item.number}` }),
        dismiss: async () => {
          const key = dismissalKey(item);
          const current = readDismissed(viewer);
          window.localStorage.setItem(
            storagePrefix + viewer.toLowerCase(),
            JSON.stringify([...new Set([...current, key])]),
          );
          setRevision((value) => value + 1);

          return () => {
            window.localStorage.setItem(
              storagePrefix + viewer.toLowerCase(),
              JSON.stringify(readDismissed(viewer).filter((id) => id !== key)),
            );
            setRevision((value) => value + 1);
          };
        },
      }));
  }, [dismissed, includeArchivedReviewClaims, items, navigate, status, viewer]);
}
