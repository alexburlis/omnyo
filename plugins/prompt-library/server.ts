import {
  cliCommand,
  defineCli,
  experimental_cliJsonOption,
  PluginCliError,
  type ComposerDraft,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import {
  promptLibraryRpcContract,
  savedPromptTransferSchema,
  type PromptRow,
  type SavedPromptTransfer,
  type SearchPromptsInput,
} from "./contract.js";
import { createHistoryCache, type HistoryCandidate } from "./history-cache.js";
import {
  buildSnippet,
  createSearchIndex,
  matchPositions,
  queryTerms,
} from "./ranking.js";
import {
  createStarredPromptStore,
  STARRED_PROMPT_MIGRATIONS,
  type StarredPrompt,
} from "./store.js";

const STARRED_RESULT_LIMIT = 20;

const RECENT_RESULT_LIMIT = 30;

const SAVED_RESULT_LIMIT = 30;

const INDEX_CHUNK_SIZE = 500;

type SearchItem =
  | { kind: "starred"; prompt: StarredPrompt }
  | { kind: "recent"; candidate: HistoryCandidate }
  | { kind: "saved"; saved: SavedPromptTransfer };

export default function promptLibraryPlugin(api: PluginApi): void {
  const db = api.storage.database();
  api.storage.migrate(db, STARRED_PROMPT_MIGRATIONS);
  const store = createStarredPromptStore(db, api.log);

  async function loadSavedPrompts(
    input: SearchPromptsInput,
  ): Promise<SavedPromptTransfer[] | null> {
    try {
      const { plugins } = await api.sdk.plugins.list();

      const skills = plugins.find(
        (plugin) =>
          plugin.id === "skill-discovery" &&
          plugin.enabled &&
          plugin.status === "running",
      );

      if (skills === undefined) return [];

      const saved = await api.sdk.plugins.callRpc({
        pluginId: skills.id,
        method: "listSavedPrompts",
        input: null,
        outputSchema: savedPromptTransferSchema.array(),
      });

      return savedPromptTransferSchema
        .array()
        .parse(saved)
        .filter((prompt) => {
          if (input.scope === "global") return true;

          return (
            prompt.projectId === input.projectId &&
            (input.environmentId === undefined ||
              prompt.environmentId === input.environmentId)
          );
        });
    } catch {
      api.log.warn(
        "Saved prompts are unavailable. Search results may be incomplete.",
      );

      return null;
    }
  }

  const historyCache = createHistoryCache((args) =>
    api.sdk.experimental_promptHistory.list(args),
  );

  const index = createSearchIndex<SearchItem>();
  let indexedCount = 0;
  let indexing: Promise<readonly HistoryCandidate[]> = Promise.resolve([]);

  async function indexNewHistory(): Promise<readonly HistoryCandidate[]> {
    const candidates = await historyCache.refresh();

    while (indexedCount < candidates.length) {
      const chunkEnd = Math.max(
        0,
        candidates.length - indexedCount - INDEX_CHUNK_SIZE,
      );

      for (
        let position = candidates.length - indexedCount - 1;
        position >= chunkEnd;
        position -= 1
      ) {
        const candidate = candidates[position]!;
        index.add({
          item: { kind: "recent", candidate },
          text: candidate.prompt.text,
          time: candidate.createdAt,
        });
        indexedCount += 1;
      }

      await new Promise((resolve) => setImmediate(resolve));
    }

    return candidates;
  }

  function loadHistory(): Promise<readonly HistoryCandidate[]> {
    indexing = indexing.catch(() => []).then(indexNewHistory);

    return indexing;
  }

  function inScope(candidate: HistoryCandidate, input: SearchPromptsInput) {
    if (input.scope === "thread") return candidate.threadId === input.threadId;

    if (input.scope === "project") {
      return candidate.projectId === input.projectId;
    }

    return true;
  }

  function historySearchable(input: SearchPromptsInput): boolean {
    if (input.scope === "thread") return input.threadId !== null;

    if (input.scope === "project") return input.projectId !== null;

    return true;
  }

  function orderedItems(
    input: SearchPromptsInput,
    starredPrompts: readonly StarredPrompt[],
    history: readonly HistoryCandidate[],
    savedPrompts: readonly SavedPromptTransfer[],
  ): SearchItem[] {
    const searching = queryTerms(input.query).length > 0;

    const items: SearchItem[] = searching
      ? index
          .search(
            input.query,
            [
              ...starredPrompts.map((prompt) => ({
                item: { kind: "starred" as const, prompt },
                text: prompt.prompt.text,
                time: prompt.lastUsedAt ?? prompt.createdAt,
              })),
              ...savedPrompts.map((saved) => ({
                item: { kind: "saved" as const, saved },
                text: saved.body,
                time: Date.now(),
              })),
            ],
            Date.now(),
            (item) =>
              item.kind !== "recent" ||
              item.candidate.scope ===
                (input.composer === "new-thread" ? "project" : "thread"),
          )
          .map((match) => match.item)
      : [
          ...starredPrompts.map((prompt): SearchItem => ({
            kind: "starred",
            prompt,
          })),
          ...savedPrompts.map((saved): SearchItem => ({
            kind: "saved",
            saved,
          })),
          ...history.map((candidate): SearchItem => ({
            kind: "recent",
            candidate,
          })),
        ];

    const starredTexts = new Set(
      starredPrompts.map((prompt) => prompt.prompt.text),
    );

    const seenTexts = new Set(
      searching ? starredPrompts.map((prompt) => prompt.prompt.text) : [],
    );

    const includeHistory = historySearchable(input);
    let starredCount = 0;
    let recentCount = 0;
    let savedCount = 0;
    const ordered: SearchItem[] = [];

    for (const item of items) {
      if (item.kind === "starred") {
        if (starredCount === STARRED_RESULT_LIMIT) continue;
        starredCount += 1;
        ordered.push(item);
        continue;
      }

      if (item.kind === "saved") {
        if (
          savedCount === SAVED_RESULT_LIMIT ||
          seenTexts.has(item.saved.body) ||
          starredTexts.has(item.saved.body)
        ) {
          continue;
        }

        savedCount += 1;
        seenTexts.add(item.saved.body);
        ordered.push(item);
        continue;
      }

      const { candidate } = item;
      const text = candidate.prompt.text;

      if (!includeHistory || recentCount === RECENT_RESULT_LIMIT) continue;

      if (!inScope(candidate, input)) continue;

      if (text.trim().length === 0 || seenTexts.has(text)) continue;
      seenTexts.add(text);
      recentCount += 1;
      ordered.push(item);
    }

    return ordered;
  }

  async function projectNames(
    projectIds: ReadonlySet<string>,
  ): Promise<Map<string, string>> {
    if (projectIds.size === 0) return new Map();
    const projects = await api.sdk.projects.list({ includePersonal: true });

    return new Map(
      projects
        .filter((project) => projectIds.has(project.id))
        .map((project) => [project.id, project.name]),
    );
  }

  function snippet(text: string, query: string) {
    return buildSnippet(text, matchPositions(text, query));
  }

  async function search(input: SearchPromptsInput) {
    const starredPrompts = store.list();

    const starredIdsByText = new Map(
      starredPrompts.map((prompt) => [prompt.prompt.text, prompt.id]),
    );

    const [savedPrompts, history] = await Promise.all([
      loadSavedPrompts(input),
      historySearchable(input) ? loadHistory() : Promise.resolve([]),
    ]);

    const items = orderedItems(
      input,
      starredPrompts,
      history,
      savedPrompts ?? [],
    );

    const names = await projectNames(
      new Set(
        items.flatMap((item) =>
          item.kind === "recent" ? [item.candidate.projectId] : [],
        ),
      ),
    );

    const prompts = items.map((item): PromptRow => {
      if (item.kind === "starred") {
        const { prompt } = item;

        return {
          kind: "starred",
          id: prompt.id,
          prompt: prompt.prompt,
          snippet: snippet(prompt.prompt.text, input.query),
          createdAt: prompt.createdAt,
          lastUsedAt: prompt.lastUsedAt,
        };
      }

      if (item.kind === "saved") {
        return {
          kind: "saved",
          id: item.saved.id,
          title: item.saved.title,
          prompt: { text: item.saved.body, mentions: [] },
          snippet: snippet(item.saved.body, input.query),
          projectId: item.saved.projectId,
          environmentId: item.saved.environmentId,
          starredId: starredIdsByText.get(item.saved.body) ?? null,
        };
      }

      const { candidate } = item;
      const text = candidate.prompt.text;

      return {
        kind: "recent",
        id: candidate.id,
        prompt: candidate.prompt,
        snippet: snippet(text, input.query),
        createdAt: candidate.createdAt,
        projectId: candidate.projectId,
        projectName: names.get(candidate.projectId) ?? null,
        threadId: candidate.threadId,
        starredId: starredIdsByText.get(text) ?? null,
      };
    });

    return savedPrompts === null
      ? { prompts, savedPromptsUnavailable: true }
      : { prompts };
  }

  function star(prompt: ComposerDraft): { id: string; prompt: ComposerDraft } {
    const starred = store.star(prompt, Date.now());

    if (starred === null) {
      throw new Error("A starred prompt needs some text.");
    }

    return starred;
  }

  api.rpc.register(promptLibraryRpcContract, {
    listStarred: () => store.list(),
    search,
    star: ({ prompt }) => ({ id: star(prompt).id }),
    unstar: ({ id }) => ({ unstarred: store.unstar(id) }),
    markUsed: ({ id }) => {
      store.markUsed(id, Date.now());

      return null;
    },
  });

  api.cli.register(
    defineCli({
      name: "prompts",
      summary: "Search previous prompts and manage starred prompts",
      description:
        "Without a query, starred prompts appear before recent ones in the composer's Prompts… picker (Ctrl+R). A query ranks both in one list: prompts that start with the query first, then by match type (exact, word start, typo, inside a word, abbreviation), then starred prompts and prompts of the searching composer's kind (thread starts in the new chat composer, follow-ups in a thread), then by relevance decayed by age. Previous prompts come from Omnyo's prompt history.",
      commands: {
        search: cliCommand({
          summary: "Search starred and previous prompts",
          positionals: [
            {
              name: "query",
              description:
                "Words that must each match a prompt word exactly, as its start, with one typo, inside it, or as an abbreviation; omit to list the most recent",
              variadic: true,
            },
          ],
          options: {
            project: {
              type: "string",
              description: "Search this project's prompts",
            },
            thread: {
              type: "string",
              description: "Search this thread's prompts",
            },
            composer: {
              type: "enum",
              values: ["new-thread", "follow-up"],
              default: "follow-up",
              description:
                "Rank like this composer: new-thread favors prompts that started threads, follow-up favors follow-ups",
            },
            json: experimental_cliJsonOption,
          },
          constraints: [
            { kind: "at-most-one", options: ["project", "thread"] },
          ],
          async run({ options, positionals }) {
            const result = await search({
              query: positionals.query.join(" "),
              scope:
                options.thread !== undefined
                  ? "thread"
                  : options.project !== undefined
                    ? "project"
                    : "global",
              projectId: options.project ?? null,
              threadId: options.thread ?? null,
              composer: options.composer,
            });

            if (options.json) {
              return { exitCode: 0, stdout: JSON.stringify(result) };
            }

            const lines = result.prompts.map((row) =>
              row.kind === "starred"
                ? `★ ${row.id}  ${row.snippet.text}`
                : row.kind === "saved"
                  ? `  ${row.title}  ${row.snippet.text}`
                  : `  ${new Date(row.createdAt).toISOString()}  ${row.snippet.text}`,
            );

            return {
              exitCode: 0,
              stdout: lines.length > 0 ? lines.join("\n") : "No prompts found",
            };
          },
        }),
        list: cliCommand({
          summary: "List starred prompts, most recently used first",
          options: { json: experimental_cliJsonOption },
          async run({ options }) {
            const prompts = store.list();

            if (options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  prompts.map((prompt) => ({
                    id: prompt.id,
                    prompt: prompt.prompt,
                    createdAt: prompt.createdAt,
                    lastUsedAt: prompt.lastUsedAt,
                  })),
                ),
              };
            }

            return {
              exitCode: 0,
              stdout:
                prompts.length > 0
                  ? prompts
                      .map(
                        (prompt) =>
                          `${prompt.id}  ${buildSnippet(prompt.prompt.text, []).text}`,
                      )
                      .join("\n")
                  : "No starred prompts",
            };
          },
        }),
        star: cliCommand({
          summary: "Star a prompt",
          positionals: [
            {
              name: "text",
              description: "The prompt text",
              required: true,
              variadic: true,
            },
          ],
          options: { json: experimental_cliJsonOption },
          async run({ options, positionals }) {
            const starred = star({
              text: positionals.text.join(" "),
              mentions: [],
            });

            return {
              exitCode: 0,
              stdout: options.json
                ? JSON.stringify({ id: starred.id, text: starred.prompt.text })
                : starred.id,
            };
          },
        }),
        unstar: cliCommand({
          summary: "Unstar a prompt",
          positionals: [
            {
              name: "id",
              description:
                "Starred prompt id, as `omnyo prompts list` prints it",
              required: true,
            },
          ],
          options: { json: experimental_cliJsonOption },
          async run({ options, positionals }) {
            if (!store.unstar(positionals.id)) {
              throw new PluginCliError(
                `Unknown starred prompt: ${positionals.id}`,
                {
                  code: "unknown_prompt",
                  hint: "Run `omnyo prompts list` for starred prompt ids.",
                },
              );
            }

            return {
              exitCode: 0,
              stdout: options.json
                ? JSON.stringify({ id: positionals.id, unstarred: true })
                : `Unstarred ${positionals.id}`,
            };
          },
        }),
      },
    }),
  );
}
