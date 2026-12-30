import type {
  CommandCatalogResponse,
  CommandListResponse,
  ProjectCommandsQuery,
} from "@omnyo/server-contract";
import type {
  HostDaemonDaemonWsMessage,
  HostDaemonServerWsMessage,
} from "@omnyo/host-daemon-contract";
import { getHost } from "@omnyo/db";
import {
  projectChoices,
  verifyChoices,
  selectionChanged,
  type SkillSources,
} from "../skills/skill-choices.js";
import {
  resolveDeviceCandidates,
  isCurrentDevice,
} from "../skills/device-skills.js";
import { ApiError } from "../../errors.js";
import { ALL_USERS_AUDIENCE } from "../../ws/audience.js";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { requirePublicProject } from "../lib/entity-lookup.js";
import { resolveProjectCommandWorkspace } from "../projects/project-workspace.js";
import { resolveProviderNativeRootSet } from "../providers/native-roots.js";
import type { ProviderRegistration } from "../providers/provider-registry.js";
import {
  hostPathDirname,
  sharedSkillNativeRoots,
} from "../skills/shared-skills.js";
import {
  buildCommandListResponse,
  builtinProviderCommands,
  providerHasCommandSurface,
} from "./provider-command-typeahead.js";
import { workspaceProjectSkillReadPolicy } from "./workspace-agent-context.js";

type CatalogRequest = ProjectCommandsQuery & {
  projectId: string;
  ownerUserId?: string;
};

type CatalogDeps = Omit<AppDeps, "commandCatalogs">;

interface CatalogScope {
  key: string;
  baseKey: string;
  request: CatalogRequest;
  hostId: string;
  cwd: string | null;
  registration: ProviderRegistration;
}

type CatalogDiscovery =
  | { kind: "idle" }
  | {
      kind: "pending";
      promise: Promise<CommandListResponse>;
      refreshRequested: boolean;
    };

interface CatalogEntry {
  scope: CatalogScope;
  snapshot: CommandCatalogResponse;
  sources?: SkillSources;
  bindingVersion: number;
  bytes: number;
  failedUntil: number | null;
  failureCount: number;
  discovery: CatalogDiscovery;
}

interface CatalogJob {
  entry: CatalogEntry;
  resolve: (response: CommandListResponse) => void;
  reject: (error: unknown) => void;
}

interface CatalogBinding {
  request: CatalogRequest;
  entry: CatalogEntry;
}

export const COMMAND_CATALOG_RECONCILE_MS = 120_000;

const COMMAND_CATALOG_CHANGED_RETRY_MS = 1_000;

const COMMAND_CATALOG_FAILURE_BACKOFF_MS = [
  30_000, 60_000, 120_000, 300_000,
] as const;

export class ProjectCommandCatalogs {
  private readonly entries = new Map<string, CatalogEntry>();
  private readonly bindings = new Map<string, CatalogBinding>();
  private readonly pending = new Set<Promise<CommandListResponse>>();
  private readonly retryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly queue: CatalogJob[] = [];
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unsubscribe: () => void;
  private running = 0;
  private bytes = 0;
  private disposed = false;

  constructor(private readonly deps: CatalogDeps) {
    this.unsubscribe = deps.hub.onChangedMessage((message) => {
      if (message.entity === "host") {
        const hostConnected = message.changes.includes("host-connected");
        const hostDisconnected = message.changes.includes("host-disconnected");

        if (hostConnected) {
          for (const hostId of message.id === undefined
            ? deps.hub.listConnectedHostIds()
            : [message.id])
            this.retainHostScopes(hostId);

          const sourceOwner = message.id
            ? getHost(this.deps.db, message.id)?.ownerUserId
            : undefined;

          for (const entry of [...this.entries.values()]) {
            if (message.id === undefined || entry.scope.hostId === message.id)
              this.maintain(entry, "binding");
            else if (
              sourceOwner &&
              entry.scope.request.ownerUserId === sourceOwner
            )
              this.maintain(entry, "reconcile");
          }
        } else if (hostDisconnected) {
          for (const entry of [...this.entries.values()]) {
            if (message.id !== undefined && entry.scope.hostId !== message.id) {
              continue;
            }

            if (this.rebind(entry) === "removed") continue;

            if (!this.deps.hub.hasDaemonForHost(entry.scope.hostId)) {
              this.markHostUnavailable(entry);
            } else {
              this.maintain(entry, "reconcile");
            }
          }
        }
      } else if (
        message.entity === "system" &&
        (message.changes.includes("provider-registrations-changed") ||
          message.changes.includes("plugins-changed"))
      ) {
        deps.providerNativeRoots.invalidate();
        this.invalidateProviders();
      } else if (
        message.entity === "environment" &&
        message.changes.some(
          (change) =>
            change === "environment-created" ||
            change === "environment-deleted" ||
            change === "metadata-changed" ||
            change === "status-changed",
        )
      ) {
        const entries = new Set(
          [...this.bindings.values()]
            .filter(
              (binding) =>
                message.id === undefined ||
                binding.request.environmentId === message.id,
            )
            .map((binding) => binding.entry),
        );

        for (const entry of entries) {
          this.maintain(entry, "rebind");
        }
      } else if (
        message.entity === "project" &&
        message.changes.some(
          (change) =>
            change === "project-sources-changed" ||
            change === "project-deleted" ||
            change === "project-updated",
        )
      ) {
        for (const entry of [...this.entries.values()]) {
          if (
            message.id === undefined ||
            entry.scope.request.projectId === message.id
          )
            this.maintain(entry, "rebind");
        }
      }
    });
    this.timer = setInterval(() => {
      if (this.deps.hub.getClientCount() === 0) return;

      for (const entry of [...this.entries.values()]) {
        this.maintain(entry, "reconcile");
      }
    }, COMMAND_CATALOG_RECONCILE_MS);
    this.timer.unref();
  }

  snapshot(request: CatalogRequest): CommandCatalogResponse {
    const entry = this.track(request);

    if (!entry) return { state: "ready", commands: [] };

    if (request.retrySkills && entry.discovery.kind === "idle") {
      if (this.deps.hub.hasDaemonForHost(entry.scope.hostId)) {
        this.schedule(entry);
      } else {
        this.markHostUnavailable(entry);
      }
    }

    if (!entry.sources || !request.ownerUserId) return entry.snapshot;

    return projectChoices(
      this.deps,
      this.skillScope(entry, request),
      entry.sources,
      entry.snapshot,
    );
  }

  private skillScope(entry: CatalogEntry, request: CatalogRequest) {
    return {
      target: entry.scope.hostId,
      owner: request.ownerUserId!,
      project: request.projectId,
      provider: request.provider,
      ...(request.environmentId
        ? { environmentId: request.environmentId, workspace: entry.scope.cwd }
        : {}),
    };
  }

  async verify(request: CatalogRequest, name: string) {
    const entry = this.track(request);

    if (!entry?.sources || !request.ownerUserId) throw selectionChanged();
    const version = entry.bindingVersion;
    const sources = entry.sources;
    const scope = this.skillScope(entry, request);
    const snapshot = projectChoices(this.deps, scope, sources, entry.snapshot);

    const verified = await verifyChoices(
      this.deps,
      scope,
      sources,
      snapshot,
      name,
      request.verifySkillId,
    );

    if (
      this.disposed ||
      entry.sources !== sources ||
      this.rebind(entry) !== "current" ||
      version !== entry.bindingVersion ||
      this.entries.get(entry.scope.key) !== entry
    )
      throw selectionChanged();

    const current = projectChoices(
      this.deps,
      scope,
      sources,
      entry.snapshot,
    ).commands.find((c) => c.name === name && c.source === "skill");

    if (
      JSON.stringify(current?.skillChoices?.map((c) => c.id)) !==
      JSON.stringify(verified.commands[0]?.skillChoices?.map((c) => c.id))
    )
      throw selectionChanged();

    return verified;
  }

  async complete(request: CatalogRequest): Promise<CommandListResponse> {
    const entry = this.track(request);

    if (entry === null) return { commands: [] };
    const response = await this.schedule(entry);

    if (entry.sources?.globalUnavailable)
      throw new ApiError(
        503,
        "global_skills_unavailable",
        "Global skills unavailable",
      );

    if (this.scope(request)?.key !== entry.scope.key)
      throw new ApiError(
        409,
        "command_catalog_changed",
        "Command catalog changed during discovery",
      );

    return response;
  }

  invalidateHost(
    hostId: string,
    scopes?: Extract<
      HostDaemonDaemonWsMessage,
      { type: "command-catalog-change" }
    >["scopes"],
  ): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.scope.hostId !== hostId) continue;

      if (
        scopes !== undefined &&
        !scopes.some(
          (scope) =>
            scope.cwd === entry.scope.cwd &&
            scope.providerId === entry.scope.request.provider,
        )
      )
        continue;
      this.maintain(entry);
    }
  }

  invalidateProject(projectId: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.scope.request.projectId === projectId) this.maintain(entry);
    }
  }

  invalidateProviders(): void {
    for (const entry of [...this.entries.values()])
      this.maintain(entry, "binding");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.unsubscribe();
    clearInterval(this.timer);

    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();

    for (const entry of this.entries.values()) entry.bindingVersion++;
    await Promise.allSettled(this.pending);
    this.entries.clear();
    this.bindings.clear();
    this.bytes = 0;
  }

  private scope(request: CatalogRequest): CatalogScope | null {
    requirePublicProject(this.deps.db, request.projectId, request.ownerUserId);
    const registration = this.deps.providerRegistry.get(request.provider);

    if (registration === null || !providerHasCommandSurface(registration))
      return null;
    const workspace = resolveProjectCommandWorkspace(this.deps, request);

    const baseKey = JSON.stringify([
      request.projectId,
      request.ownerUserId,
      request.provider,
      workspace.hostId,
      workspace.cwd,
    ]);

    return {
      ...workspace,
      request,
      registration,
      baseKey,
      key: `${baseKey}:${this.deps.providerRegistry.getRegistrationRevision()}`,
    };
  }

  private defaults(scope: CatalogScope): CommandCatalogResponse {
    return {
      state: "preparing",
      commands: builtinProviderCommands(
        scope.registration.serverCapabilities.supportsManualCompaction,
      ),
    };
  }

  private bindingKey(request: CatalogRequest): string {
    return JSON.stringify([
      request.projectId,
      request.ownerUserId,
      request.provider,
      request.environmentId ?? null,
      request.environmentId === undefined ? (request.hostId ?? null) : null,
    ]);
  }

  private forget(entry: CatalogEntry): void {
    if (this.entries.get(entry.scope.key) !== entry) return;
    const retryTimer = this.retryTimers.get(entry.scope.key);

    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      this.retryTimers.delete(entry.scope.key);
    }

    this.entries.delete(entry.scope.key);
    this.bytes -= entry.bytes;
    entry.bindingVersion++;

    if (entry.discovery.kind === "pending") {
      entry.discovery = { ...entry.discovery, refreshRequested: false };
    }

    for (const [key, binding] of this.bindings)
      if (binding.entry === entry) this.bindings.delete(key);
    this.retainHostScopes(entry.scope.hostId);
  }

  private retainHostScopes(hostId: string): void {
    const sessionId = this.deps.hub.getDaemonSessionIdForHost(hostId);

    if (sessionId === null) return;

    const scopes: Extract<
      HostDaemonServerWsMessage,
      { type: "command-catalog-retain" }
    >["scopes"] = [];

    const seen = new Set<string>();

    for (const { scope } of this.entries.values()) {
      if (scope.hostId !== hostId) continue;
      const key = JSON.stringify([scope.cwd, scope.request.provider]);

      if (seen.has(key)) continue;
      seen.add(key);
      scopes.push({ cwd: scope.cwd, providerId: scope.request.provider });
    }

    this.deps.hub.sendDaemonSessionMessage(sessionId, {
      type: "command-catalog-retain",
      scopes,
    });
  }

  private detachBinding(key: string, binding: CatalogBinding): void {
    this.bindings.delete(key);

    const remaining = [...this.bindings.values()].find(
      (candidate) => candidate.entry === binding.entry,
    );

    if (remaining) {
      binding.entry.scope = {
        ...binding.entry.scope,
        request: remaining.request,
      };
    } else {
      this.forget(binding.entry);
    }
  }

  private track(request: CatalogRequest): CatalogEntry | null {
    if (this.disposed)
      throw new ApiError(
        503,
        "command_catalog_closed",
        "Command catalog is unavailable",
      );
    const bindingKey = this.bindingKey(request);
    const previous = this.bindings.get(bindingKey);
    let scope: CatalogScope | null;

    try {
      scope = this.scope(request);
    } catch (error) {
      if (previous) this.detachBinding(bindingKey, previous);
      throw error;
    }

    if (scope === null) {
      if (previous) this.detachBinding(bindingKey, previous);

      return null;
    }

    while (!this.bindings.has(bindingKey) && this.bindings.size >= 32) {
      const oldest = this.bindings.entries().next().value;

      if (oldest === undefined) break;
      this.detachBinding(...oldest);
    }

    let entry =
      this.entries.get(scope.key) ??
      [...this.entries.values()].find(
        (candidate) => candidate.scope.baseKey === scope.baseKey,
      );

    if (previous && previous.entry !== entry)
      this.detachBinding(bindingKey, previous);
    let refresh = false;

    if (entry && entry.scope.key !== scope.key) {
      this.retarget(entry, scope);
      refresh = true;
    }

    if (!entry) {
      while (this.entries.size >= 32) this.evict();
      const snapshot = this.defaults(scope);
      entry = {
        scope,
        snapshot,
        bindingVersion: 0,
        bytes: Buffer.byteLength(JSON.stringify(snapshot)),
        failedUntil: null,
        failureCount: 0,
        discovery: { kind: "idle" },
      };
      this.entries.set(scope.key, entry);
      this.bytes += entry.bytes;
      refresh = true;
    }

    this.bindings.delete(bindingKey);
    this.bindings.set(bindingKey, { request, entry });
    this.entries.delete(entry.scope.key);
    this.entries.set(entry.scope.key, entry);

    if (refresh) {
      if (this.deps.hub.hasDaemonForHost(entry.scope.hostId)) {
        this.schedule(entry);
      } else {
        this.markHostUnavailable(entry);
      }
    }

    return entry;
  }

  private retarget(entry: CatalogEntry, scope: CatalogScope): void {
    if (entry.scope.key === scope.key) return;
    const previous = entry.scope;
    this.entries.delete(entry.scope.key);
    this.bytes -= entry.bytes;
    entry.scope = scope;
    entry.snapshot = this.defaults(scope);
    delete entry.sources;
    entry.bytes = Buffer.byteLength(JSON.stringify(entry.snapshot));
    entry.failedUntil = null;
    entry.failureCount = 0;
    this.clearRetryTimer(entry.scope.key);
    entry.bindingVersion++;

    if (entry.discovery.kind === "pending") {
      entry.discovery = { ...entry.discovery, refreshRequested: true };
    }

    this.bytes += entry.bytes;
    this.entries.set(scope.key, entry);

    if (
      previous.hostId !== scope.hostId ||
      previous.cwd !== scope.cwd ||
      previous.request.provider !== scope.request.provider
    ) {
      this.retainHostScopes(previous.hostId);

      if (previous.hostId !== scope.hostId) this.retainHostScopes(scope.hostId);
    }
  }

  private rebind(entry: CatalogEntry): "current" | "changed" | "removed" {
    const before = entry.bindingVersion;

    const bindings = [...this.bindings.values()].filter(
      (binding) => binding.entry === entry,
    );

    for (const binding of bindings) {
      const bindingKey = this.bindingKey(binding.request);
      const hadBinding = this.bindings.get(bindingKey) === binding;
      const hadEntry = this.entries.get(entry.scope.key) === entry;

      try {
        this.track(binding.request);
      } catch {
        const stateChanged =
          (hadBinding && this.bindings.get(bindingKey) !== binding) ||
          (hadEntry && this.entries.get(entry.scope.key) !== entry) ||
          entry.bindingVersion !== before;

        this.deps.logger.debug(
          {
            projectId: binding.request.projectId,
            providerId: binding.request.provider,
          },
          "Command catalog binding is unavailable",
        );

        if (stateChanged) {
          this.changed();
        }
      }
    }

    if (this.entries.get(entry.scope.key) !== entry) return "removed";

    return entry.bindingVersion === before ? "current" : "changed";
  }

  private maintain(
    entry: CatalogEntry,
    reason: "source" | "binding" | "rebind" | "reconcile" = "source",
  ): void {
    if (this.disposed || this.entries.get(entry.scope.key) !== entry) return;

    try {
      const binding = this.rebind(entry);

      if (
        binding === "removed" ||
        (reason === "rebind" && binding === "current")
      )
        return;

      if (reason === "binding" && binding === "current") {
        entry.bindingVersion++;
        entry.failedUntil = null;
        entry.failureCount = 0;
        this.clearRetryTimer(entry.scope.key);
      }

      if (entry.discovery.kind === "pending") {
        entry.discovery = { ...entry.discovery, refreshRequested: true };

        return;
      }

      if (
        (reason === "reconcile" || reason === "source") &&
        entry.failedUntil !== null &&
        Date.now() < entry.failedUntil
      ) {
        this.scheduleRetryAt(entry, entry.failedUntil - Date.now());

        return;
      }

      if (!this.deps.hub.hasDaemonForHost(entry.scope.hostId)) {
        this.markHostUnavailable(entry);

        return;
      }

      this.schedule(entry);
    } catch (error) {
      this.fail(entry, error);
    }
  }

  private schedule(entry: CatalogEntry): Promise<CommandListResponse> {
    if (entry.discovery.kind === "pending") return entry.discovery.promise;

    if (this.pending.size >= 64) {
      const error = new ApiError(
        503,
        "command_catalog_busy",
        "Command catalog is busy",
      );

      this.fail(entry, error);
      throw error;
    }

    const work = new Promise<CommandListResponse>((resolve, reject) => {
      this.queue.push({ entry, resolve, reject });
    });

    entry.discovery = {
      kind: "pending",
      promise: work,
      refreshRequested: false,
    };
    this.pending.add(work);

    const settled = () => {
      const refreshRequested =
        entry.discovery.kind === "pending" &&
        entry.discovery.promise === work &&
        entry.discovery.refreshRequested;

      if (
        entry.discovery.kind === "pending" &&
        entry.discovery.promise === work
      ) {
        entry.discovery = { kind: "idle" };
      }

      this.pending.delete(work);

      if (
        !this.disposed &&
        refreshRequested &&
        this.entries.get(entry.scope.key) === entry &&
        (entry.failedUntil === null || Date.now() >= entry.failedUntil)
      ) {
        this.maintain(entry);
      }
    };

    void work.then(settled, settled);
    this.drain();

    return work;
  }

  private drain(): void {
    while (this.running < 2) {
      const job = this.queue.shift();

      if (!job) return;
      this.running++;
      void this.discover(job.entry)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.running--;
          this.drain();
        });
    }
  }

  private prepareSources(entry: CatalogEntry) {
    const { scope, bindingVersion } = entry;
    const owner = scope.request.ownerUserId;
    const previous = entry.sources;

    const sources: SkillSources = {
      globals: previous?.globals ?? [],
      blocked: previous?.blocked ?? [],
      devices: previous?.devices ?? [],
      pending: true,
      devicesIncomplete: previous?.devicesIncomplete ?? false,
      globalUnavailable: previous?.globalUnavailable ?? false,
    };

    entry.sources = sources;

    const current = () =>
      !this.disposed &&
      entry.sources === sources &&
      bindingVersion === entry.bindingVersion &&
      this.entries.get(scope.key) === entry;

    let published = false;

    const publish = (update: Partial<SkillSources>) => {
      if (!current()) return;
      const next = { ...sources, ...update };

      const bytes =
        Buffer.byteLength(JSON.stringify(entry.snapshot)) +
        Buffer.byteLength(JSON.stringify(next));

      if (this.bytes - entry.bytes + bytes > 16 * 1024 * 1024 - 32 * 1024) {
        sources.devicesIncomplete = true;

        return;
      }

      this.bytes += bytes - entry.bytes;
      entry.bytes = bytes;

      const changed = Object.keys(update).some(
        (key) =>
          key !== "pending" &&
          (key !== "devicesIncomplete" || !!previous) &&
          JSON.stringify(sources[key as keyof SkillSources]) !==
            JSON.stringify(next[key as keyof SkillSources]),
      );

      Object.assign(sources, next);

      if (changed) {
        published = true;
        this.changed();
      }
    };

    let unavailable = false;

    const roots = this.deps.commandMetadata.serverSources(() => {
      unavailable = true;
    });

    const globals = roots
      .then((inputs) =>
        this.deps.commandMetadata.resolve(
          { projectSources: [], sharedSources: [] },
          inputs,
        ),
      )
      .then(
        (result) =>
          publish({ globals: result, globalUnavailable: unavailable }),
        () => publish({ globals: [], globalUnavailable: true }),
      );

    const batches: SkillSources["devices"] = [];
    let incomplete = false;

    const devices = owner
      ? resolveDeviceCandidates(
          this.deps,
          scope.hostId,
          owner,
          true,
          (batch, partial) => {
            incomplete ||= partial;
            batches.push(...batch);

            if (!previous?.devices.length && batch.length)
              publish({ devices: [...batches] });
          },
        ).catch(() => {
          incomplete = true;

          return [];
        })
      : Promise.resolve([]);

    const done = Promise.all([globals, devices]).then(([, all]) => {
      publish({ devices: all, devicesIncomplete: incomplete, pending: false });

      if (current()) {
        sources.pending = false;

        if ((published || !previous) && entry.snapshot.state !== "preparing")
          this.changed();
      }
    });

    return { sources, done, roots };
  }

  private async discover(entry: CatalogEntry): Promise<CommandListResponse> {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (this.disposed || this.entries.get(entry.scope.key) !== entry)
          throw new ApiError(
            409,
            "command_catalog_changed",
            "Command catalog changed during discovery",
          );

        if (this.rebind(entry) === "removed")
          throw new ApiError(
            409,
            "command_catalog_changed",
            "Command catalog changed during discovery",
          );
        const bindingVersion = entry.bindingVersion;
        const scope = entry.scope;

        if (entry.discovery.kind === "pending") {
          entry.discovery = { ...entry.discovery, refreshRequested: false };
        }

        const { sources, done, roots } = this.prepareSources(entry);

        const { limit, maxFileBytes, excludeNames } =
          workspaceProjectSkillReadPolicy();

        const nativeRoots = await resolveProviderNativeRootSet(this.deps, {
          registration: scope.registration,
          hostId: scope.hostId,
          cwd: scope.cwd,
          timeoutMs: COMMAND_TIMEOUT_MS,
        });

        if (this.disposed)
          throw new ApiError(
            503,
            "command_catalog_closed",
            "Command catalog is unavailable",
          );

        if (bindingVersion !== entry.bindingVersion) continue;

        const result = await callHostRetryableOnlineRpc(this.deps, {
          hostId: scope.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.list_command_metadata",
            projectSkillRead: { limit, maxFileBytes, excludeNames },
            providerId: scope.request.provider,
            cwd: scope.cwd,
            nativeRoots,
            sharedSkillRoots: sharedSkillNativeRoots(this.deps),
          },
        });

        if (this.disposed)
          throw new ApiError(
            503,
            "command_catalog_closed",
            "Command catalog is unavailable",
          );

        if (bindingVersion !== entry.bindingVersion) continue;

        const skillCatalog = await this.deps.commandMetadata.resolve(
          {
            projectSources: result.projectSkills.map((skill) => ({
              ...skill,
              kind: "metadata",
              sourceType: "project",
            })),
            sharedSources: result.sharedSkills.flatMap((skill) =>
              skill.description !== null &&
              (skill.rootKind === "shared-project" ||
                skill.rootKind === "shared-user")
                ? [
                    {
                      kind: "metadata",
                      sourceType: skill.rootKind,
                      name: skill.name,
                      description: skill.description,
                      sourceRootPath: hostPathDirname(skill.filePath),
                      ...(skill.authors && skill.authors.length > 0
                        ? { authors: skill.authors }
                        : {}),
                      ...(skill.installedAt !== undefined
                        ? { installedAt: skill.installedAt }
                        : {}),
                    },
                  ]
                : [],
            ),
          },
          await roots,
        );

        if (this.disposed || this.entries.get(entry.scope.key) !== entry)
          throw new ApiError(
            409,
            "command_catalog_changed",
            "Command catalog changed during discovery",
          );

        if (bindingVersion !== entry.bindingVersion) continue;

        const binding = this.rebind(entry);

        if (binding === "removed")
          throw new ApiError(
            409,
            "command_catalog_changed",
            "Command catalog changed during discovery",
          );

        if (binding !== "current" || bindingVersion !== entry.bindingVersion)
          continue;

        const blocked = [
          ...new Set([
            ...result.commands
              .filter((c) => c.source === "skill")
              .map((c) => c.name),
            ...skillCatalog
              .filter((c) => c.runtimeSource.sourceType !== "data-dir")
              .map((c) => c.runtimeSource.name),
          ]),
        ];

        const blockedChanged =
          JSON.stringify(sources.blocked) !== JSON.stringify(blocked);

        sources.blocked = blocked;

        const snapshot: CommandCatalogResponse = {
          ...buildCommandListResponse({
            commands: result.commands,
            includeBuiltinCompact:
              scope.registration.serverCapabilities.supportsManualCompaction,
            skillCatalog,
          }),
          state: "ready",
        };

        const bytes =
          Buffer.byteLength(JSON.stringify(snapshot)) +
          Buffer.byteLength(JSON.stringify(sources));

        if (bytes > 16 * 1024 * 1024 - 32 * 1024)
          throw new ApiError(
            503,
            "command_catalog_budget",
            "Command catalog exceeds the metadata memory budget",
          );

        while (this.bytes - entry.bytes + bytes > 16 * 1024 * 1024 - 32 * 1024)
          this.evict(entry);
        this.bytes += bytes - entry.bytes;
        entry.bytes = bytes;

        const changed =
          JSON.stringify(entry.snapshot) !== JSON.stringify(snapshot);

        entry.snapshot = snapshot;
        entry.failedUntil = null;
        entry.failureCount = 0;
        this.clearRetryTimer(entry.scope.key);

        if (changed || blockedChanged) this.changed();

        await done;

        if (
          bindingVersion !== entry.bindingVersion ||
          this.disposed ||
          this.entries.get(scope.key) !== entry ||
          this.rebind(entry) !== "current"
        )
          continue;

        const occupied = new Set(snapshot.commands.map((c) => c.name));

        const devices = sources.devices.filter((skill) => {
          if (
            occupied.has(skill.name) ||
            !isCurrentDevice(this.deps, skill, scope.request.ownerUserId)
          )
            return false;
          occupied.add(skill.name);

          return true;
        });

        return buildCommandListResponse({
          commands: [
            ...result.commands,
            ...devices.map(({ name, description }) => ({
              source: "skill" as const,
              origin: "user" as const,
              name,
              description,
              argumentHint: null,
            })),
          ],
          includeBuiltinCompact:
            scope.registration.serverCapabilities.supportsManualCompaction,
          skillCatalog,
        });
      }

      throw new ApiError(
        409,
        "command_catalog_changed",
        "Command catalog changed during discovery",
      );
    } catch (error) {
      this.fail(entry, error);
      throw error;
    }
  }

  private evict(retain?: CatalogEntry): void {
    const candidate = [...this.entries.values()].find(
      (entry) => entry !== retain && entry.discovery.kind === "idle",
    );

    if (!candidate)
      throw new ApiError(
        503,
        "command_catalog_busy",
        "Command catalog is busy",
      );
    this.forget(candidate);
  }

  private fail(entry: CatalogEntry, error: unknown): void {
    if (this.disposed || this.entries.get(entry.scope.key) !== entry) return;

    if (
      error instanceof ApiError &&
      error.body.code === "command_catalog_changed"
    ) {
      this.deps.logger.debug(
        {
          projectId: entry.scope.request.projectId,
          providerId: entry.scope.request.provider,
          hostId: entry.scope.hostId,
          code: error.body.code,
          preservedState: entry.snapshot.state,
        },
        "Command catalog changed during discovery; scheduling retry",
      );

      if (!this.retryTimers.has(entry.scope.key)) {
        const key = entry.scope.key;

        const timer = setTimeout(() => {
          this.retryTimers.delete(key);

          if (this.disposed || this.entries.get(key) !== entry) return;
          this.maintain(entry);
        }, COMMAND_CATALOG_CHANGED_RETRY_MS);

        timer.unref?.();
        this.retryTimers.set(key, timer);
      }

      return;
    }

    const unavailable =
      error instanceof ApiError && error.body.code === "host_unavailable";

    const code = unavailable ? "host_unavailable" : "command_catalog_failed";

    const unchanged =
      entry.snapshot.state === "failed" && entry.snapshot.error.code === code;

    entry.snapshot = {
      state: "failed",
      commands: entry.snapshot.commands,
      error: {
        code,
        message: unavailable
          ? "Machine unavailable. Reconnect it to refresh commands."
          : "Failed to refresh commands",
      },
    };

    const delay =
      COMMAND_CATALOG_FAILURE_BACKOFF_MS[
        Math.min(
          entry.failureCount,
          COMMAND_CATALOG_FAILURE_BACKOFF_MS.length - 1,
        )
      ]!;

    entry.failureCount += 1;
    entry.failedUntil = Date.now() + delay;

    const bytes =
      Buffer.byteLength(JSON.stringify(entry.snapshot)) +
      Buffer.byteLength(JSON.stringify(entry.sources ?? null));

    this.bytes += bytes - entry.bytes;
    entry.bytes = bytes;

    const logFields = {
      projectId: entry.scope.request.projectId,
      providerId: entry.scope.request.provider,
      hostId: entry.scope.hostId,
      code: entry.snapshot.error.code,
      failureCount: entry.failureCount,
      retryAfterMs: delay,
      error: error instanceof Error ? error.message : String(error),
    };

    if (unchanged) {
      this.deps.logger.debug(logFields, "Command catalog refresh failed");
    } else {
      this.deps.logger.warn(logFields, "Command catalog refresh failed");
      this.changed();
    }

    if (unavailable && !this.deps.hub.hasDaemonForHost(entry.scope.hostId)) {
      this.clearRetryTimer(entry.scope.key);

      return;
    }

    this.scheduleRetryAt(entry, delay);
  }

  private markHostUnavailable(entry: CatalogEntry): void {
    this.clearRetryTimer(entry.scope.key);

    const unchanged =
      entry.snapshot.state === "failed" &&
      entry.snapshot.error.code === "host_unavailable";

    entry.snapshot = {
      state: "failed",
      commands: entry.snapshot.commands,
      error: {
        code: "host_unavailable",
        message: "Machine unavailable. Reconnect it to refresh commands.",
      },
    };
    entry.failedUntil = null;

    const bytes =
      Buffer.byteLength(JSON.stringify(entry.snapshot)) +
      Buffer.byteLength(JSON.stringify(entry.sources ?? null));

    this.bytes += bytes - entry.bytes;
    entry.bytes = bytes;

    const logFields = {
      projectId: entry.scope.request.projectId,
      providerId: entry.scope.request.provider,
      hostId: entry.scope.hostId,
      code: "host_unavailable",
      failureCount: entry.failureCount,
      error: "Host is not connected",
    };

    if (unchanged) {
      this.deps.logger.debug(logFields, "Command catalog refresh failed");
    } else {
      this.deps.logger.warn(logFields, "Command catalog refresh failed");
      this.changed();
    }
  }

  private clearRetryTimer(key: string): void {
    const timer = this.retryTimers.get(key);

    if (timer === undefined) return;
    clearTimeout(timer);
    this.retryTimers.delete(key);
  }

  private scheduleRetryAt(entry: CatalogEntry, delayMs: number): void {
    const key = entry.scope.key;

    if (this.retryTimers.has(key) || this.disposed) return;

    const timer = setTimeout(
      () => {
        this.retryTimers.delete(key);

        if (this.disposed || this.entries.get(key) !== entry) return;
        this.maintain(entry, "reconcile");
      },
      Math.max(0, delayMs),
    );

    timer.unref?.();
    this.retryTimers.set(key, timer);
  }

  private changed(): void {
    this.deps.hub.notifySystem(["command-catalog-changed"], ALL_USERS_AUDIENCE);
  }
}
