import type { PluginRpcClient } from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import {
  builtinModelDefaults,
  statusSchema,
  rpcContract,
  type badgeSchema,
  type FreshChat,
  type Route,
  type Run,
  type ProjectPolicy,
  type ProjectBatch,
  type ModelRole,
  type ModelSelection,
  type InboxStatus,
  type InboxQuery,
} from "../../contract";
import type { AutoSolveMachineSummary } from "../workflow-contract";
import { assertNever } from "../state-machine";
import { operationKey } from "./operations";
import type { InboxTargets } from "./projection";

type Status = InboxStatus;

export type InboxCache = { read: () => string | null; write: (value: string) => void };

const cachedInbox = z.object({
  version: z.literal(1),
  status: statusSchema,
  targets: rpcContract.targets.output,
});

type Badge = z.infer<typeof badgeSchema>;

type Snapshot = {
  badge: Badge | null;
  badgeRefreshing: boolean;
  badgeError: string | null;
  status: Status | null;
  targets: InboxTargets;
  targetsLoaded: boolean;
  refreshing: boolean;
  pending: readonly string[];
  error: string | null;
  targetsError: string | null;
};

type Update = (status: Status) => Status;

const keep: Update = (value) => value;

const refreshFailure = "Sentry could not refresh. The last known inbox is retained.";

const targetsFailure = "Project choices could not load. Reopen the route editor to retry.";

type RefreshLane =
  | { kind: "idle" }
  | {
      kind: "refreshing";
      work: Promise<void>;
      queued: boolean;
      revision: number;
      badgeGeneration: number;
      targetsGeneration: number;
    };

type BadgeLane =
  | { kind: "idle"; badge: Badge | null; error: string | null; generation: number }
  | {
      kind: "refreshing";
      work: Promise<void>;
      queued: boolean;
      badge: Badge | null;
      error: string | null;
      generation: number;
    };

type TargetsLane =
  | {
      kind: "unloaded";
      targets: InboxTargets;
      error: string | null;
      generation: number;
      checkedProjects: ReadonlySet<string>;
    }
  | {
      kind: "hydrated";
      targets: InboxTargets;
      error: string | null;
      generation: number;
      checkedProjects: ReadonlySet<string>;
    }
  | {
      kind: "loading";
      targets: InboxTargets;
      error: string | null;
      generation: number;
      queued: boolean;
      wasLoaded: boolean;
      checkedProjects: ReadonlySet<string>;
    }
  | {
      kind: "loaded";
      targets: InboxTargets;
      error: string | null;
      generation: number;
      checkedProjects: ReadonlySet<string>;
    };

type WarmState = "cold" | "warmed";

type ClientState = {
  status: Status | null;
  optimistic: Map<string, Update>;
  revision: number;
  error: string | null;
  warm: WarmState;
  refreshLane: RefreshLane;
  badgeLane: BadgeLane;
  targetsLane: TargetsLane;
};

type ClientEvent =
  | { type: "warm.marked" }
  | {
      type: "refresh.started";
      work: Promise<void>;
      revision: number;
      badgeGeneration: number;
      targetsGeneration: number;
    }
  | { type: "refresh.queued" }
  | {
      type: "refresh.succeeded";
      status: Status;
      targets: InboxTargets;
      revision: number;
      badgeGeneration: number;
      targetsGeneration: number;
    }
  | { type: "refresh.failed" }
  | { type: "badge.started"; work: Promise<void>; generation: number }
  | { type: "badge.queued" }
  | { type: "badge.succeeded"; badge: Badge; generation: number }
  | { type: "badge.failed"; generation: number }
  | { type: "targets.started"; generation: number; preserveLoaded: boolean }
  | { type: "targets.queued" }
  | {
      type: "targets.succeeded";
      targets: InboxTargets;
      generation: number;
      checkedProjects: ReadonlySet<string>;
    }
  | { type: "targets.failed"; generation: number }
  | { type: "targets.invalidate" }
  | { type: "action.started"; key: string; optimistic: Update }
  | { type: "action.succeeded"; key: string; applyCommit: (status: Status) => Status }
  | { type: "action.failed"; key: string; failure: string };

function targetsLoadedOf(lane: TargetsLane): boolean {
  switch (lane.kind) {
    case "unloaded":
      return false;
    case "hydrated":
    case "loaded":
      return true;
    case "loading":
      return lane.wasLoaded;
    default:
      return assertNever(lane);
  }
}

function projectSnapshot(state: ClientState): Snapshot {
  let status = state.status;

  if (status) {
    for (const update of state.optimistic.values()) status = update(status);
  }

  return {
    badge: state.badgeLane.badge,
    badgeRefreshing: state.badgeLane.kind === "refreshing",
    badgeError: state.badgeLane.error,
    status,
    targets: state.targetsLane.targets,
    targetsLoaded: targetsLoadedOf(state.targetsLane),
    refreshing: state.refreshLane.kind === "refreshing",
    pending: [...state.optimistic.keys()],
    error: state.error,
    targetsError: state.targetsLane.error,
  };
}

function reduceClientState(state: ClientState, event: ClientEvent): ClientState {
  switch (event.type) {
    case "warm.marked":
      return { ...state, warm: "warmed" };
    case "refresh.started":
      return {
        ...state,
        refreshLane: {
          kind: "refreshing",
          work: event.work,
          queued: false,
          revision: event.revision,
          badgeGeneration: event.badgeGeneration,
          targetsGeneration: event.targetsGeneration,
        },
        badgeLane: { ...state.badgeLane, generation: event.badgeGeneration },
        targetsLane: { ...state.targetsLane, generation: event.targetsGeneration },
      };
    case "refresh.queued":
      if (state.refreshLane.kind !== "refreshing") return state;

      return { ...state, refreshLane: { ...state.refreshLane, queued: true } };
    case "refresh.succeeded": {
      const staleRevision = event.revision !== state.revision;
      const badgeCurrent = event.badgeGeneration === state.badgeLane.generation;
      const targetsCurrent = event.targetsGeneration === state.targetsLane.generation;

      const nextStatus = staleRevision
        ? state.status
        : badgeCurrent || state.badgeLane.badge === null
          ? event.status
          : { ...event.status, badge: state.badgeLane.badge };

      const nextBadgeLane: BadgeLane =
        !staleRevision && badgeCurrent
          ? {
              ...state.badgeLane,
              badge: event.status.badge,
              error: null,
            }
          : state.badgeLane;

      const nextTargetsLane: TargetsLane =
        !staleRevision && targetsCurrent
          ? {
              kind: "loaded",
              targets: event.targets,
              error: null,
              generation: state.targetsLane.generation,
              checkedProjects: new Set(event.status.routes.map((route) => route.projectId)),
            }
          : state.targetsLane;

      return {
        ...state,
        status: nextStatus,
        error: state.error === refreshFailure ? null : state.error,
        refreshLane: { kind: "idle" },
        badgeLane: nextBadgeLane,
        targetsLane: nextTargetsLane,
      };
    }

    case "refresh.failed":
      return {
        ...state,
        error: refreshFailure,
        refreshLane: { kind: "idle" },
      };
    case "badge.started":
      return {
        ...state,
        badgeLane: {
          kind: "refreshing",
          work: event.work,
          queued: false,
          badge: state.badgeLane.badge,
          error: state.badgeLane.error,
          generation: event.generation,
        },
      };
    case "badge.queued":
      if (state.badgeLane.kind !== "refreshing") return state;

      return { ...state, badgeLane: { ...state.badgeLane, queued: true } };
    case "badge.succeeded": {
      const isCurrent = event.generation === state.badgeLane.generation;

      const nextStatus =
        isCurrent && state.status ? { ...state.status, badge: event.badge } : state.status;

      return {
        ...state,
        status: nextStatus,
        badgeLane: {
          kind: "idle",
          badge: isCurrent ? event.badge : state.badgeLane.badge,
          error: isCurrent ? null : state.badgeLane.error,
          generation: state.badgeLane.generation,
        },
      };
    }

    case "badge.failed": {
      const isCurrent = event.generation === state.badgeLane.generation;

      return {
        ...state,
        badgeLane: {
          kind: "idle",
          badge: state.badgeLane.badge,
          error: isCurrent ? refreshFailure : state.badgeLane.error,
          generation: state.badgeLane.generation,
        },
      };
    }

    case "targets.started":
      return {
        ...state,
        targetsLane: {
          kind: "loading",
          targets: state.targetsLane.targets,
          error: state.targetsLane.error,
          generation: event.generation,
          queued: false,
          wasLoaded: event.preserveLoaded && targetsLoadedOf(state.targetsLane),
          checkedProjects: state.targetsLane.checkedProjects,
        },
      };
    case "targets.queued":
      if (state.targetsLane.kind !== "loading") return state;

      return { ...state, targetsLane: { ...state.targetsLane, queued: true } };
    case "targets.succeeded": {
      if (event.generation !== state.targetsLane.generation) {
        if (state.targetsLane.kind !== "loading") return state;

        return {
          ...state,
          targetsLane: state.targetsLane.wasLoaded
            ? {
                kind: "loaded",
                targets: state.targetsLane.targets,
                error: state.targetsLane.error,
                generation: state.targetsLane.generation,
                checkedProjects: state.targetsLane.checkedProjects,
              }
            : {
                kind: "unloaded",
                targets: state.targetsLane.targets,
                error: state.targetsLane.error,
                generation: state.targetsLane.generation,
                checkedProjects: state.targetsLane.checkedProjects,
              },
        };
      }

      return {
        ...state,
        targetsLane: {
          kind: "loaded",
          targets: event.targets,
          error: null,
          generation: state.targetsLane.generation,
          checkedProjects: event.checkedProjects,
        },
      };
    }

    case "targets.failed": {
      const isCurrent = event.generation === state.targetsLane.generation;
      const error = isCurrent ? targetsFailure : state.targetsLane.error;

      if (state.targetsLane.kind !== "loading")
        return { ...state, targetsLane: { ...state.targetsLane, error } };

      return {
        ...state,
        targetsLane: state.targetsLane.wasLoaded
          ? {
              kind: "loaded",
              targets: state.targetsLane.targets,
              error,
              generation: state.targetsLane.generation,
              checkedProjects: state.targetsLane.checkedProjects,
            }
          : {
              kind: "unloaded",
              targets: state.targetsLane.targets,
              error,
              generation: state.targetsLane.generation,
              checkedProjects: state.targetsLane.checkedProjects,
            },
      };
    }

    case "targets.invalidate":
      if (state.targetsLane.kind === "loading")
        return { ...state, targetsLane: { ...state.targetsLane, wasLoaded: false } };

      return {
        ...state,
        targetsLane: {
          kind: "unloaded",
          targets: state.targetsLane.targets,
          error: state.targetsLane.error,
          generation: state.targetsLane.generation,
          checkedProjects: state.targetsLane.checkedProjects,
        },
      };
    case "action.started": {
      const optimistic = new Map(state.optimistic);
      optimistic.set(event.key, event.optimistic);

      return {
        ...state,
        optimistic,
        revision: state.revision + 1,
        error: null,
      };
    }

    case "action.succeeded": {
      const optimistic = new Map(state.optimistic);
      optimistic.delete(event.key);

      return {
        ...state,
        status: state.status ? event.applyCommit(state.status) : null,
        optimistic,
        revision: state.revision + 1,
      };
    }

    case "action.failed": {
      const optimistic = new Map(state.optimistic);
      optimistic.delete(event.key);

      return {
        ...state,
        optimistic,
        revision: state.revision + 1,
        error: event.failure,
      };
    }

    default:
      return assertNever(event);
  }
}

let nextClientId = 0;

export class InboxClient {
  readonly resourceId = ++nextClientId;
  private state: ClientState;
  private snapshot: Snapshot;
  private listeners = new Set<() => void>();

  constructor(
    private rpc: PluginRpcClient<typeof rpcContract>,
    private cache: InboxCache | null = null,
  ) {
    this.state = this.initialState();
    this.snapshot = projectSnapshot(this.state);
  }

  private initialState(): ClientState {
    const emptyTargets: InboxTargets = { projects: [], hosts: [] };

    const empty: ClientState = {
      status: null,
      optimistic: new Map(),
      revision: 0,
      error: null,
      warm: "cold",
      refreshLane: { kind: "idle" },
      badgeLane: { kind: "idle", badge: null, error: null, generation: 0 },
      targetsLane: {
        kind: "unloaded",
        targets: emptyTargets,
        error: null,
        generation: 0,
        checkedProjects: new Set(),
      },
    };

    try {
      const raw = this.cache?.read();
      const saved = raw ? cachedInbox.safeParse(JSON.parse(raw)) : null;

      if (!saved?.success) return empty;
      const status = { ...saved.data.status, syncing: false };

      return {
        ...empty,
        status,
        badgeLane: {
          kind: "idle",
          badge: saved.data.status.badge,
          error: null,
          generation: 0,
        },
        targetsLane:
          saved.data.targets.projects.length > 0
            ? {
                kind: "hydrated",
                targets: saved.data.targets,
                error: null,
                generation: 0,
                checkedProjects: new Set(),
              }
            : empty.targetsLane,
      };
    } catch {
      return empty;
    }
  }

  private dispatch(event: ClientEvent) {
    this.state = reduceClientState(this.state, event);

    if (event.type === "warm.marked") return;
    this.snapshot = projectSnapshot(this.state);

    for (const listener of this.listeners) listener();
  }

  private persist() {
    if (!this.cache || !this.state.status) return;

    try {
      this.cache.write(
        JSON.stringify({
          version: 1,
          status: this.state.status,
          targets: this.state.targetsLane.targets,
        }),
      );
    } catch {
      return;
    }
  }

  warm() {
    if (this.state.warm === "warmed") return;
    const shouldRefresh = this.state.status === null && this.state.refreshLane.kind === "idle";
    this.dispatch({ type: "warm.marked" });

    if (shouldRefresh) void this.refresh();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  listInbox = (query: InboxQuery) => this.rpc.call("inbox.list", query);

  refresh(): Promise<void> {
    if (this.state.refreshLane.kind === "refreshing") {
      const work = this.state.refreshLane.work;
      this.dispatch({ type: "refresh.queued" });

      return work;
    }

    const revision = this.state.revision;
    const badgeGeneration = this.state.badgeLane.generation + 1;
    const targetsGeneration = this.state.targetsLane.generation + 1;

    const work = (async () => {
      try {
        const [status, targets] = await Promise.all([
          this.rpc.call("status"),
          this.rpc.call("targets"),
        ]);

        const requeue =
          this.state.refreshLane.kind === "refreshing" && this.state.refreshLane.queued;

        this.dispatch({
          type: "refresh.succeeded",
          status,
          targets,
          revision,
          badgeGeneration,
          targetsGeneration,
        });
        this.persist();

        if (requeue) void this.refresh();
      } catch {
        const requeue =
          this.state.refreshLane.kind === "refreshing" && this.state.refreshLane.queued;

        this.dispatch({ type: "refresh.failed" });

        if (requeue) void this.refresh();
      }
    })();

    this.dispatch({
      type: "refresh.started",
      work,
      revision,
      badgeGeneration,
      targetsGeneration,
    });

    return work;
  }

  refreshBadge(): Promise<void> {
    if (this.state.badgeLane.kind === "refreshing") {
      const work = this.state.badgeLane.work;
      this.dispatch({ type: "badge.queued" });

      return work;
    }

    const generation = this.state.badgeLane.generation + 1;

    const work = (async () => {
      try {
        const badge = await this.rpc.call("badge");
        const requeue = this.state.badgeLane.kind === "refreshing" && this.state.badgeLane.queued;

        this.dispatch({ type: "badge.succeeded", badge, generation });

        if (requeue) void this.refreshBadge();
      } catch {
        const requeue = this.state.badgeLane.kind === "refreshing" && this.state.badgeLane.queued;

        this.dispatch({ type: "badge.failed", generation });

        if (requeue) void this.refreshBadge();
      }
    })();

    this.dispatch({ type: "badge.started", work, generation });

    return work;
  }

  private verifyTargets(status: Status) {
    if (!targetsLoadedOf(this.state.targetsLane)) return;
    const known = new Set(this.state.targetsLane.targets.projects.map((project) => project.id));

    const unchecked = status.routes.some(
      (route) =>
        !known.has(route.projectId) && !this.state.targetsLane.checkedProjects.has(route.projectId),
    );

    if (!unchecked) return;
    this.dispatch({ type: "targets.invalidate" });
    this.loadTargets(true);
  }

  loadTargets(force = false) {
    if (this.state.targetsLane.kind === "loading") {
      if (force) this.dispatch({ type: "targets.queued" });

      return;
    }

    if (this.state.targetsLane.kind === "loaded" && !force) return;
    const generation = this.state.targetsLane.generation + 1;
    const requested = new Set(this.state.status?.routes.map((route) => route.projectId));

    this.dispatch({
      type: "targets.started",
      generation,
      preserveLoaded: force || this.state.targetsLane.kind === "hydrated",
    });

    void this.rpc
      .call("targets")
      .then((targets) => {
        const queued = this.state.targetsLane.kind === "loading" && this.state.targetsLane.queued;

        if (queued) {
          this.dispatch({
            type: "targets.succeeded",
            targets: this.state.targetsLane.targets,
            generation: -1,
            checkedProjects: this.state.targetsLane.checkedProjects,
          });
          this.loadTargets(true);

          return;
        }

        const isCurrent = generation === this.state.targetsLane.generation;

        this.dispatch({
          type: "targets.succeeded",
          targets,
          generation,
          checkedProjects: requested,
        });

        if (isCurrent) {
          this.persist();

          if (this.state.status) this.verifyTargets(this.state.status);
        }
      })
      .catch(() => {
        const queued = this.state.targetsLane.kind === "loading" && this.state.targetsLane.queued;

        this.dispatch({ type: "targets.failed", generation });

        if (queued) this.loadTargets(true);
      });
  }

  private async actionWithResult<T>(
    key: string,
    optimistic: Update,
    work: () => Promise<T>,
    commit: (value: T, status: Status) => Status,
    failure: string,
  ): Promise<T | null> {
    if (this.state.optimistic.has(key)) return null;
    this.dispatch({ type: "action.started", key, optimistic });

    try {
      const result = await work();
      this.dispatch({
        type: "action.succeeded",
        key,
        applyCommit: (status) => commit(result, status),
      });
      void this.refresh();

      return result;
    } catch {
      this.dispatch({ type: "action.failed", key, failure });
      void this.refresh();

      return null;
    }
  }

  private async action<T>(
    key: string,
    optimistic: Update,
    work: () => Promise<T>,
    commit: (value: T, status: Status) => Status,
    failure: string,
  ) {
    return (await this.actionWithResult(key, optimistic, work, commit, failure)) !== null;
  }

  sync = () =>
    this.action(
      operationKey.sync,
      (status) => ({ ...status, syncing: true }),
      () => this.rpc.call("sync.start"),
      (_result, status) => ({ ...status, syncing: true }),
      "Sync could not start. The last known inbox is retained.",
    );

  toggleRoute = (id: string, enabled: boolean) =>
    this.action(
      operationKey.route(id),
      (status) => ({
        ...status,
        routes: status.routes.map((route) => (route.id === id ? { ...route, enabled } : route)),
      }),
      () => this.rpc.call("routes.enable", { id, enabled }),
      (route, status) => ({
        ...status,
        routes: status.routes.map((previous) => (previous.id === id ? route : previous)),
      }),
      "Watching could not change. The previous setting is restored.",
    );

  savePolicy = (policy: ProjectPolicy) =>
    this.action(
      operationKey.policy(policy.projectId),
      (status) => ({
        ...status,
        projectPolicies: status.projectPolicies.map((previous) =>
          previous.projectId === policy.projectId
            ? {
                ...previous,
                ...policy,
                remaining: Math.max(0, policy.dailyLimit - previous.started),
              }
            : previous,
        ),
      }),
      () => this.rpc.call("projects.policy", policy),
      (policy, status) => ({
        ...status,
        projectPolicies: status.projectPolicies.map((previous) =>
          previous.projectId === policy.projectId ? policy : previous,
        ),
      }),
      "Auto solve settings could not save. The previous settings are restored.",
    );

  saveRoute = (route: Route) =>
    this.action(
      operationKey.route(route.id),
      keep,
      () => this.rpc.call("routes.save", route),
      (saved, status) => ({
        ...status,
        routes: [...status.routes.filter((previous) => previous.id !== saved.id), saved],
      }),
      "The route could not save. Your draft remains in the editor.",
    );

  catalog = (organization: string) => this.rpc.call("projects.catalog", { organization });

  repositories = (projectId: string) => this.rpc.call("projects.repositories", { projectId });

  addProject = (route: Route) =>
    this.action(
      operationKey.route(route.id),
      keep,
      () => this.rpc.call("projects.add", route),
      (saved, status) => ({
        ...status,
        routes: [...status.routes.filter((route) => route.id !== saved.id), saved],
      }),
      "Project could not save. Your choices are retained.",
    );

  private models() {
    return this.snapshot.status?.models ?? builtinModelDefaults;
  }

  saveModel = (role: ModelRole, selection: ModelSelection) =>
    this.action(
      operationKey.model(role),
      (status) => ({
        ...status,
        models: { ...status.models, [role]: selection },
      }),
      () => this.rpc.call("models.save", { role, selection }),
      (models, status) => ({ ...status, models }),
      "Couldn’t save the model settings. Your previous settings were restored. Try again.",
    );

  solveAll = (projectId: string) =>
    this.action(
      operationKey.batch(projectId),
      keep,
      () => this.rpc.call("projects.solveAll", { projectId, model: this.models().coordinator }),
      this.updateBatch,
      "Project investigation could not start. Existing work is retained.",
    );

  stopBatch = (id: string) =>
    this.action(
      operationKey.batchRun(id),
      keep,
      () => this.rpc.call("batches.stop", { id }),
      this.updateBatch,
      "Project investigation could not stop. Open its existing chat.",
    );

  resumeBatch = (id: string) =>
    this.action(
      operationKey.batchRun(id),
      keep,
      () =>
        this.rpc.call("batches.resume", {
          id,
          model:
            this.snapshot.status?.batches.find((batch) => batch.id === id)?.threadId ||
            this.snapshot.status?.batches.find((batch) => batch.id === id)?.spawnRequestedAt
              ? null
              : this.models().coordinator,
        }),
      this.updateBatch,
      "Project investigation could not resume. Open its existing chat.",
    );

  private updateBatch = (batch: ProjectBatch, status: Status): Status => {
    const { incidents, routes: _routes, blocked: _blocked, ...summary } = batch;

    return {
      ...status,
      batches: [
        { ...summary, issueCount: incidents.length },
        ...(status.batches ?? []).filter((previous) => previous.id !== batch.id),
      ],
    };
  };

  investigate = (routeId: string, issueUrl: string) =>
    this.action(
      operationKey.issue(issueUrl),
      keep,
      () =>
        this.rpc.call("investigate", {
          routeId,
          issueUrl,
          mode: this.statusModelRoute(routeId)?.delivery ?? "local",
          model: this.models().solver,
        }),
      this.updateRun,
      "The solver could not start. Existing source and runs are retained.",
    );

  solveIssueFresh = (routeId: string, issueUrl: string) =>
    this.actionWithResult(
      operationKey.issue(issueUrl),
      keep,
      () =>
        this.rpc.call("chat.solveIssue", {
          routeId,
          issueUrl,
          model: this.models().solver,
        }),
      this.prependFreshChat,
      "Could not start a fresh Sentry chat. Existing chats and sources are preserved.",
    );

  solveProjectFresh = (query: {
    projectId: string;
    routeId: string | null;
    search: string;
    severity: "" | "error" | "fatal";
  }) =>
    this.actionWithResult(
      operationKey.batch(query.projectId),
      keep,
      () =>
        this.rpc.call("chat.solveProject", {
          ...query,
          model: this.models().coordinator,
        }),
      this.prependFreshChat,
      "Could not start a fresh project chat. Existing chats and sources are preserved.",
    );

  listAutoSolveMachines = (
    projectId: string | null,
  ): Promise<{ available: boolean; machines: AutoSolveMachineSummary[] }> =>
    this.rpc.call("autoSolve.machines", { projectId });

  checkNowAutoSolve = (instanceId: string) => this.rpc.call("autoSolve.checkNow", { instanceId });

  private prependFreshChat = (chat: FreshChat, status: Status): Status => ({
    ...status,
    recentChats: [chat, ...(status.recentChats ?? []).filter((item) => item.id !== chat.id)].slice(
      0,
      30,
    ),
  });

  private statusModelRoute(routeId: string) {
    return this.state.status?.routes.find((route) => route.id === routeId);
  }

  stop = (id: string) =>
    this.action(
      operationKey.run(id),
      keep,
      () => this.rpc.call("runs.stop", { id }),
      this.updateRun,
      "The run could not stop. Open its existing chat to inspect the worker.",
    );

  retry = (id: string) =>
    this.action(
      operationKey.run(id),
      keep,
      () => this.rpc.call("runs.retry", { id }),
      this.updateRun,
      "The run could not resume. Open its existing chat before retrying.",
    );

  private updateRun = (run: Run, status: Status): Status => ({
    ...status,
    runs: [run, ...status.runs.filter((previous) => previous.id !== run.id)],
  });
}
