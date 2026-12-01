import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BranchPickerPopover,
  BranchPickerRow,
  BranchPickerSectionHeader,
} from "@omnyo/shared-ui/branch-picker-primitives";
import {
  definePluginApp,
  experimental_useBranches,
  useRpc,
  type JsonValue,
  type PluginEnvironmentProviderInputsProps,
} from "@omnyo/plugin-sdk/app";
import type { DiscoveredWorktree } from "./contract.js";
import { GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";
import type { WorktreeInputs, worktreeRpcContract } from "./server.js";

const DEFAULT_INPUTS: WorktreeInputs = { branch: { kind: "default" } };

const NEW_WORKTREE_LABEL = "New worktree";

const BRANCH_FROM_PREFIX = "Branch from:";

const REUSE_PREFIX = "Reuse:";

const EXISTING_WORKTREE_LABEL = "Existing worktree";

type WorktreeIntent = "new" | "existing";

function selectedBranchName(value: JsonValue | null): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const branch = value.branch;

  if (typeof branch !== "object" || branch === null || Array.isArray(branch)) {
    return null;
  }

  return branch.kind === "named" && typeof branch.name === "string"
    ? branch.name
    : null;
}

function selectedExistingPath(value: JsonValue | null): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  return value.kind === "existing" && typeof value.path === "string"
    ? value.path
    : null;
}

function worktreePathLabel(path: string): string {
  return path.split("/").filter(Boolean).slice(-2).join("/") || path;
}

function filterBranches(branches: readonly string[], query: string): string[] {
  const normalized = query.trim().toLowerCase();

  if (normalized.length === 0) return [...branches];

  return branches.filter((branch) => branch.toLowerCase().includes(normalized));
}

const WORKTREE_BRANCH_REFRESH_COOLDOWN_MS = 60_000;

const DEFAULT_BASE_CACHE_TTL_MS = 60_000;

const EXISTING_WORKTREES_CACHE_TTL_MS = 15_000;

const worktreeBranchRefreshAtByRpc = new WeakMap<object, Map<string, number>>();

const defaultBaseBranchCache = new WeakMap<
  object,
  Map<string, { branch: string | null; fetchedAt: number }>
>();

const existingWorktreesCache = new WeakMap<
  object,
  Map<string, { worktrees: readonly DiscoveredWorktree[]; fetchedAt: number }>
>();

function worktreeScopeKey(projectId: string, hostId: string | null): string {
  return `${projectId}\0${hostId ?? ""}`;
}

function canRefreshWorktreeBranches(
  rpc: object,
  projectId: string | null,
  hostId: string | null,
): boolean {
  if (projectId === null) return false;
  const key = worktreeScopeKey(projectId, hostId);
  const now = Date.now();

  const map =
    worktreeBranchRefreshAtByRpc.get(rpc) ?? new Map<string, number>();

  worktreeBranchRefreshAtByRpc.set(rpc, map);
  const last = map.get(key);

  if (last !== undefined && now - last < WORKTREE_BRANCH_REFRESH_COOLDOWN_MS) {
    return false;
  }

  map.set(key, now);

  return true;
}

function readCachedDefaultBase(
  rpc: object,
  projectId: string,
  hostId: string | null,
): string | null | undefined {
  const map = defaultBaseBranchCache.get(rpc);
  const key = worktreeScopeKey(projectId, hostId);
  const entry = map?.get(key);

  if (!entry) return undefined;

  if (Date.now() - entry.fetchedAt >= DEFAULT_BASE_CACHE_TTL_MS) {
    map?.delete(key);

    return undefined;
  }

  return entry.branch;
}

function readCachedExistingWorktrees(
  rpc: object,
  projectId: string,
  hostId: string,
): readonly DiscoveredWorktree[] | null {
  const map = existingWorktreesCache.get(rpc);
  const key = worktreeScopeKey(projectId, hostId);
  const entry = map?.get(key);

  if (!entry) return null;

  if (Date.now() - entry.fetchedAt >= EXISTING_WORKTREES_CACHE_TTL_MS) {
    map?.delete(key);

    return null;
  }

  return entry.worktrees;
}

function WorktreeInputsControl({
  projectId,
  target,
  value,
  onChange,
}: PluginEnvironmentProviderInputsProps) {
  const hostId = target.kind === "existing-host" ? target.hostId : null;
  const rpc = useRpc<typeof worktreeRpcContract>();

  const [worktreeResult, setWorktreeResult] = useState<{
    projectId: string;
    hostId: string;
    worktrees: readonly DiscoveredWorktree[];
    loading: boolean;
    error: boolean;
  } | null>(() => {
    if (projectId === null || hostId === null) return null;
    const cached = readCachedExistingWorktrees(rpc, projectId, hostId);

    return cached === null
      ? null
      : {
          projectId,
          hostId,
          worktrees: cached,
          loading: false,
          error: false,
        };
  });

  const worktreeRequest = useRef(0);

  const scopedWorktreeResult =
    worktreeResult?.projectId === projectId && worktreeResult?.hostId === hostId
      ? worktreeResult
      : null;

  const worktrees = scopedWorktreeResult?.worktrees ?? [];

  const [baseResult, setBaseResult] = useState<{
    projectId: string;
    hostId: string | null;
    branch: string | null;
  } | null>(() => {
    if (projectId === null) return null;
    const cached = readCachedDefaultBase(rpc, projectId, hostId);

    return cached === undefined ? null : { projectId, hostId, branch: cached };
  });

  const [baseRefresh, setBaseRefresh] = useState(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionsScrollRef = useRef<HTMLDivElement>(null);

  const existingPath = selectedExistingPath(value);
  const branchName = selectedBranchName(value);

  const selectedIntent: WorktreeIntent =
    existingPath === null ? "new" : "existing";

  const [intent, setIntent] = useState<WorktreeIntent>(selectedIntent);

  const branchState = experimental_useBranches({
    hostId,
    projectId,
    query: intent === "new" ? deferredQuery.trim().toLowerCase() : "",
  });

  useEffect(() => {
    if (value === null) onChange({ status: "ready", value: DEFAULT_INPUTS });
  }, [value, onChange]);

  const refreshWorktrees = useCallback(async () => {
    const request = ++worktreeRequest.current;

    if (projectId === null || hostId === null) {
      setWorktreeResult(null);

      return;
    }

    setWorktreeResult({
      projectId,
      hostId,
      worktrees: [],
      loading: true,
      error: false,
    });

    try {
      const result = await rpc.call("listExistingWorktrees", {
        projectId,
        hostId,
      });

      const map =
        existingWorktreesCache.get(rpc) ??
        new Map<
          string,
          { worktrees: readonly DiscoveredWorktree[]; fetchedAt: number }
        >();

      existingWorktreesCache.set(rpc, map);
      map.set(worktreeScopeKey(projectId, hostId), {
        worktrees: result.worktrees,
        fetchedAt: Date.now(),
      });

      if (request === worktreeRequest.current) {
        setWorktreeResult({
          projectId,
          hostId,
          worktrees: result.worktrees,
          loading: false,
          error: false,
        });
      }
    } catch {
      if (request === worktreeRequest.current)
        setWorktreeResult({
          projectId,
          hostId,
          worktrees: [],
          loading: false,
          error: true,
        });
    }
  }, [projectId, hostId, rpc]);

  useEffect(() => {
    return () => {
      worktreeRequest.current += 1;
    };
  }, [refreshWorktrees]);

  useEffect(() => {
    if (projectId === null || branchName !== null || existingPath !== null)
      return;

    if (baseRefresh === 0) {
      const cached = readCachedDefaultBase(rpc, projectId, hostId);

      if (cached !== undefined) {
        setBaseResult({ projectId, hostId, branch: cached });

        return;
      }
    }

    let active = true;
    void rpc
      .call("defaultBaseBranch", { projectId, hostId })
      .then((result) => {
        const map =
          defaultBaseBranchCache.get(rpc) ??
          new Map<string, { branch: string | null; fetchedAt: number }>();

        defaultBaseBranchCache.set(rpc, map);
        map.set(worktreeScopeKey(projectId, hostId), {
          branch: result.branch,
          fetchedAt: Date.now(),
        });

        if (active) setBaseResult({ projectId, hostId, branch: result.branch });
      })
      .catch(() => {
        if (active) setBaseResult({ projectId, hostId, branch: null });
      });

    return () => {
      active = false;
    };
  }, [projectId, hostId, branchName, existingPath, baseRefresh, rpc]);

  useEffect(() => {
    if (open) setIntent(selectedIntent);
  }, [open, selectedIntent]);

  useEffect(() => {
    if (optionsScrollRef.current) optionsScrollRef.current.scrollTop = 0;
  }, [intent, query]);

  const branchOptions = useMemo(
    () =>
      filterBranches(
        [...new Set([...branchState.branches, ...branchState.remoteBranches])],
        deferredQuery,
      ),
    [branchState.branches, branchState.remoteBranches, deferredQuery],
  );

  const worktreeOptions = worktrees.filter((worktree) =>
    [worktree.path, worktree.branch ?? ""].some((value) =>
      value.toLowerCase().includes(deferredQuery.trim().toLowerCase()),
    ),
  );

  const defaultBase =
    baseResult?.projectId === projectId && baseResult?.hostId === hostId
      ? baseResult.branch
      : null;

  const baseBranchLabel = branchName ?? defaultBase ?? "default";

  const triggerPrefix =
    existingPath === null ? BRANCH_FROM_PREFIX : REUSE_PREFIX;

  const triggerValue =
    existingPath === null ? baseBranchLabel : worktreePathLabel(existingPath);

  const triggerTitle =
    existingPath ?? `Create a worktree from ${baseBranchLabel}`;

  const updateOpen = (nextOpen: boolean) => {
    if (!nextOpen) setQuery("");
    else if (canRefreshWorktreeBranches(rpc, projectId, hostId)) {
      void branchState
        .refresh()
        .then(() => setBaseRefresh((value) => value + 1))
        .catch(() => undefined);
    }

    setOpen(nextOpen);
  };

  const submit = (next: WorktreeInputs) => {
    onChange({ status: "ready", value: next });
    updateOpen(false);
  };

  return (
    <BranchPickerPopover
      open={open}
      onOpenChange={updateOpen}
      disabled={projectId === null}
      triggerAriaLabel="Worktree"
      triggerTitle={triggerTitle}
      triggerPrefix={triggerPrefix}
      triggerValue={triggerValue}
      mobileTitle="Work in:"
      contentClassName="md:w-72"
      inputRef={inputRef}
      query={query}
      onQueryChange={setQuery}
      enterSelection={
        intent === "new"
          ? branchOptions[0]
          : worktreeOptions.find((worktree) => !worktree.prunable)?.path
      }
      onEnterSelection={(selection) =>
        submit(
          intent === "new"
            ? { branch: { kind: "named", name: selection } }
            : { kind: "existing", path: selection },
        )
      }
      searchAriaLabel={
        intent === "new" ? "Search branches" : "Search worktrees"
      }
      searchPlaceholder={
        intent === "new" ? "Search branches" : "Search worktrees"
      }
      scrollRef={optionsScrollRef}
    >
      <BranchPickerSectionHeader label="Work in:" sticky={false} />
      <BranchPickerRow
        icon="Plus"
        selected={intent === "new"}
        title="Create a worktree for this thread"
        onSelect={() => {
          setIntent("new");
          setQuery("");
        }}
      >
        <span className="min-w-0 flex-1 truncate">{NEW_WORKTREE_LABEL}</span>
      </BranchPickerRow>
      <BranchPickerRow
        icon="FolderGit"
        disabled={projectId === null || hostId === null}
        selected={intent === "existing"}
        title="Use a worktree you already have"
        onSelect={() => {
          setIntent("existing");
          setQuery("");
          void refreshWorktrees();
        }}
      >
        <span className="min-w-0 flex-1 truncate">
          {EXISTING_WORKTREE_LABEL}
        </span>
      </BranchPickerRow>
      <div className="my-1 h-px bg-border/60" />
      {intent === "new" ? (
        <>
          <BranchPickerSectionHeader label="Branch from:" />
          <BranchPickerRow
            icon="GitMerge"
            selected={existingPath === null && branchName === null}
            title="Use the repository's default branch"
            onSelect={() => submit(DEFAULT_INPUTS)}
          >
            <span className="min-w-0 flex-1 truncate">Default branch</span>
          </BranchPickerRow>
          {branchOptions.map((branch) => (
            <BranchPickerRow
              key={branch}
              icon="GitMerge"
              selected={branch === branchName}
              title={branch}
              onSelect={() =>
                submit({ branch: { kind: "named", name: branch } })
              }
            >
              <span className="min-w-0 flex-1 truncate">{branch}</span>
            </BranchPickerRow>
          ))}
          {branchOptions.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {branchState.isLoading
                ? "Loading branches..."
                : "No branches found."}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <BranchPickerSectionHeader label="Existing worktree:" />
          {worktreeOptions.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
              {scopedWorktreeResult?.loading
                ? "Loading worktrees..."
                : scopedWorktreeResult?.error
                  ? "Could not load worktrees. Select Existing worktree to retry."
                  : scopedWorktreeResult === null
                    ? "Select Existing worktree to load worktrees."
                    : worktrees.length === 0
                      ? "No existing worktrees found."
                      : "No matching worktrees found."}
            </p>
          ) : null}
          {worktreeOptions.map((worktree) => (
            <BranchPickerRow
              key={worktree.path}
              icon="FolderGit"
              selected={worktree.path === existingPath}
              disabled={worktree.prunable}
              title={worktree.path}
              onSelect={() => submit({ kind: "existing", path: worktree.path })}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="min-w-0 truncate text-left [direction:rtl]">
                  <bdi dir="ltr">{worktree.path}</bdi>
                </span>
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {worktree.branch ?? "Detached HEAD"}
                  {worktree.locked ? " · locked" : ""}
                  {worktree.prunable ? " · prunable" : ""}
                </span>
              </span>
            </BranchPickerRow>
          ))}
        </>
      )}
    </BranchPickerPopover>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_environmentProviderInputs({
    environmentProviderId: GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
    component: WorktreeInputsControl,
  });
});
