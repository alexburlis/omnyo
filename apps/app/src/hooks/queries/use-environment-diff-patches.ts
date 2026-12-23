import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import {
  DIFF_PATCH_MAX_PATHS_PER_REQUEST,
  type DiffPatchEntry,
  type EnvironmentDiffPatchResponse,
} from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import { assertNever, extractErrorMessage } from "@omnyo/domain/core-ui";
import {
  type PatchQueryIdentity,
  getDiffPatchEvictionGeneration,
  getDiffPatchFreshnessGeneration,
  isDiffPatchEntryFresh,
  pruneDiffPatchEntries,
  readDiffPatchEntry,
  retainDiffPatchQueries,
  writeDiffPatchEntry,
} from "../cache-owners/environment-diff-patch-cache-owner";
import { environmentDiffTargetKey } from "./query-keys";

const PATCH_REQUEST_DEBOUNCE_MS = 80;

type DiffPatchStatus = "idle" | "loading" | "loaded" | "error";

export interface DiffPatchState {
  status: DiffPatchStatus;
  patch?: string;
  truncated?: boolean;
  error?: string;
}

interface RequestDiffPatchPathsArgs {
  visible: string[];
  overscan: string[];
}

interface UseEnvironmentDiffPatchesArgs {
  target?: WorkspaceDiffTarget;
}

type RequestDiffPatchPaths = (args: RequestDiffPatchPathsArgs) => void;

type GetDiffPatchState = (path: string) => DiffPatchState;

export type RetryDiffPatchPath = (path: string) => void;

export type LoadDiffPatchPath = (path: string) => void;

type SeedDiffPatchEntries = (entries: DiffPatchEntry[]) => void;

type PruneDiffPatchEntries = (paths: readonly string[]) => void;

interface UseEnvironmentDiffPatchesResult {
  requestPaths: RequestDiffPatchPaths;
  getPatchState: GetDiffPatchState;
  retry: RetryDiffPatchPath;
  loadPath: LoadDiffPatchPath;
  seedInitialPatches: SeedDiffPatchEntries;
  prunePaths: PruneDiffPatchEntries;
}

const IDLE_STATE: DiffPatchState = { status: "idle" };

interface PendingPaths {
  visible: string[];
  overscan: string[];
}

type DiffPatchEntryState =
  | { kind: "loading"; generation: number; controller: AbortController }
  | { kind: "error"; generation: number; message: string };

function abortPatchStates(states: Map<string, DiffPatchEntryState>): void {
  const aborted = new Set<AbortController>();

  for (const entry of states.values()) {
    if (entry.kind === "loading" && !aborted.has(entry.controller)) {
      aborted.add(entry.controller);
      entry.controller.abort();
    }
  }

  states.clear();
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function dedupeOrderedPaths(args: PendingPaths): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const path of [...args.visible, ...args.overscan]) {
    if (seen.has(path)) {
      continue;
    }

    seen.add(path);
    ordered.push(path);
  }

  return ordered;
}

export function chunkPaths(paths: string[]): string[][] {
  const pages: string[][] = [];

  for (
    let index = 0;
    index < paths.length;
    index += DIFF_PATCH_MAX_PATHS_PER_REQUEST
  ) {
    pages.push(paths.slice(index, index + DIFF_PATCH_MAX_PATHS_PER_REQUEST));
  }

  return pages;
}

function patchPageError(
  response: EnvironmentDiffPatchResponse,
): string | undefined {
  switch (response.outcome) {
    case "available":
      return undefined;
    case "not_applicable":
      return response.message;
    case "unavailable":
      return response.failure.message;
    default: {
      const _exhaustive: never = response;

      return _exhaustive;
    }
  }
}

export function useEnvironmentDiffPatches(
  environmentId: string,
  { target }: UseEnvironmentDiffPatchesArgs,
): UseEnvironmentDiffPatchesResult {
  const queryClient = useQueryClient();

  const targetType = target?.type ?? null;
  const targetKey = environmentDiffTargetKey(target);
  const targetIdentity = `${targetType ?? "none"}:${targetKey ?? ""}`;

  const identity = useMemo<PatchQueryIdentity>(
    () => ({ environmentId, targetType, targetKey }),
    [environmentId, targetType, targetKey],
  );

  const [stateSnapshot, setStateSnapshot] = useState<
    ReadonlyMap<string, DiffPatchEntryState>
  >(() => new Map());

  const [, setPatchCacheRevision] = useState(0);

  const pendingPathsRef = useRef<PendingPaths>({
    visible: [],
    overscan: [],
  });

  const targetIdentityRef = useRef(targetIdentity);
  const stateRef = useRef<Map<string, DiffPatchEntryState>>(new Map());
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const commitStateUpdate = useCallback(
    (mutate: (states: Map<string, DiffPatchEntryState>) => boolean) => {
      if (mutate(stateRef.current)) {
        setStateSnapshot(new Map(stateRef.current));
      }
    },
    [],
  );

  useEffect(() => {
    targetIdentityRef.current = targetIdentity;
    pendingPathsRef.current = { visible: [], overscan: [] };

    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (stateRef.current.size > 0) {
      abortPatchStates(stateRef.current);
      setStateSnapshot(new Map());
    }
  }, [targetIdentity]);

  useEffect(() => {
    const states = stateRef.current;

    return () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }

      abortPatchStates(states);
    };
  }, []);

  useEffect(() => {
    if (!environmentId) {
      return;
    }

    return retainDiffPatchQueries({ queryClient, environmentId });
  }, [environmentId, queryClient]);

  const fetchPage = useCallback(
    async (
      paths: string[],
      generationTarget: string,
      freshnessGeneration: number,
      controller: AbortController,
    ) => {
      if (!environmentId || target === undefined) {
        return;
      }

      const evictionGeneration = getDiffPatchEvictionGeneration(environmentId);

      try {
        const response = await sdk.environments.diffPatch({
          environmentId,
          target,
          paths,
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return;
        }

        if (targetIdentityRef.current !== generationTarget) {
          return;
        }

        if (
          getDiffPatchEvictionGeneration(environmentId) !==
            evictionGeneration ||
          getDiffPatchFreshnessGeneration(environmentId) !== freshnessGeneration
        ) {
          commitStateUpdate((states) =>
            clearLoading(states, paths, freshnessGeneration, controller),
          );

          return;
        }

        if (response.outcome === "available") {
          const returnedPaths = new Set<string>();

          for (const entry of response.patches) {
            writeDiffPatchEntry({
              queryClient,
              identity,
              entry,
              freshnessGeneration,
            });
            returnedPaths.add(entry.path);
          }

          commitStateUpdate((states) =>
            settlePage({
              states,
              paths,
              loadingGeneration: freshnessGeneration,
              controller,
              returnedPaths,
            }),
          );
        } else {
          commitStateUpdate((states) =>
            settlePage({
              states,
              paths,
              loadingGeneration: freshnessGeneration,
              controller,
              error: patchPageError(response),
            }),
          );
        }
      } catch (caught) {
        if (isAbortError(caught) || controller.signal.aborted) {
          return;
        }

        if (targetIdentityRef.current !== generationTarget) {
          return;
        }

        if (
          getDiffPatchEvictionGeneration(environmentId) !==
            evictionGeneration ||
          getDiffPatchFreshnessGeneration(environmentId) !== freshnessGeneration
        ) {
          commitStateUpdate((states) =>
            clearLoading(states, paths, freshnessGeneration, controller),
          );

          return;
        }

        const message =
          extractErrorMessage(caught) ?? "Failed to load file diff";

        commitStateUpdate((states) =>
          settlePage({
            states,
            paths,
            loadingGeneration: freshnessGeneration,
            controller,
            error: message,
          }),
        );
      }
    },
    [environmentId, target, identity, queryClient, commitStateUpdate],
  );

  const dispatchPending = useCallback(() => {
    debounceTimerRef.current = null;

    if (!environmentId || target === undefined) {
      return;
    }

    if (targetIdentityRef.current !== targetIdentity) {
      return;
    }

    const ordered = dedupeOrderedPaths(pendingPathsRef.current);

    const currentFreshnessGeneration =
      getDiffPatchFreshnessGeneration(environmentId);

    const toFetch = ordered.filter((path) => {
      if (
        readDiffPatchEntry({ queryClient, identity, path }) !== undefined &&
        isDiffPatchEntryFresh({ queryClient, identity, path })
      ) {
        return false;
      }

      const existing = stateRef.current.get(path);

      if (existing && existing.generation >= currentFreshnessGeneration) {
        return false;
      }

      return true;
    });

    if (toFetch.length === 0) {
      return;
    }

    const pages = chunkPaths(toFetch).map((page) => ({
      page,
      controller: new AbortController(),
    }));

    commitStateUpdate((states) => {
      for (const { page, controller } of pages) {
        for (const path of page) {
          states.set(path, {
            kind: "loading",
            generation: currentFreshnessGeneration,
            controller,
          });
        }
      }

      return true;
    });

    for (const { page, controller } of pages) {
      void fetchPage(
        page,
        targetIdentity,
        currentFreshnessGeneration,
        controller,
      );
    }
  }, [
    environmentId,
    target,
    targetIdentity,
    identity,
    queryClient,
    fetchPage,
    commitStateUpdate,
  ]);

  const requestPaths = useCallback(
    (args: RequestDiffPatchPathsArgs) => {
      pendingPathsRef.current = {
        visible: args.visible,
        overscan: args.overscan,
      };

      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(
        dispatchPending,
        PATCH_REQUEST_DEBOUNCE_MS,
      );
    },
    [dispatchPending],
  );

  const loadPathNow = useCallback(
    (path: string) => {
      const generationTarget = targetIdentityRef.current;
      const loadingGeneration = getDiffPatchFreshnessGeneration(environmentId);
      const controller = new AbortController();

      commitStateUpdate((states) => {
        states.set(path, {
          kind: "loading",
          generation: loadingGeneration,
          controller,
        });

        return true;
      });
      void fetchPage([path], generationTarget, loadingGeneration, controller);
    },
    [environmentId, fetchPage, commitStateUpdate],
  );

  const retry = useCallback(
    (path: string) => {
      loadPathNow(path);
    },
    [loadPathNow],
  );

  const loadPath = useCallback(
    (path: string) => {
      const currentFreshnessGeneration =
        getDiffPatchFreshnessGeneration(environmentId);

      if (
        readDiffPatchEntry({ queryClient, identity, path }) !== undefined &&
        isDiffPatchEntryFresh({ queryClient, identity, path })
      ) {
        return;
      }

      const existing = stateRef.current.get(path);

      if (existing && existing.generation >= currentFreshnessGeneration) {
        return;
      }

      loadPathNow(path);
    },
    [environmentId, queryClient, identity, loadPathNow],
  );

  const getPatchState = useCallback(
    (path: string): DiffPatchState => {
      const cached = readDiffPatchEntry({ queryClient, identity, path });

      if (cached !== undefined) {
        return {
          status: "loaded",
          patch: cached.patch,
          truncated: cached.truncated,
        };
      }

      const entry = stateSnapshot.get(path);

      if (
        entry === undefined ||
        entry.generation !== getDiffPatchFreshnessGeneration(environmentId)
      ) {
        return IDLE_STATE;
      }

      switch (entry.kind) {
        case "loading":
          return { status: "loading" };
        case "error":
          return { status: "error", error: entry.message };
        default:
          return assertNever(entry);
      }
    },
    [queryClient, identity, stateSnapshot, environmentId],
  );

  const seedInitialPatches = useCallback(
    (entries: DiffPatchEntry[]) => {
      let changed = false;

      for (const entry of entries) {
        const previous = readDiffPatchEntry({
          queryClient,
          identity,
          path: entry.path,
        });

        if (
          previous?.patch !== entry.patch ||
          previous.truncated !== entry.truncated
        ) {
          changed = true;
        }

        writeDiffPatchEntry({ queryClient, identity, entry });
      }

      if (changed) {
        setPatchCacheRevision((revision) => revision + 1);
      }
    },
    [queryClient, identity],
  );

  const prunePaths = useCallback(
    (paths: readonly string[]) => {
      pruneDiffPatchEntries({ queryClient, identity, paths });
    },
    [queryClient, identity],
  );

  return {
    requestPaths,
    getPatchState,
    retry,
    loadPath,
    seedInitialPatches,
    prunePaths,
  };
}

const MISSING_PATCH_MESSAGE = "No diff was available for this file.";

interface SettlePageArgs {
  states: Map<string, DiffPatchEntryState>;
  paths: string[];
  loadingGeneration: number;
  controller: AbortController;
  error?: string;
  returnedPaths?: ReadonlySet<string>;
}

function settlePage({
  states,
  paths,
  loadingGeneration,
  controller,
  error,
  returnedPaths,
}: SettlePageArgs): boolean {
  let changed = false;

  for (const path of paths) {
    const existing = states.get(path);

    const ownsLoading =
      existing?.kind === "loading" &&
      existing.generation === loadingGeneration &&
      existing.controller === controller;

    if (!ownsLoading) {
      continue;
    }

    changed = true;

    if (error !== undefined) {
      states.set(path, {
        kind: "error",
        generation: loadingGeneration,
        message: error,
      });
    } else if (returnedPaths !== undefined && !returnedPaths.has(path)) {
      states.set(path, {
        kind: "error",
        generation: loadingGeneration,
        message: MISSING_PATCH_MESSAGE,
      });
    } else {
      states.delete(path);
    }
  }

  return changed;
}

function clearLoading(
  states: Map<string, DiffPatchEntryState>,
  paths: string[],
  loadingGeneration: number,
  controller: AbortController,
): boolean {
  let changed = false;

  for (const path of paths) {
    const existing = states.get(path);

    if (
      existing?.kind === "loading" &&
      existing.generation === loadingGeneration &&
      existing.controller === controller
    ) {
      states.delete(path);
      changed = true;
    }
  }

  return changed;
}
