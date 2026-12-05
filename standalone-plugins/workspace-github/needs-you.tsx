import { z } from "zod";
import { useState } from "react";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { useItems, useStatus, useViewer } from "./data.js";
import { itemKey, triage } from "./launchpad.js";
import type { Item } from "./app-logic.js";
import { ReadModels } from "./read-models.js";

const dismissedSchema = z.array(z.string());

const dismissalKey = (item: Item) => JSON.stringify([itemKey(item), item.updatedAt]);

const storagePrefix = "workspace-github:needs-you:dismissed:";

function readDismissed(viewer: string): string[] {
  const raw = window.localStorage.getItem(storagePrefix + viewer.toLowerCase());

  return raw === null ? [] : dismissedSchema.parse(JSON.parse(raw));
}

export function useGithubNeedsYouItems(): readonly ExperimentalNeedsYouItem[] {
  const navigate = experimental_useAppNavigate();
  const [models] = useState(() => new ReadModels<Item[]>(1, 8 * 1024 * 1024, 30_000));
  const { items, error } = useItems(models);
  const { login: viewer, failed } = useViewer();
  const { status, error: statusError } = useStatus();
  const [, setRevision] = useState(0);

  if (error || failed || statusError)
    throw new Error(error || statusError || "GitHub owner identity is unavailable");

  if (!viewer || !items || !status) return [];
  const dismissed = readDismissed(viewer);
  const projects = new Map(status.repos.map((repo) => [repo.repo.toLowerCase(), repo.projectId]));

  return items
    .filter(
      (item) =>
        triage(item, viewer).group === "needs-review" && !dismissed.includes(dismissalKey(item)),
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
}
