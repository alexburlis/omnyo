import { useEffect, useState, type ComponentProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PromptMentionCommandTrigger } from "@omnyo/domain";
import { EMPTY_ORDERED_MENTION_SUGGESTIONS } from "@omnyo/client-core";
import type { ProviderCommand } from "@omnyo/server-contract";
import { PromptBoxInternal } from "../PromptBoxInternal";
import { useCommandSuggestions } from "@/hooks/useCommandSuggestions";
import { projectCommandCatalogQueryKey } from "@/hooks/queries/query-keys";

export default { title: "promptbox/Command search" };

const projectId = "proj_command_search_fixture";

const commands: ProviderCommand[] = Array.from({ length: 525 }, (_, index) => ({
  name: index === 524 ? "security" : `skill-${String(index).padStart(3, "0")}`,
  source: "skill",
  origin: "user",
  description:
    index === 524
      ? "Audit code for security defects"
      : "A searchable skill in a large catalog",
  argumentHint: null,
}));

function Composer({
  className = "mx-auto max-w-2xl p-6",
}: {
  className?: string;
}) {
  const [value, setValue] = useState<{
    text: string;
    mentions: ComponentProps<typeof PromptBoxInternal>["mentionRanges"];
  }>({ text: "", mentions: [] });

  const [command, setCommand] = useState<{
    query: string | null;
    trigger: PromptMentionCommandTrigger | null;
  }>({ query: null, trigger: null });

  const suggestions = useCommandSuggestions({
    projectId,
    providerId: "codex",
    environmentId: null,
    commandScope: "thread",
    skillsTriggers: ["/"],
    query: command.query,
    activeTrigger: command.trigger,
  });

  return (
    <div className={className}>
      <PromptBoxInternal
        value={value.text}
        mentionRanges={value.mentions}
        onChange={(text, mentions) => setValue({ text, mentions })}
        onSubmit={() => undefined}
        suppressPluginComposerCustomizations
        mentionMenuPlacement="top"
        typeahead={{
          mention: {
            triggers: [],
            results: EMPTY_ORDERED_MENTION_SUGGESTIONS,
            isLoading: false,
            isRefreshing: false,
            isError: false,
            onQueryChange: () => undefined,
          },
          command: {
            ...suggestions,
            onQueryChange: (query, trigger) => setCommand({ query, trigger }),
          },
        }}
      />
    </div>
  );
}

export function LargeCatalog() {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    client.setQueryData(
      projectCommandCatalogQueryKey(projectId, "codex", null, null),
      { state: "ready", commands },
    );
    setReady(true);
  }, [client]);

  return ready ? (
    <Composer className="mx-auto max-w-2xl px-6 pb-6 pt-64" />
  ) : null;
}

const authorAndRecentCommands: ProviderCommand[] = [
  {
    name: "aws-billing-and-cost-management",
    source: "skill",
    origin: "user",
    description: "Analyze AWS costs, find savings, manage budgets",
    argumentHint: null,
  },
  {
    name: "paraspeech-ios-release-artifact-fast-release",
    source: "skill",
    origin: "user",
    description: "Produce fresh Paraspeech iOS archive artifacts",
    argumentHint: null,
  },
  {
    name: "pstack:maintain-formal-verification-suite",
    source: "skill",
    origin: "user",
    description: "Bring a project's formal verification suite into alignment",
    argumentHint: null,
  },
  {
    name: "pstack:principle-fix-root-cause",
    source: "skill",
    origin: "user",
    description: "Apply when debugging. Trace each symptom to its root cause",
    argumentHint: null,
  },
  {
    name: "seo-roast",
    source: "skill",
    origin: "user",
    description: "Runs a brutal, revenue-first SEO teardown of a site",
    argumentHint: null,
    authors: ["illyism", "Ilias Ism"],
    installedAt: Date.now() - 10 * 60 * 1000,
  },
  {
    name: "blitz-seo",
    source: "skill",
    origin: "user",
    description: "Runs a focused 30-day SEO sprint on a money page",
    argumentHint: null,
    authors: ["illyism", "Ilias Ism"],
    installedAt: Date.now() - 10 * 60 * 1000,
  },
  {
    name: "google-search-console",
    source: "skill",
    origin: "user",
    description: "Query Google Search Console analytics and sitemaps",
    argumentHint: null,
    authors: ["illyism", "Ilias Ism"],
    installedAt: Date.now() - 10 * 60 * 1000,
  },
  {
    name: "ahrefs-research",
    source: "skill",
    origin: "user",
    description: "Pull Ahrefs competitor gaps and backlink targets",
    argumentHint: null,
    authors: ["illyism", "Ilias Ism"],
    installedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
  },
];

export function AuthorAndRecentSkills() {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    window.localStorage.removeItem("omnyo.seen-recent-skills.v1");
    client.setQueryData(
      projectCommandCatalogQueryKey(projectId, "codex", null, null),
      { state: "ready", commands: authorAndRecentCommands },
    );
    setReady(true);
  }, [client]);

  return ready ? (
    <Composer className="mx-auto max-w-2xl px-6 pb-6 pt-64" />
  ) : null;
}
