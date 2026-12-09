import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  useRealtime,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { assertNever } from "../assert-never.js";
import type { githubRpcContract } from "../server.js";
import { SyncNotice } from "./sync-notice.js";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";

type Catalog = PluginRpcResult<(typeof githubRpcContract)["repositorySettings"]>;

type Filter = "all" | "included" | "excluded";

type RepoSettingsState =
  | { kind: "loading" }
  | { kind: "failed"; error: string }
  | { kind: "ready"; catalog: Catalog; error: string | null }
  | { kind: "refreshing"; catalog: Catalog }
  | { kind: "saving"; catalog: Catalog; repo: string; pendingReload: boolean };

function catalogOf(state: RepoSettingsState): Catalog | null {
  switch (state.kind) {
    case "loading":
    case "failed":
      return null;
    case "ready":
    case "refreshing":
    case "saving":
      return state.catalog;
    default:
      return assertNever(state);
  }
}

function errorOf(state: RepoSettingsState): string | null {
  switch (state.kind) {
    case "loading":
    case "refreshing":
    case "saving":
      return null;
    case "failed":
    case "ready":
      return state.error;
    default:
      return assertNever(state);
  }
}

export function RepositorySettings() {
  const rpc = useRpc<typeof githubRpcContract>();
  const [state, setState] = useState<RepoSettingsState>({ kind: "loading" });
  const stateRef = useRef<RepoSettingsState>(state);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  const commitState = useCallback((next: RepoSettingsState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const load = useCallback(
    async (refresh = false) => {
      const currentReq = ++requestRef.current;
      const prev = stateRef.current;
      const existingCatalog = catalogOf(prev);

      if (existingCatalog !== null) {
        commitState({ kind: "refreshing", catalog: existingCatalog });
      } else {
        commitState({ kind: "loading" });
      }

      try {
        const next = await rpc.call("repositorySettings", { refresh });

        if (!mountedRef.current || currentReq !== requestRef.current) return;
        commitState({ kind: "ready", catalog: next, error: null });
      } catch (cause) {
        if (!mountedRef.current || currentReq !== requestRef.current) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        const latestCatalog = catalogOf(stateRef.current);

        if (latestCatalog !== null) {
          commitState({ kind: "ready", catalog: latestCatalog, error: message });
        } else {
          commitState({ kind: "failed", error: message });
        }
      }
    },
    [rpc, commitState],
  );

  useEffect(() => {
    mountedRef.current = true;
    void load();

    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [load]);

  useRealtime("data-changed", () => {
    const current = stateRef.current;

    if (current.kind === "saving") {
      commitState({ ...current, pendingReload: true });

      return;
    }

    void load();
  });

  async function toggle(repo: Catalog["repos"][number]) {
    const current = stateRef.current;

    if (current.kind !== "ready") return;
    commitState({
      kind: "saving",
      catalog: current.catalog,
      repo: repo.repo,
      pendingReload: false,
    });

    try {
      await rpc.call("setRepoExcluded", { repo: repo.repo, excluded: !repo.excluded });

      if (!mountedRef.current) return;
      const latest = stateRef.current;
      const baseCatalog = latest.kind === "saving" ? latest.catalog : current.catalog;

      const updatedRepos: Catalog["repos"] = [];

      for (const entry of baseCatalog.repos) {
        const updated = entry.repo === repo.repo ? { ...entry, excluded: !repo.excluded } : entry;

        if (updated.available || updated.excluded) updatedRepos.push(updated);
      }

      const nextCatalog: Catalog = { ...baseCatalog, repos: updatedRepos };
      commitState({ kind: "ready", catalog: nextCatalog, error: null });
      void load();
    } catch (cause) {
      if (!mountedRef.current) return;
      const latest = stateRef.current;
      const baseCatalog = latest.kind === "saving" ? latest.catalog : current.catalog;
      commitState({
        kind: "ready",
        catalog: baseCatalog,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const catalog = catalogOf(state);
  const error = errorOf(state);
  const loading = state.kind === "loading" || state.kind === "refreshing";
  const pending = state.kind === "saving" ? state.repo : null;

  const repos = catalog?.repos ?? [];
  const included = repos.filter((repo) => !repo.excluded).length;
  const projects = new Map(catalog?.projects.map((project) => [project.id, project.name]) ?? []);
  const needle = query.trim().toLowerCase();

  const visible = repos.filter((repo) => {
    if (filter === "included" && repo.excluded) return false;

    if (filter === "excluded" && !repo.excluded) return false;
    const project = repo.projectId === null ? "" : (projects.get(repo.projectId) ?? "");

    return `${repo.repo} ${project}`.toLowerCase().includes(needle);
  });

  const filters: { value: Filter; label: string; count: number }[] = [
    { value: "all", label: "All", count: repos.length },
    { value: "included", label: "Included", count: included },
    { value: "excluded", label: "Excluded", count: repos.length - included },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1" aria-label="Repository inclusion filters">
          {filters.map((choice) => (
            <Button
              key={choice.value}
              type="button"
              size="sm"
              variant={filter === choice.value ? "secondary" : "ghost"}
              className="rounded-full"
              aria-pressed={filter === choice.value}
              onClick={() => setFilter(choice.value)}
            >
              {choice.label} ({choice.count})
            </Button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          aria-label="Refresh repositories"
          disabled={loading || pending !== null}
          onClick={() => {
            void load(true);
          }}
        >
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      <Input
        aria-label="Search repositories"
        placeholder="Search repositories or projects…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {error !== null && (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      )}
      {catalog === null ? null : (
        <SyncNotice
          scope="discovery"
          warnings={catalog.warnings}
          notices={[]}
          error={null}
          loaded
        />
      )}
      {catalog === null ? (
        <p className="py-4 text-sm text-muted-foreground">
          {loading ? "Loading repositories…" : "Could not load repositories."}
        </p>
      ) : (
        <div className="max-h-[28rem] space-y-1 overflow-y-auto pr-1" aria-label="Repositories">
          {visible.map((repo) => (
            <ResourceContextMenu
              key={repo.repo}
              label={repo.repo}
              items={[
                {
                  label: repo.excluded ? "Include repository" : "Exclude repository",
                  disabled: pending !== null,
                  onSelect: () => {
                    void toggle(repo);
                  },
                },
                {
                  label: "Copy repository name",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: repo.repo }),
                },
              ]}
            >
              <Button
                type="button"
                variant="ghost"
                role="switch"
                aria-label={`Include ${repo.repo}`}
                aria-checked={!repo.excluded}
                disabled={pending !== null}
                className="h-auto min-h-14 w-full justify-between gap-3 rounded-md border border-border px-3 py-2 text-left whitespace-normal"
                onClick={() => {
                  void toggle(repo);
                }}
              >
                <span className="min-w-0">
                  <span className="block break-all text-sm font-medium">{repo.repo}</span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {!repo.available
                      ? "No longer tracked"
                      : repo.projectId === null
                        ? "Extra repository"
                        : projects.get(repo.projectId)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-xs font-normal text-muted-foreground">
                    {pending === repo.repo ? "Saving…" : repo.excluded ? "Excluded" : "Included"}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`flex h-5 w-9 items-center rounded-full p-0.5 transition-colors duration-250 ${repo.excluded ? "bg-muted" : "bg-primary"}`}
                  >
                    <span
                      className={`h-4 w-4 rounded-full bg-background shadow-sm transition-transform duration-250 ease-in-out ${repo.excluded ? "translate-x-0" : "translate-x-4"}`}
                    />
                  </span>
                </span>
              </Button>
            </ResourceContextMenu>
          ))}
          {visible.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">
              {repos.length === 0 ? "No repositories found." : "No repositories match."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
