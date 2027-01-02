import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@/components/ui/hover-reveal";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import { cn } from "@/lib/utils";
import {
  definePluginApp,
  experimental_copyToClipboard,
  experimental_matchesShortcutKey as matchesShortcutKey,
  experimental_usePluginId,
  Markdown,
  experimental_useAppContext,
  useComposer,
  useRpc,
  type ComposerDraft,
  type ComposerDraftReplacement,
  type ComposerInsertPart,
  type PluginComposerScope,
  type StandardSchemaV1InferOutput,
} from "@omnyo/plugin-sdk/app";
import {
  promptScopeSchema,
  type PromptScope,
  type PromptSnippet,
  type RecentPromptRow,
  type SavedPromptRow,
  type StarredPromptRow,
  type promptLibraryRpcContract,
} from "./contract.js";

import { queryTerms } from "./ranking.js";

const POPUP_ID = "prompt-library";

type SearchResult = StandardSchemaV1InferOutput<
  (typeof promptLibraryRpcContract)["search"]["output"]
> & { query: string };

type ComposerKind = "new-thread" | "follow-up";

type Row =
  | { kind: "star-draft"; key: string }
  | { kind: "starred"; key: string; row: StarredPromptRow }
  | { kind: "saved"; key: string; row: SavedPromptRow }
  | { kind: "recent"; key: string; row: RecentPromptRow };

const TWO_PANE_MIN_WIDTH = 560;

const SEARCH_TIMEOUT_MS = 5_000;

const SLOW_SEARCH_MS = 300;

const PROMPT_SEARCH_CACHE_TTL_MS = 60_000;

const promptSearchCache = new WeakMap<
  object,
  Map<string, { result: SearchResult; fetchedAt: number }>
>();

function promptSearchCacheKey(input: {
  kind: ComposerKind;
  scope: PromptScope;
  projectId: string | null;
  threadId: string | null;
  query: string;
}): string {
  return JSON.stringify([
    input.kind,
    input.scope,
    input.projectId,
    input.threadId,
    input.query,
  ]);
}

function readCachedPromptSearch(rpc: object, key: string): SearchResult | null {
  const map = promptSearchCache.get(rpc);
  const entry = map?.get(key);

  if (!entry) return null;

  if (Date.now() - entry.fetchedAt >= PROMPT_SEARCH_CACHE_TTL_MS) {
    map?.delete(key);

    return null;
  }

  return entry.result;
}

const SCOPE_LABELS: Record<PromptScope, string> = {
  thread: "Thread",
  project: "Project",
  global: "All",
};

function composerKind(scope: PluginComposerScope): ComposerKind {
  return scope.kind === "new-thread" ? "new-thread" : "follow-up";
}

function scopesFor(kind: ComposerKind): PromptScope[] {
  return kind === "new-thread"
    ? ["project", "global"]
    : ["thread", "project", "global"];
}

function scopeStorageKey(pluginId: string, kind: ComposerKind): string {
  return `${pluginId}:scope:${kind}`;
}

function readStickyScope(pluginId: string, kind: ComposerKind): PromptScope {
  try {
    const stored = promptScopeSchema.safeParse(
      window.localStorage.getItem(scopeStorageKey(pluginId, kind)),
    );

    return stored.success && scopesFor(kind).includes(stored.data)
      ? stored.data
      : "global";
  } catch {
    return "global";
  }
}

function scopeTargets(
  scope: PluginComposerScope,
  contextProjectId: string | null,
): { projectId: string | null; threadId: string | null } {
  switch (scope.kind) {
    case "thread":
    case "queued-message":
      return { projectId: contextProjectId, threadId: scope.threadId };
    case "new-thread":
      return { projectId: scope.projectId, threadId: null };
  }
}

function formatAge(timestamp: number, now: number): string {
  const minutes = Math.floor((now - timestamp) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);

  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);

  if (days < 30) return `${days}d ago`;

  return new Date(timestamp).toLocaleDateString();
}

function isStarShortcut(event: ReactKeyboardEvent): boolean {
  return (
    matchesShortcutKey(event, "s") &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

function insertParts(prompt: ComposerDraft): ComposerInsertPart[] {
  const parts: ComposerInsertPart[] = [];
  let cursor = 0;

  for (const mention of [...prompt.mentions].sort(
    (left, right) => left.from - right.from,
  )) {
    if (mention.from < cursor) continue;

    if (mention.from > cursor)
      parts.push(prompt.text.slice(cursor, mention.from));
    parts.push(mention);
    cursor = mention.to;
  }

  if (cursor < prompt.text.length) parts.push(prompt.text.slice(cursor));

  return parts;
}

function Snippet({ snippet }: { snippet: PromptSnippet }) {
  const parts: ReactNode[] = [];
  let cursor = 0;

  for (const [start, end] of snippet.highlights) {
    if (start > cursor) parts.push(snippet.text.slice(cursor, start));
    parts.push(
      <span key={start} className="font-semibold text-foreground">
        {snippet.text.slice(start, end)}
      </span>,
    );
    cursor = end;
  }

  parts.push(snippet.text.slice(cursor));

  return <span className="w-full truncate text-foreground">{parts}</span>;
}

function SectionHeader({ children }: { children: string }) {
  return (
    <div className="sticky -top-1 z-10 bg-popover px-2 pb-1 pt-2 text-xs font-medium text-subtle-foreground">
      {children}
    </div>
  );
}

function PromptLibraryPopup() {
  const composer = useComposer();
  const rpc = useRpc<typeof promptLibraryRpcContract>();
  const pluginId = experimental_usePluginId();
  const context = experimental_useAppContext();
  const kind = composerKind(composer.scope);
  const targets = scopeTargets(composer.scope, context.projectId);

  const availableScopes = scopesFor(kind).filter(
    (scope) => scope !== "project" || targets.projectId !== null,
  );

  const [query, setQuery] = useState("");

  const [preferredScope, setPreferredScope] = useState(() =>
    readStickyScope(pluginId, kind),
  );

  const scope = availableScopes.includes(preferredScope)
    ? preferredScope
    : "global";

  const cacheKey = promptSearchCacheKey({
    kind,
    scope,
    projectId: targets.projectId,
    threadId: targets.threadId,
    query,
  });

  const [result, setResult] = useState<SearchResult | null>(() =>
    readCachedPromptSearch(rpc, cacheKey),
  );

  const [searchError, setSearchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const error =
    searchError ??
    actionError ??
    (result?.savedPromptsUnavailable
      ? "Saved prompts are unavailable. These results are incomplete."
      : null);

  const [reloadCount, setReloadCount] = useState(0);
  const [isSlowSearch, setIsSlowSearch] = useState(false);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [twoPane, setTwoPane] = useState(true);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const handledReloadRef = useRef(0);
  const mutationGenRef = useRef(0);
  const pendingChanges = useRef(new Map<string, Promise<string | null>>());
  const pendingStarIdsRef = useRef(new Map<string, Promise<string | null>>());

  useEffect(() => {
    const root = rootRef.current;

    if (root === null) return;

    const measure = () =>
      setTwoPane(root.getBoundingClientRect().width >= TWO_PANE_MIN_WIDTH);

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const isForcedReload = reloadCount !== handledReloadRef.current;
    handledReloadRef.current = reloadCount;

    if (!isForcedReload) {
      const cached = readCachedPromptSearch(rpc, cacheKey);

      if (cached !== null) {
        setResult(cached);
        setSearchError(null);
        setIsSlowSearch(false);

        return;
      }
    }

    let pending = true;
    let timeout: number | undefined;
    let slow: number | undefined;

    const finish = (apply: () => void) => {
      if (!pending) return;
      pending = false;
      window.clearTimeout(timeout);
      window.clearTimeout(slow);
      setIsSlowSearch(false);
      apply();
    };

    const handle = window.setTimeout(
      async () => {
        setSearchError(null);
        slow = window.setTimeout(() => setIsSlowSearch(true), SLOW_SEARCH_MS);
        timeout = window.setTimeout(
          () =>
            finish(() =>
              setSearchError("Loading prompts timed out. Try again."),
            ),
          SEARCH_TIMEOUT_MS,
        );

        try {
          const startedGen = mutationGenRef.current;

          const next = await rpc.call("search", {
            query,
            scope,
            projectId: targets.projectId,
            threadId: targets.threadId,
            composer: kind,
          });

          if (!pending) return;

          if (mutationGenRef.current !== startedGen) {
            finish(() => {});

            return;
          }

          const settled = { ...next, query };

          if (!next.savedPromptsUnavailable) {
            const map =
              promptSearchCache.get(rpc) ??
              new Map<string, { result: SearchResult; fetchedAt: number }>();

            const fetchedAt = Date.now();

            for (const [key, entry] of map)
              if (fetchedAt - entry.fetchedAt >= PROMPT_SEARCH_CACHE_TTL_MS)
                map.delete(key);
            map.set(cacheKey, { result: settled, fetchedAt });
            promptSearchCache.set(rpc, map);
          }

          finish(() => {
            if (pendingChanges.current.size === 0)
              pendingStarIdsRef.current.clear();
            setResult(settled);
          });
        } catch (cause: unknown) {
          finish(() =>
            setSearchError(
              cause instanceof Error ? cause.message : String(cause),
            ),
          );
        }
      },
      query.length === 0 ? 0 : 60,
    );

    return () => {
      pending = false;
      window.clearTimeout(handle);
      window.clearTimeout(timeout);
      window.clearTimeout(slow);
    };
  }, [
    cacheKey,
    kind,
    query,
    reloadCount,
    rpc,
    scope,
    targets.projectId,
    targets.threadId,
  ]);

  const draftText = composer.draft.text;

  const draftIsStarred =
    result?.prompts.some(
      (row) => row.kind === "starred" && row.prompt.text === draftText,
    ) ?? false;

  const ranked = result !== null && queryTerms(result.query).length > 0;

  const rows: Row[] = [
    ...(draftText.trim().length > 0 && !draftIsStarred && query.length === 0
      ? [{ kind: "star-draft", key: "star-draft" } as const]
      : []),
    ...(result?.prompts ?? []).map((row): Row => {
      const key = ranked
        ? `prompt:${row.prompt.text}`
        : `${row.kind}:${row.id}`;

      return row.kind === "starred"
        ? { kind: "starred", key, row }
        : row.kind === "saved"
          ? { kind: "saved", key, row }
          : { kind: "recent", key, row };
    }),
  ];

  const activeIndex = Math.max(
    rows.findIndex((row) => row.key === highlightedKey),
    0,
  );

  const activeRow = rows[activeIndex];
  const activeKey = activeRow?.key ?? null;

  if (highlightedKey !== activeKey) setHighlightedKey(activeKey);

  const previewRow = twoPane
    ? activeRow
    : rows.find((row) => row.key === previewKey);

  useEffect(() => {
    rowRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const reload = () => {
    promptSearchCache.delete(rpc);
    setReloadCount((count) => count + 1);
  };

  const changeScope = (next: PromptScope) => {
    if (next === scope) return;
    setPreviewKey(null);
    setResult(null);
    setPreferredScope(next);
    setHighlightedKey(null);

    try {
      window.localStorage.setItem(scopeStorageKey(pluginId, kind), next);
    } catch {
      setActionError(
        "Scope changed for this session. Could not save your preference.",
      );
    }
  };

  function changeStar(text: string, write: () => Promise<string | null>) {
    setActionError(null);
    promptSearchCache.delete(rpc);
    const pending = pendingChanges.current;
    const previous = pending.get(text);

    const request = (previous ? previous.then(write) : write())
      .catch((cause: unknown) => {
        setActionError(cause instanceof Error ? cause.message : String(cause));

        return null;
      })
      .finally(() => {
        if (pending.get(text) !== request) return;
        pending.delete(text);

        if (pending.size === 0) reload();
      });

    pending.set(text, request);

    return request;
  }

  const starPrompt = ({ text, mentions }: ComposerDraft) => {
    const gen = (mutationGenRef.current += 1);
    const optimisticId = `optimistic_star_${gen}`;
    const snapshot = result;

    if (snapshot !== null) {
      const updated = snapshot.prompts.map((entry) =>
        (entry.kind === "recent" || entry.kind === "saved") &&
        entry.prompt.text === text
          ? { ...entry, starredId: optimisticId }
          : entry,
      );

      const hasStarred = updated.some(
        (entry) => entry.kind === "starred" && entry.prompt.text === text,
      );

      const prompts =
        !ranked && !hasStarred
          ? [
              {
                kind: "starred" as const,
                id: optimisticId,
                prompt: { text, mentions },
                snippet: { text, highlights: [] },
                createdAt: Date.now(),
                lastUsedAt: null,
              },
              ...updated,
            ]
          : updated;

      setResult({ ...snapshot, prompts });
    }

    const starRequest = changeStar(
      text,
      async () => (await rpc.call("star", { prompt: { text, mentions } })).id,
    );

    pendingStarIdsRef.current.set(optimisticId, starRequest);
  };

  const unstar = (id: string, text: string) => {
    mutationGenRef.current += 1;
    const snapshot = result;

    if (snapshot !== null) {
      const hasDuplicatePrompt = (targetText: string) =>
        snapshot.prompts.some(
          (entry) =>
            entry.kind !== "starred" && entry.prompt.text === targetText,
        );

      const prompts = snapshot.prompts.flatMap((entry) => {
        if (entry.kind === "starred" && entry.id === id) {
          if (ranked && !hasDuplicatePrompt(entry.prompt.text)) {
            return [
              {
                kind: "recent" as const,
                id: entry.id,
                prompt: entry.prompt,
                snippet: entry.snippet,
                createdAt: entry.createdAt,
                projectId: targets.projectId ?? "",
                projectName: null,
                threadId: "",
                starredId: null,
              },
            ];
          }

          return [];
        }

        if (
          (entry.kind === "recent" || entry.kind === "saved") &&
          entry.starredId === id
        ) {
          return [{ ...entry, starredId: null }];
        }

        return [entry];
      });

      setResult({ ...snapshot, prompts });
    }

    const pending = pendingStarIdsRef.current.get(id);
    void changeStar(text, async () => {
      const realId = pending ? await pending : id;

      if (realId !== null) await rpc.call("unstar", { id: realId });

      return null;
    });
  };

  const toggleStar = (row: Row) => {
    if (row.kind === "star-draft") {
      starPrompt(composer.draft);
    } else if (row.kind === "starred") {
      unstar(row.row.id, row.row.prompt.text);
    } else if (row.row.starredId !== null) {
      unstar(row.row.starredId, row.row.prompt.text);
    } else {
      starPrompt(row.row.prompt);
    }
  };

  const insertPrompt = (prompt: ComposerDraftReplacement) => {
    if (composer.isEmpty) {
      composer.replace({
        text: prompt.text,
        mentions: prompt.mentions,
        attachments: prompt.attachments ?? [],
      });
    } else {
      composer.insert(insertParts(prompt));
    }

    composer.experimental_closePopup();
  };

  const activate = (row: Row) => {
    if (row.kind === "star-draft") {
      starPrompt(composer.draft);

      return;
    }

    if (row.kind === "starred") {
      const id = row.row.id;
      void (pendingStarIdsRef.current.get(id) ?? Promise.resolve(id))
        .then((realId) =>
          realId === null ? null : rpc.call("markUsed", { id: realId }),
        )
        .catch(() =>
          setActionError("Could not save when this prompt was last used."),
        );
    }

    insertPrompt(row.row.prompt);
  };

  const choose = (row: Row) => {
    setHighlightedKey(row.key);

    if (row.kind === "star-draft") {
      activate(row);
    } else {
      setPreviewKey(row.key);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const row = previewRow ?? activeRow;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();

      if (rows.length === 0 || (!twoPane && previewRow !== undefined)) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = rows[(activeIndex + step + rows.length) % rows.length];

      if (next !== undefined) setHighlightedKey(next.key);
    } else if (event.key === "Enter") {
      event.preventDefault();

      if (row !== undefined) activate(row);
    } else if (event.key === "Escape") {
      event.preventDefault();

      if (previewKey !== null && !twoPane) {
        setPreviewKey(null);
      } else {
        composer.experimental_closePopup();
      }
    } else if (event.key === "Tab") {
      if (error !== null || availableScopes.length === 1) return;
      event.preventDefault();
      const index = availableScopes.indexOf(scope);
      const step = event.shiftKey ? -1 : 1;

      const next =
        availableScopes[
          (index + step + availableScopes.length) % availableScopes.length
        ];

      if (next !== undefined) changeScope(next);
    } else if (isStarShortcut(event)) {
      event.preventDefault();

      if (row !== undefined) toggleStar(row);
    }
  };

  const isStarred = (row: Row) =>
    row.kind === "starred" ||
    ((row.kind === "recent" || row.kind === "saved") &&
      row.row.starredId !== null);

  const metaFor = (row: Row) =>
    row.kind === "saved"
      ? row.row.title
      : row.kind === "recent"
        ? [
            row.row.projectId !== targets.projectId
              ? row.row.projectName
              : null,
            formatAge(row.row.createdAt, now),
          ]
            .filter((part) => part !== null)
            .join(" · ")
        : row.kind === "starred"
          ? row.row.lastUsedAt === null
            ? `Starred ${formatAge(row.row.createdAt, now)}`
            : `Used ${formatAge(row.row.lastUsedAt, now)}`
          : null;

  const renderRow = (row: Row, index: number) => {
    const selected = index === activeIndex;
    const starred = isStarred(row);
    const meta = metaFor(row);

    const promptText =
      row.kind === "star-draft" ? composer.draft.text : row.row.prompt.text;

    const copyItem: ResourceOverflowMenuItem = {
      label: row.kind === "star-draft" ? "Copy draft" : "Copy prompt",
      icon: "Copy",
      onSelect: () => {
        void experimental_copyToClipboard({ text: promptText }).then(
          (copied) => {
            if (!copied) setActionError("Could not copy to the clipboard.");
          },
          () => setActionError("Could not copy to the clipboard."),
        );
      },
    };

    const menuItems: ResourceOverflowMenuItem[] =
      row.kind === "star-draft"
        ? [
            {
              label: "Star current draft",
              icon: "Star",
              onSelect: () => activate(row),
            },
            copyItem,
          ]
        : [
            {
              label: "Insert",
              icon: "CornerDownLeft",
              onSelect: () => activate(row),
            },
            ...(twoPane
              ? []
              : [
                  {
                    label: "Preview",
                    icon: "Eye" as const,
                    onSelect: () => choose(row),
                  },
                ]),
            copyItem,
            { kind: "separator" as const },
            {
              label: starred ? "Unstar" : "Star",
              icon: "Star",
              onSelect: () => toggleStar(row),
            },
          ];

    return (
      <ResourceContextMenu
        key={row.key}
        label={
          row.kind === "star-draft"
            ? "Star current draft"
            : row.row.snippet.text
        }
        items={menuItems}
        shouldOpen={(event) =>
          !(
            event.target instanceof Element &&
            event.target.closest("button[data-prompt-action]")
          )
        }
      >
        <div
          ref={(element) => {
            rowRefs.current[index] = element;
          }}
          role="option"
          aria-selected={selected}
          className={cn(
            "group relative flex select-none items-center gap-1 rounded px-2 py-1.5 text-xs",
            selected ? "bg-state-active" : "hover:bg-state-hover",
          )}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left after:absolute after:inset-0 after:rounded after:content-['']"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(row)}
          >
            {row.kind === "star-draft" ? (
              <span className="flex items-center gap-1.5 text-foreground">
                <Icon name="Star" className="size-3.5 text-subtle-foreground" />
                Star current draft
              </span>
            ) : (
              <Snippet snippet={row.row.snippet} />
            )}
            {meta === null ? null : (
              <span className="w-full truncate text-2xs text-subtle-foreground">
                {meta}
              </span>
            )}
          </button>
          {row.kind === "star-draft" ? null : (
            <button
              data-prompt-action="star"
              type="button"
              aria-label={starred ? "Unstar" : "Star prompt"}
              aria-pressed={starred}
              title={starred ? "Unstar" : "Star prompt"}
              className={cn(
                "relative flex size-6 shrink-0 items-center justify-center rounded text-subtle-foreground hover:text-foreground",
                !(selected || starred) && [
                  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                  HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
                ],
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => toggleStar(row)}
            >
              <Icon
                name="Star"
                className={cn("size-3.5", starred && "fill-current")}
              />
            </button>
          )}
        </div>
      </ResourceContextMenu>
    );
  };

  const sectionNames = { starred: "Starred", saved: "Saved", recent: "Recent" };

  const renderPreview = (row: Row) => {
    const starred = isStarred(row);

    const content =
      row.kind === "star-draft" ? composer.draft.text : row.row.prompt.text;

    const meta = metaFor(row);

    return (
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label="Prompt preview"
        role="region"
      >
        {twoPane ? null : (
          <div className="flex items-center border-b border-border px-1.5 py-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPreviewKey(null)}
            >
              <Icon name="ArrowLeft" className="size-3.5" />
              Back
            </Button>
          </div>
        )}
        <div key={row.key} className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <Markdown content={content} className="text-sm" />
        </div>
        <div className="flex items-center gap-1.5 border-t border-border px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-xs text-subtle-foreground">
            {meta ?? `${content.length.toLocaleString()} characters`}
          </span>
          {row.kind === "star-draft" ? (
            <Button
              type="button"
              size="xs"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => activate(row)}
            >
              <Icon name="Star" className="size-3.5" />
              Star draft
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={starred}
                className={starred ? undefined : "text-muted-foreground"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggleStar(row)}
              >
                <Icon
                  name="Star"
                  className={cn("size-3.5", starred && "fill-current")}
                />
                {starred ? "Starred" : "Star"}
              </Button>
              <Button
                type="button"
                size="xs"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => activate(row)}
              >
                Insert
              </Button>
            </>
          )}
        </div>
      </div>
    );
  };

  const showList = twoPane || previewRow === undefined;

  return (
    <div ref={rootRef} className="flex flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <Icon
          name={isSlowSearch ? "Spinner" : "Search"}
          aria-label={isSlowSearch ? "Searching prompts" : undefined}
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground",
            isSlowSearch && "animate-spin",
          )}
        />
        <input
          autoFocus
          aria-label="Search prompts"
          aria-controls={showList ? "prompt-library-results" : undefined}
          placeholder="Search prompts"
          value={query}
          onChange={(event) => {
            setPreviewKey(null);
            setQuery(event.target.value);
            setHighlightedKey(null);
          }}
          onKeyDown={handleKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        <div
          role="radiogroup"
          aria-label="Search scope"
          className="flex shrink-0 items-center gap-0.5"
        >
          {availableScopes.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={option === scope}
              className={cn(
                "rounded px-1.5 py-0.5 text-xs",
                option === scope
                  ? "bg-state-active text-foreground"
                  : "text-muted-foreground hover:bg-state-hover",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => changeScope(option)}
            >
              {SCOPE_LABELS[option]}
            </button>
          ))}
        </div>
      </div>
      {error !== null ? (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs"
        >
          <Icon
            name="AlertCircle"
            className="size-3.5 shrink-0 text-destructive-text"
          />
          <span className="min-w-0 flex-1 text-destructive-text">{error}</span>
          <Button
            type="button"
            variant="soft"
            size="xs"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setActionError(null);
              reload();
            }}
          >
            {searchError === null ? "Refresh" : "Retry"}
          </Button>
        </div>
      ) : null}
      <div className="flex h-80 min-h-0">
        {showList ? (
          <div
            id="prompt-library-results"
            role="listbox"
            aria-label="Prompts"
            className={cn(
              "min-h-0 overflow-y-auto p-1",
              twoPane ? "w-2/5 shrink-0 border-r border-border" : "flex-1",
            )}
          >
            {result === null ? (
              error === null ? (
                <div
                  role="status"
                  className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
                >
                  <Icon
                    name="Spinner"
                    className="size-3.5 shrink-0 animate-spin text-subtle-foreground"
                  />
                  Loading prompts…
                </div>
              ) : null
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
                <span className="flex size-8 items-center justify-center rounded-full bg-state-hover text-muted-foreground">
                  <Icon
                    name={query.trim() === "" ? "Clock" : "Search"}
                    className="size-4"
                  />
                </span>
                <span className="text-sm font-medium text-foreground">
                  No prompts found
                </span>
                <span className="max-w-60 text-xs text-muted-foreground">
                  {query.trim() === ""
                    ? "Prompts you send show up here. Star one to keep it at the top."
                    : scope === "global" || !availableScopes.includes("global")
                      ? "Try a shorter or different word."
                      : "Try a different word, or switch to All to search every project."}
                </span>
              </div>
            ) : (
              rows.map((row, index) => (
                <Fragment key={row.key}>
                  {!ranked &&
                  row.kind !== "star-draft" &&
                  rows[index - 1]?.kind !== row.kind ? (
                    <SectionHeader>{sectionNames[row.kind]}</SectionHeader>
                  ) : null}
                  {renderRow(row, index)}
                </Fragment>
              ))
            )}
          </div>
        ) : null}
        {previewRow !== undefined ? renderPreview(previewRow) : null}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  const openPrompt = ({
    composer,
  }: {
    composer: ReturnType<typeof useComposer>;
  }) => {
    composer.experimental_openPopup(POPUP_ID);
  };

  app.composer.customize({
    id: POPUP_ID,
    experimental_popups: [
      { id: POPUP_ID, label: "Prompts…", component: PromptLibraryPopup },
    ],
    plusMenu: [
      {
        id: "open",
        label: "Prompts…",
        icon: "Clock",
        run: openPrompt,
      },
    ],
  });
  app.composer.experimental_registerCommand({
    id: "search-prompts",
    title: "Search prompts",
    defaultShortcut: { key: "r", control: true },
    run: openPrompt,
  });
});
