import { NAVIGATION_ICONS } from "@/components/ui/navigation-icons";
import { ChatBot, messageBot, ProposalBanner } from "./bot-chat.js";
import { BotProfiles } from "./bot-profiles.js";
import {
  AutomationAuthoring,
  WorkflowCopies,
  WorkflowIntake,
  WorkflowSetupReturn,
} from "./workflow-panel";
import { starterComposer, ReportPanel } from "./src/recipe-chooser.js";
import { composerCustomization, CREATE_AUTOMATION_PROMPT } from "./composer";
import { ThreadAutomationSchedule } from "./thread-automation-schedule";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import type { automationRpcContract } from "./src/rpc.js";
import { toast } from "sonner";
import type {
  AutomationDetailReadResult,
  AutomationDetailResponse,
  AutomationResponse,
  AgentExecutionUpdate,
  AutomationRunListResponse,
  AutomationRunResponse,
  AutomationsOverviewResponse,
} from "./src/rpc-types";
import { LunaPanel } from "./src/luna-brief";
import { BotAccessPanel } from "./src/bot-access-review";
import {
  PrivateAskPanel,
  PrivateStatusBanner,
  privateAskPanel,
  openPrivateAsk,
  openReport,
  reportPanel,
} from "./bot-home-picker";
import { BotHome } from "./bot-home";
import { BotSchedulePanel } from "./src/bot-schedule-panel.js";
import { SuggestionsPanel } from "./src/bot-suggestion-inbox.js";
import {
  BotHandoffInteraction,
  BotHandoffPanel,
} from "./src/bot-handoff-panel";
import { BotsSidebar } from "./bots-sidebar";
import { WebhookPanel } from "./src/bot-webhook-panel.js";
import { ConnectorReply } from "./src/bot-connector-reply.js";
import { AutomationDetailView } from "./detail-view";
import {
  AutomationOverviewView,
  automationProjectLabel,
  type AutomationCollectionMode,
} from "./overview-view";
import { PERSONAL_PROJECT_ID } from "./lib/format-schedule";
import { buildAutomationEditThreadPrompt } from "./lib/edit-prompt";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResourceListState } from "@/components/ui/resource-list";
import { cn } from "@/lib/utils";

const PANEL_PATH = "automations";

type OverviewEntry = AutomationsOverviewResponse["automations"][number];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface DetailRoute {
  projectId: string;
  automationId: string;
}

interface DeleteTarget {
  route: DetailRoute;
  name: string;
}

interface ParsedDetailRoute {
  route: DetailRoute;
  editing: boolean;
}

function parseSubPath(subPath: string): ParsedDetailRoute | null {
  const parts = subPath.split("/").filter((p) => p.length > 0);

  if (parts.length === 2 || (parts.length === 3 && parts[2] === "edit")) {
    return {
      route: { projectId: parts[0], automationId: parts[1] },
      editing: parts[2] === "edit",
    };
  }

  return null;
}

interface AutomationSignal {
  projectId: string;
  kind: "automations-changed" | "automation-runs-changed";
}

function asSignal(payload: unknown): AutomationSignal | null {
  if (payload === null || typeof payload !== "object") return null;
  const record = payload as { projectId?: unknown; kind?: unknown };

  if (
    typeof record.projectId !== "string" ||
    (record.kind !== "automations-changed" &&
      record.kind !== "automation-runs-changed")
  ) {
    return null;
  }

  return { projectId: record.projectId, kind: record.kind };
}

let lastOverviewEntries: OverviewEntry[] | null = null;

function patchLastOverviewEntries(
  updater: (entries: OverviewEntry[]) => OverviewEntry[],
): void {
  if (lastOverviewEntries !== null) {
    lastOverviewEntries = updater(lastOverviewEntries);
  }
}

function sameRoute(entry: OverviewEntry, route: DetailRoute): boolean {
  return (
    entry.automation.projectId === route.projectId &&
    entry.automation.id === route.automationId
  );
}

function useOverview(): {
  entries: OverviewEntry[] | null;
  error: string | null;
  refetch: () => void;
  updateEntries: (
    updater: (entries: OverviewEntry[]) => OverviewEntry[],
  ) => void;
  beginMutation: () => number;
  endMutation: () => void;
  currentGen: () => number;
} {
  const rpc = useRpc<typeof automationRpcContract>();

  const [state, setState] = useState<{
    entries: OverviewEntry[] | null;
    error: string | null;
  }>(() => ({ entries: lastOverviewEntries, error: null }));

  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestInFlightRef = useRef(false);
  const trailingRefetchRef = useRef(false);
  const mutationGenRef = useRef(0);
  const inFlightMutationsRef = useRef(0);

  const updateEntries = useCallback(
    (updater: (entries: OverviewEntry[]) => OverviewEntry[]) => {
      setState((current) => {
        if (current.entries === null) return current;
        const next = updater(current.entries);
        lastOverviewEntries = next;

        return { ...current, entries: next };
      });
    },
    [],
  );

  const beginMutation = useCallback(() => {
    inFlightMutationsRef.current += 1;

    return (mutationGenRef.current += 1);
  }, []);

  const endMutation = useCallback(() => {
    inFlightMutationsRef.current = Math.max(
      0,
      inFlightMutationsRef.current - 1,
    );
  }, []);

  const currentGen = useCallback(() => mutationGenRef.current, []);

  const runRefetch = useCallback(
    function requestOverview(showLoading: boolean) {
      if (requestInFlightRef.current) {
        trailingRefetchRef.current = true;

        return;
      }

      requestInFlightRef.current = true;
      const startedGen = mutationGenRef.current;
      const blank = showLoading && lastOverviewEntries === null;

      if (blank) {
        setState({ entries: null, error: null });
      }

      rpc
        .call("automations_overview")
        .then(
          (result) => {
            if (
              inFlightMutationsRef.current > 0 ||
              mutationGenRef.current !== startedGen
            ) {
              return;
            }

            const data = result as AutomationsOverviewResponse;
            lastOverviewEntries = data.automations;
            setState({ entries: data.automations, error: null });
          },
          (error: unknown) =>
            setState((current) =>
              !blank && current.entries !== null
                ? current
                : { entries: null, error: errorText(error) },
            ),
        )
        .finally(() => {
          requestInFlightRef.current = false;

          if (trailingRefetchRef.current) {
            trailingRefetchRef.current = false;
            requestOverview(false);
          }
        });
    },
    [rpc],
  );

  const refetch = useCallback(() => runRefetch(true), [runRefetch]);

  useEffect(() => {
    refetch();
  }, [refetch]);
  useEffect(
    () => () => {
      if (refetchTimerRef.current !== null) {
        clearTimeout(refetchTimerRef.current);
      }
    },
    [],
  );

  const scheduleRefetch = useCallback(() => {
    if (requestInFlightRef.current) {
      trailingRefetchRef.current = true;

      return;
    }

    if (refetchTimerRef.current !== null) return;
    refetchTimerRef.current = setTimeout(() => {
      refetchTimerRef.current = null;
      runRefetch(false);
    }, 75);
  }, [runRefetch]);

  useRealtime("automations", (payload) => {
    if (asSignal(payload) !== null) scheduleRefetch();
  });

  return {
    ...state,
    refetch,
    updateEntries,
    beginMutation,
    endMutation,
    currentGen,
  };
}

function useAutomation(route: DetailRoute): {
  automation: AutomationDetailReadResult | null;
  error: string | null;
  refetch: () => void;
  setOptimistic: (
    updater: (
      current: AutomationDetailReadResult | null,
    ) => AutomationDetailReadResult | null,
  ) => void;
  beginMutation: () => number;
  endMutation: () => void;
  currentGen: () => number;
} {
  const rpc = useRpc<typeof automationRpcContract>();
  const { projectId, automationId } = route;

  const [state, setState] = useState<{
    automation: AutomationDetailReadResult | null;
    error: string | null;
  }>({ automation: null, error: null });

  const requestRef = useRef(0);
  const mutationGenRef = useRef(0);
  const inFlightMutationsRef = useRef(0);

  const setOptimistic = useCallback(
    (
      updater: (
        current: AutomationDetailReadResult | null,
      ) => AutomationDetailReadResult | null,
    ) => {
      setState((current) => ({
        ...current,
        automation: updater(current.automation),
      }));
    },
    [],
  );

  const beginMutation = useCallback(() => {
    inFlightMutationsRef.current += 1;

    return (mutationGenRef.current += 1);
  }, []);

  const endMutation = useCallback(() => {
    inFlightMutationsRef.current = Math.max(
      0,
      inFlightMutationsRef.current - 1,
    );
  }, []);

  const currentGen = useCallback(() => mutationGenRef.current, []);

  const refetch = useCallback(() => {
    const requestId = ++requestRef.current;
    const startedGen = mutationGenRef.current;
    setState((current) => ({ ...current, error: null }));
    rpc.call("automations_get", { projectId, automationId }).then(
      (result) => {
        if (requestRef.current !== requestId) return;

        if (
          inFlightMutationsRef.current > 0 ||
          mutationGenRef.current !== startedGen
        ) {
          return;
        }

        setState({ automation: result, error: null });
      },
      (error: unknown) => {
        if (requestRef.current !== requestId) return;
        setState({ automation: null, error: errorText(error) });
      },
    );
  }, [rpc, projectId, automationId]);

  useEffect(() => {
    setState({ automation: null, error: null });
    refetch();

    return () => {
      requestRef.current += 1;
    };
  }, [refetch]);
  useRealtime("automations", (payload) => {
    const signal = asSignal(payload);

    if (signal !== null && signal.projectId === projectId) refetch();
  });

  return {
    ...state,
    refetch,
    setOptimistic,
    beginMutation,
    endMutation,
    currentGen,
  };
}

interface RunsState {
  runs: AutomationRunResponse[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

function useRuns(route: DetailRoute): RunsState & {
  loadMore: () => void;
  retry: () => void;
  prependOptimisticRun: (run: AutomationRunResponse) => void;
  removeRun: (runId: string) => void;
} {
  const rpc = useRpc<typeof automationRpcContract>();
  const { projectId, automationId } = route;

  const [state, setState] = useState<RunsState>({
    runs: [],
    nextCursor: null,
    loading: true,
    loadingMore: false,
    error: null,
  });

  const requestRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);

  const prependOptimisticRun = useCallback((run: AutomationRunResponse) => {
    setState((prev) => ({
      ...prev,
      loading: false,
      runs: [run, ...prev.runs],
    }));
  }, []);

  const removeRun = useCallback((runId: string) => {
    setState((prev) => ({
      ...prev,
      runs: prev.runs.filter((entry) => entry.id !== runId),
    }));
  }, []);

  const loadFirstPage = useCallback(() => {
    const requestId = ++requestRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    rpc.call("automations_runs", { projectId, automationId }).then(
      (result) => {
        if (requestRef.current !== requestId) return;
        const page = result as AutomationRunListResponse;
        setState({
          runs: page.runs,
          nextCursor: page.nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
        });
      },
      (error: unknown) => {
        if (requestRef.current !== requestId) return;
        setState({
          runs: [],
          nextCursor: null,
          loading: false,
          loadingMore: false,
          error: errorText(error),
        });
      },
    );
  }, [rpc, projectId, automationId]);

  const loadMore = useCallback(() => {
    if (
      state.nextCursor === null ||
      state.loadingMore ||
      loadMoreInFlightRef.current
    ) {
      return;
    }

    const cursor = state.nextCursor;
    const requestId = requestRef.current;
    loadMoreInFlightRef.current = true;
    setState((prev) => ({ ...prev, loadingMore: true }));
    rpc
      .call("automations_runs", { projectId, automationId, cursor })
      .then(
        (result) => {
          if (requestRef.current !== requestId) return;
          const page = result as AutomationRunListResponse;
          setState((current) => ({
            ...current,
            runs: [...current.runs, ...page.runs],
            nextCursor: page.nextCursor,
            loadingMore: false,
          }));
        },
        (error: unknown) => {
          if (requestRef.current !== requestId) return;
          toast.error(errorText(error));
          setState((current) => ({ ...current, loadingMore: false }));
        },
      )
      .finally(() => {
        loadMoreInFlightRef.current = false;
      });
  }, [rpc, projectId, automationId, state.nextCursor, state.loadingMore]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);
  useRealtime("automations", (payload) => {
    const signal = asSignal(payload);

    if (
      signal !== null &&
      signal.kind === "automation-runs-changed" &&
      signal.projectId === projectId
    ) {
      loadFirstPage();
    }
  });

  return {
    ...state,
    loadMore,
    retry: loadFirstPage,
    prependOptimisticRun,
    removeRun,
  };
}

function useMutations() {
  const rpc = useRpc<typeof automationRpcContract>();

  type MutationMethod =
    | "automations_pause"
    | "automations_resume"
    | "automations_run"
    | "automations_delete";

  const call = useCallback(
    <M extends MutationMethod>(method: M, route: DetailRoute) =>
      rpc.call(method, route),
    [rpc],
  );

  return {
    pause: (route: DetailRoute) => call("automations_pause", route),
    resume: (route: DetailRoute) => call("automations_resume", route),
    run: (route: DetailRoute) => call("automations_run", route),
    delete: (route: DetailRoute) => call("automations_delete", route),
    update: (route: DetailRoute, agent: AgentExecutionUpdate) =>
      rpc.call("automations_update", { ...route, agent }),
  };
}

function DeleteAutomationDialog({
  open,
  onOpenChange,
  name,
  pending,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <>
            <DialogHeader>
              <DialogTitle>Delete automation?</DialogTitle>
              <DialogDescription>
                &ldquo;{name}&rdquo; and its run history will be permanently
                removed.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={onCancel}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={onConfirm}
              >
                Delete
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OverviewView({
  onOpenDetail,
  activeMode,
  onModeChange,
  libraryProjectId,
}: {
  onOpenDetail: (route: DetailRoute, options?: { editing?: boolean }) => void;
  activeMode: AutomationCollectionMode;
  onModeChange: (mode: AutomationCollectionMode) => void;
  libraryProjectId?: string;
}) {
  const navigate = experimental_useAppNavigate();

  const {
    entries,
    error,
    refetch,
    updateEntries,
    beginMutation,
    endMutation,
    currentGen,
  } = useOverview();

  const mutations = useMutations();
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const latestGenByIdRef = useRef(new Map<string, number>());

  const changeEnabled = useCallback(
    (enabled: boolean, route: DetailRoute) => {
      const method = enabled ? "resume" : "pause";
      const key = `${route.projectId}:${route.automationId}`;
      const gen = beginMutation();
      latestGenByIdRef.current.set(key, gen);
      const previous = entries?.find((entry) => sameRoute(entry, route));

      updateEntries((current) =>
        current.map((entry) =>
          sameRoute(entry, route) && !("problem" in entry.automation)
            ? {
                ...entry,
                automation: {
                  ...entry.automation,
                  enabled,
                  ...(enabled ? { lastError: null } : { nextRunAt: null }),
                },
              }
            : entry,
        ),
      );

      void mutations[method](route)
        .then(
          (updated) => {
            if (latestGenByIdRef.current.get(key) === gen) {
              updateEntries((current) =>
                current.map((entry) =>
                  sameRoute(entry, route)
                    ? { ...entry, automation: updated }
                    : entry,
                ),
              );
            }
          },
          (rpcError: unknown) => {
            if (
              previous !== undefined &&
              latestGenByIdRef.current.get(key) === gen
            ) {
              updateEntries((current) =>
                current.map((entry) =>
                  sameRoute(entry, route) ? previous : entry,
                ),
              );
            }

            toast.error(
              `Failed to ${method} automation: ${errorText(rpcError)}`,
            );
          },
        )
        .finally(() => {
          endMutation();
        });
    },
    [beginMutation, endMutation, entries, mutations, updateEntries],
  );

  const runNow = useCallback(
    (route: DetailRoute) => {
      const key = `${route.projectId}:${route.automationId}`;
      const gen = beginMutation();
      latestGenByIdRef.current.set(key, gen);
      const previous = entries?.find((entry) => sameRoute(entry, route));

      updateEntries((current) =>
        current.map((entry) =>
          sameRoute(entry, route) && !("problem" in entry.automation)
            ? {
                ...entry,
                automation: {
                  ...entry.automation,
                  lastRunStatus: "running",
                  lastError: null,
                },
              }
            : entry,
        ),
      );

      void mutations
        .run(route)
        .catch((rpcError: unknown) => {
          if (
            previous !== undefined &&
            latestGenByIdRef.current.get(key) === gen
          ) {
            updateEntries((current) =>
              current.map((entry) =>
                sameRoute(entry, route) ? previous : entry,
              ),
            );
          }

          toast.error(`Failed to run automation: ${errorText(rpcError)}`);
        })
        .finally(() => {
          endMutation();
        });
    },
    [beginMutation, endMutation, entries, mutations, updateEntries],
  );

  const requestDelete = useCallback((route: DetailRoute, name: string) => {
    setDeleteTarget({ route, name });
  }, []);

  const closeDelete = useCallback(() => {
    setDeleteTarget(null);
  }, []);

  const confirmDelete = useCallback(() => {
    if (deleteTarget === null) return;
    const target = deleteTarget;
    const gen = beginMutation();

    const index =
      entries?.findIndex((entry) => sameRoute(entry, target.route)) ?? -1;

    const previous = index >= 0 ? entries?.[index] : undefined;

    setDeleteTarget(null);
    updateEntries((current) =>
      current.filter((entry) => !sameRoute(entry, target.route)),
    );

    void mutations
      .delete(target.route)
      .then(
        () => {
          if (currentGen() === gen) {
            refetch();
          }
        },
        (rpcError: unknown) => {
          if (previous !== undefined) {
            updateEntries((current) => {
              if (current.some((entry) => sameRoute(entry, target.route))) {
                return current;
              }

              const next = [...current];

              const insertAt =
                index >= 0 && index <= next.length ? index : next.length;

              next.splice(insertAt, 0, previous);

              return next;
            });
          }

          toast.error(`Failed to delete automation: ${errorText(rpcError)}`);
        },
      )
      .finally(() => {
        endMutation();
      });
  }, [
    beginMutation,
    currentGen,
    deleteTarget,
    endMutation,
    entries,
    mutations,
    refetch,
    updateEntries,
  ]);

  const createViaChat = useCallback(
    (prompt?: string) => {
      navigate.toCompose({
        focusPrompt: true,
        initialPrompt: prompt ?? CREATE_AUTOMATION_PROMPT,
      });
    },
    [navigate],
  );

  return (
    <>
      <AutomationOverviewView
        entries={entries}
        error={error}
        onRetry={refetch}
        onOpenDetail={onOpenDetail}
        onEnabledChange={changeEnabled}
        onRunNow={runNow}
        onDelete={requestDelete}
        onCreateViaChat={createViaChat}
        activeMode={activeMode}
        onModeChange={onModeChange}
        libraryProjectId={libraryProjectId}
      />
      <DeleteAutomationDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
        name={deleteTarget?.name ?? ""}
        pending={false}
        onConfirm={confirmDelete}
        onCancel={closeDelete}
      />
    </>
  );
}

function DetailView({
  route,
  initialEditing,
  onBack,
}: {
  route: DetailRoute;
  initialEditing: boolean;
  onBack: () => void;
}) {
  const navigate = experimental_useAppNavigate();

  const {
    automation,
    error,
    refetch,
    setOptimistic,
    beginMutation,
    endMutation,
    currentGen,
  } = useAutomation(route);

  const [editingRequested, setEditingRequested] = useState(initialEditing);
  const overviewState = useOverview();
  const runsState = useRuns(route);
  const mutations = useMutations();
  const [deleteOpen, setDeleteOpen] = useState(false);

  const openThread = useCallback(
    (threadId: string) =>
      navigate.toThread(threadId, { experimental_userInitiated: true }),
    [navigate],
  );

  const editViaThread = useCallback(
    (target: AutomationResponse) => {
      navigate.toCompose({
        focusPrompt: true,
        initialPrompt: buildAutomationEditThreadPrompt({
          name: target.name,
          projectId: route.projectId,
          automationId: route.automationId,
        }),
      });
    },
    [navigate, route],
  );

  const runAction = useCallback(
    (method: "pause" | "resume" | "run") => {
      const previous = automation;
      const gen = beginMutation();

      if (previous !== null && !("problem" in previous)) {
        if (method === "pause" || method === "resume") {
          const enabled = method === "resume";
          setOptimistic((current) =>
            current && !("problem" in current)
              ? {
                  ...current,
                  enabled,
                  ...(enabled ? { lastError: null } : { nextRunAt: null }),
                }
              : current,
          );
          patchLastOverviewEntries((entries) =>
            entries.map((entry) =>
              sameRoute(entry, route) && !("problem" in entry.automation)
                ? {
                    ...entry,
                    automation: {
                      ...entry.automation,
                      enabled,
                      ...(enabled ? { lastError: null } : { nextRunAt: null }),
                    },
                  }
                : entry,
            ),
          );
        } else {
          setOptimistic((current) =>
            current && !("problem" in current)
              ? { ...current, lastRunStatus: "running", lastError: null }
              : current,
          );
          patchLastOverviewEntries((entries) =>
            entries.map((entry) =>
              sameRoute(entry, route) && !("problem" in entry.automation)
                ? {
                    ...entry,
                    automation: {
                      ...entry.automation,
                      lastRunStatus: "running",
                      lastError: null,
                    },
                  }
                : entry,
            ),
          );
        }
      }

      const optimisticRunId =
        method === "run" ? `optimistic_run_${gen}_${Date.now()}` : null;

      if (
        optimisticRunId !== null &&
        previous !== null &&
        !("problem" in previous)
      ) {
        const now = Date.now();
        runsState.prependOptimisticRun({
          id: optimisticRunId,
          automationId: previous.id,
          runMode: previous.execution.mode,
          threadId: null,
          status: "running",
          trigger: "manual",
          skipReason: null,
          error: null,
          output: null,
          exitCode: null,
          scheduledFor: now,
          startedAt: now,
          finishedAt: null,
        });
      }

      void mutations[method](route)
        .then(
          (result) => {
            if (method !== "run" && currentGen() === gen) {
              const updated = result as AutomationResponse;
              setOptimistic((current) =>
                current && !("problem" in current)
                  ? {
                      ...current,
                      enabled: updated.enabled,
                      nextRunAt: updated.nextRunAt,
                      lastError: updated.lastError,
                      updatedAt: updated.updatedAt,
                    }
                  : current,
              );
            }
          },
          (rpcError: unknown) => {
            if (currentGen() === gen && previous !== null) {
              setOptimistic(() => previous);
              patchLastOverviewEntries((entries) =>
                entries.map((entry) =>
                  sameRoute(entry, route) && !("problem" in previous)
                    ? { ...entry, automation: previous }
                    : entry,
                ),
              );
            }

            if (optimisticRunId !== null) {
              runsState.removeRun(optimisticRunId);
            }

            toast.error(
              `Failed to ${method} automation: ${errorText(rpcError)}`,
            );
          },
        )
        .finally(() => {
          endMutation();
        });
    },
    [
      automation,
      beginMutation,
      currentGen,
      endMutation,
      mutations,
      route,
      runsState,
      setOptimistic,
    ],
  );

  const openEdit = useCallback(() => {
    if (automation === null || "problem" in automation) return;

    if (automation.execution.mode === "agent") {
      setEditingRequested(true);

      return;
    }

    editViaThread(automation);
  }, [automation, editViaThread]);

  const updateAgent = useCallback(
    async (agent: AgentExecutionUpdate) => {
      const previous = automation;
      const gen = beginMutation();
      setEditingRequested(false);

      if (
        previous !== null &&
        !("problem" in previous) &&
        previous.execution.mode === "agent"
      ) {
        const nextExecution = {
          ...previous.execution,
          ...(agent.prompt !== undefined ? { prompt: agent.prompt } : {}),
          ...(agent.providerId !== undefined
            ? { providerId: agent.providerId }
            : {}),
          ...(agent.model !== undefined ? { model: agent.model } : {}),
          ...(agent.reasoningLevel !== undefined
            ? { reasoningLevel: agent.reasoningLevel }
            : {}),
          ...(agent.serviceTier !== undefined
            ? { serviceTier: agent.serviceTier ?? undefined }
            : {}),
          ...(agent.permissionMode !== undefined
            ? { permissionMode: agent.permissionMode }
            : {}),
        };

        setOptimistic((current) =>
          current && !("problem" in current)
            ? {
                ...current,
                execution: nextExecution,
                updatedAt: Date.now(),
              }
            : current,
        );
      }

      try {
        const updated = await mutations.update(route, agent);

        if (currentGen() === gen) {
          setOptimistic(() => updated);
        }
      } catch (rpcError: unknown) {
        if (currentGen() === gen && previous !== null) {
          setOptimistic(() => previous);
        }

        toast.error(`Failed to update automation: ${errorText(rpcError)}`);
      } finally {
        endMutation();
      }
    },
    [
      automation,
      beginMutation,
      currentGen,
      endMutation,
      mutations,
      route,
      setOptimistic,
    ],
  );

  const confirmDelete = useCallback(() => {
    const previousOverview = lastOverviewEntries;
    setDeleteOpen(false);
    patchLastOverviewEntries((entries) =>
      entries.filter((entry) => !sameRoute(entry, route)),
    );
    onBack();

    void mutations.delete(route).catch((rpcError: unknown) => {
      lastOverviewEntries = previousOverview;
      toast.error(`Failed to delete automation: ${errorText(rpcError)}`);
    });
  }, [mutations, route, onBack]);

  if (error !== null) {
    return (
      <ResourceListState
        state="error"
        message={`Couldn't load automation: ${error}`}
        layout="detail"
        onRetry={refetch}
      />
    );
  }

  if (automation === null) {
    return (
      <ResourceListState
        state="loading"
        message="Loading automation"
        layout="detail"
      />
    );
  }

  const deleteDialog = (
    <DeleteAutomationDialog
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
      name={automation.name}
      pending={false}
      onConfirm={confirmDelete}
      onCancel={() => setDeleteOpen(false)}
    />
  );

  if ("problem" in automation && automation.problem === "invalid-stored-data") {
    return (
      <>
        <div className="mx-auto w-full max-w-3xl space-y-3">
          <ResourceListState
            state="error"
            message="The stored automation configuration cannot be read."
            layout="detail"
            onRetry={refetch}
          />
          <div className="flex justify-center">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setDeleteOpen(true)}
            >
              Delete automation
            </Button>
          </div>
        </div>
        {deleteDialog}
      </>
    );
  }

  const requiresPrompt =
    automation.execution.mode === "agent" && automation.execution.prompt === "";

  const readableAutomation: AutomationDetailResponse = automation;

  const overviewEntry = overviewState.entries?.find(
    (entry) =>
      entry.automation.projectId === route.projectId &&
      entry.automation.id === route.automationId,
  );

  const projectLabel =
    overviewEntry !== undefined
      ? automationProjectLabel(overviewEntry.project)
      : route.projectId === PERSONAL_PROJECT_ID
        ? "Personal"
        : route.projectId;

  return (
    <AutomationDetailView
      automation={readableAutomation}
      projectLabel={projectLabel}
      runsState={runsState}
      actionPending={false}
      editing={requiresPrompt || editingRequested}
      onToggle={(checked) => runAction(checked ? "resume" : "pause")}
      onEdit={openEdit}
      onCancelEdit={requiresPrompt ? onBack : () => setEditingRequested(false)}
      onUpdateAgent={updateAgent}
      onRunNow={() => runAction("run")}
      onDelete={() => setDeleteOpen(true)}
      onOpenThread={openThread}
      onMachineChange={refetch}
      footer={
        <>
          {deleteDialog}
          <BotSchedulePanel
            key={automation.id}
            projectId={automation.projectId}
            job={readableAutomation}
          />
          {automation.execution.mode !== "workflow" && (
            <AutomationAuthoring
              key={automation.updatedAt}
              automation={automation}
            />
          )}
        </>
      }
    />
  );
}

function AutomationsPageFrame({
  fill,
  children,
}: {
  fill: boolean;
  children: ReactNode;
}) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          "mx-auto box-border min-h-full w-full max-w-5xl px-4 pb-4 pt-3 md:px-5 md:pt-4",
          fill && "h-full",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function AutomationsPanel({
  subPath,
  experimental_LunaReviews,
}: PluginNavPanelProps) {
  const navigate = experimental_useAppNavigate();
  const parsedRoute = useMemo(() => parseSubPath(subPath), [subPath]);

  const [route, first, second] = subPath.split("/");

  const collectionMode: AutomationCollectionMode =
    route === "browse" || route === "graphs" || route === "copies"
      ? route
      : route === "installed"
        ? "installed"
        : "profiles";

  const openDetail = useCallback(
    (next: DetailRoute, options?: { editing?: boolean }) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: `${next.projectId}/${next.automationId}${
          options?.editing ? "/edit" : ""
        }`,
      });
    },
    [navigate],
  );

  const backToList = useCallback(() => {
    navigate.toPluginPanel(PANEL_PATH, { subPath: "" });
  }, [navigate]);

  const changeCollectionMode = useCallback(
    (mode: AutomationCollectionMode) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: mode === "profiles" ? "" : mode,
      });
    },
    [navigate],
  );

  if (route === "handoff" && first && !second) {
    return (
      <AutomationsPageFrame fill={false}>
        <Button variant="ghost" onClick={backToList}>
          Back to Bots
        </Button>
        <BotHandoffPanel key={first} id={first} />
      </AutomationsPageFrame>
    );
  }

  if (
    route === "access" &&
    first &&
    second &&
    subPath.split("/").length === 4
  ) {
    return (
      <AutomationsPageFrame fill={false}>
        <BotAccessPanel
          key={subPath}
          draft={{
            projectId: first,
            operationId: second,
            revision: Number(subPath.split("/")[3]),
          }}
          close={backToList}
        />
      </AutomationsPageFrame>
    );
  }

  if (route === "home") {
    const generation = Number(subPath.split("/")[3]);

    if (
      !first ||
      !second ||
      !Number.isSafeInteger(generation) ||
      generation < 1
    )
      return <p>Assignment unavailable.</p>;

    return (
      <AutomationsPageFrame fill={false}>
        <BotHome
          key={subPath}
          target={{ projectId: first, assignmentId: second, generation }}
        />
      </AutomationsPageFrame>
    );
  }

  if (route === "suggestions" && !second)
    return (
      <AutomationsPageFrame fill={false}>
        <SuggestionsPanel selectedProject={first} />
      </AutomationsPageFrame>
    );

  if (subPath === "luna")
    return (
      <AutomationsPageFrame fill={false}>
        <LunaPanel experimental_LunaReviews={experimental_LunaReviews} />
      </AutomationsPageFrame>
    );

  const hookId = route === "webhooks" && first && !second ? first : null;
  const replyId = route === "replies" && first && !second ? first : null;

  if (
    hookId ||
    replyId ||
    route === "import" ||
    (route === "copies" && second)
  ) {
    return (
      <AutomationsPageFrame fill={false}>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 mb-3 text-muted-foreground"
          onClick={backToList}
        >
          <Icon name="ChevronLeft" aria-hidden />
          Bots
        </Button>
        {hookId ? (
          <WebhookPanel key={hookId} hookId={hookId} />
        ) : replyId ? (
          <ConnectorReply key={replyId} replyId={replyId} />
        ) : route === "import" ? (
          <WorkflowIntake shareId={first} />
        ) : (
          <WorkflowCopies key={subPath} projectId={first} importId={second} />
        )}
      </AutomationsPageFrame>
    );
  }

  if (route === "profile" || route === "new-bot")
    return (
      <AutomationsPageFrame fill={false}>
        <BotProfiles path={subPath} />
      </AutomationsPageFrame>
    );

  if (parsedRoute !== null && collectionMode === "profiles") {
    return (
      <AutomationsPageFrame fill={false}>
        <DetailView
          route={parsedRoute.route}
          initialEditing={parsedRoute.editing}
          onBack={backToList}
        />
      </AutomationsPageFrame>
    );
  }

  return (
    <AutomationsPageFrame fill>
      <OverviewView
        onOpenDetail={openDetail}
        activeMode={collectionMode}
        onModeChange={changeCollectionMode}
        libraryProjectId={route === "copies" ? first : undefined}
      />
    </AutomationsPageFrame>
  );
}

export default definePluginApp((app) => {
  app.composer.customize(starterComposer);
  app.composer.customize({
    ...composerCustomization,
    experimental_popups: [
      { id: "review-bot", label: "Create a bot", component: ChatBot },
    ],
    banners: [
      { id: "bot-proposal", chrome: "bare", component: ProposalBanner },
      {
        id: "private-ask-status",
        chrome: "bare",
        component: PrivateStatusBanner,
      },
    ],
  });
  app.slots.messageAction({
    id: "create-bot",
    title: "Create a bot",
    icon: "Bot",
    run: messageBot,
  });

  const privateAskAction = {
    id: privateAskPanel,
    title: "Ask a bot privately",
    icon: "SquareLock02",
  };

  app.slots.threadPanelAction({
    ...privateAskAction,
    component: PrivateAskPanel,
  });
  app.slots.messageAction({
    ...privateAskAction,
    async run(context) {
      if (!(await openPrivateAsk(context)))
        toast.error("Select a unique excerpt or open Private Ask without it.");
    },
  });

  const bugReportAction = {
    id: reportPanel,
    title: "Draft a bug report",
    icon: "Bug",
  };

  app.slots.threadPanelAction({
    ...bugReportAction,
    component: ReportPanel,
  });
  app.slots.messageAction({
    ...bugReportAction,
    async run(context) {
      if (!(await openReport(context)))
        toast.error(
          "Select a unique excerpt of up to 2,048 characters in this message.",
        );
    },
  });
  app.slots.pendingInteraction({
    id: "bot-handoff",
    component: BotHandoffInteraction,
  });
  app.slots.experimental_threadInfoSection({
    id: "schedule",
    component: ThreadAutomationSchedule,
  });
  app.slots.settingsSection({
    id: "workflow-setup-return",
    component: WorkflowSetupReturn,
  });
  app.slots.navPanel({
    id: "automations",
    title: "Bots",
    icon: NAVIGATION_ICONS.bots,
    path: PANEL_PATH,
    component: AutomationsPanel,
    experimental_sidebar: BotsSidebar,
  });
});
