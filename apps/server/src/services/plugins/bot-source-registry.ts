import { inspectLunaSource } from "../threads/luna-source.js";
import { randomUUID } from "node:crypto";
import semver from "semver";
import type { InstalledPluginRow } from "@omnyo/db";
import type {
  BotSourceAdapter,
  BotEvidenceOwner,
  WorkEvidenceOwner,
  BotSourceDirectory,
  BotSourceReader,
  WorkPublicationSources,
  BotSourceRegistration,
} from "@omnyo/plugin-sdk";
import type { PluginRuntimeStatus } from "@omnyo/server-contract";
import type { BundledPluginDefinition } from "./builtin-registry.js";
import type { AppDeps } from "../../types.js";
import type { PluginManifest } from "./manifest.js";

export function notifyBotSuggestions(
  hub: Pick<AppDeps["hub"], "notifyPluginSignal">,
) {
  hub.notifyPluginSignal(
    "automations",
    "bot-suggestions-changed",
    {},
    { kind: "owner" },
  );
}

type Installation = Pick<
  InstalledPluginRow,
  | "id"
  | "sourceKind"
  | "sourceBuiltinName"
  | "activeArtifactId"
  | "rootDir"
  | "enabled"
  | "removedAt"
  | "version"
  | "installedAt"
>;

type Knowledge = NonNullable<BotSourceDirectory["knowledge"]>;

type Recall = Parameters<Knowledge["registerPrivateRecall"]>;

export type KnowledgeCore = Partial<
  Pick<Knowledge, "request" | "privateCheck">
> &
  Pick<
    NonNullable<BotSourceDirectory["knowledge"]>,
    "protectedThread" | "selection" | "readerOwner"
  > & {
    project(principalId: string, projectId: string): string | null;
  };

interface Registry {
  luna?: { db: import("@omnyo/db").DbConnection; workspace: () => string };
  knowledgeCore?: KnowledgeCore;
  checkScope: BotSourceDirectory["checkScope"];
  activeGrantSession: BotSourceDirectory["activeGrantSession"];
  catalog: readonly Pick<BundledPluginDefinition, "name" | "pluginId">[];
  installed(id: string): Installation | undefined;
  active(id: string): { handle?: object; status?: PluginRuntimeStatus };
}

type GrantVerifier = Parameters<
  NonNullable<BotSourceDirectory["registerGrantVerifier"]>
>[0];

type Active = Extract<BotSourceRegistration, { kind: "active" }>;

export function createBotSourceRegistry({
  knowledgeCore,
  catalog,
  checkScope,
  activeGrantSession,
  luna,
  installed,
  active,
}: Registry) {
  const registrations = new WeakMap<
    object,
    { row: Installation; source: Active }
  >();

  const verifiers = new WeakMap<object, GrantVerifier>();

  type Pool = Parameters<
    NonNullable<BotSourceDirectory["registerPrivatePool"]>
  >[0];

  type WorkerApi = NonNullable<BotSourceDirectory["workers"]>;

  type Open = Extract<WorkerApi, { issuer: "automations" }>["open"];

  type WorkerOwner = import("@omnyo/plugin-sdk").PrivateWorkers;

  const workerOwners = new WeakMap<object, WorkerOwner>();
  const historyOwners = new WeakMap<object, Open>();

  type Reflection = NonNullable<BotSourceDirectory["maintenanceMemory"]>;

  const reflections = new WeakMap<object, Reflection>();
  const recalls = new WeakMap<object, Recall>();

  type Projection = Parameters<
    NonNullable<BotSourceDirectory["registerLunaSource"]>
  >[0];

  const lunaReaders = new WeakMap<object, Projection>();
  const pools = new WeakMap<object, Pool>();

  type Reader = {
    read: BotSourceReader;
    watch: BotSourceDirectory["githubWatch"];
    knowledge: Parameters<BotSourceDirectory["registerReader"]>[2];
  };

  type Findings = Pick<WorkPublicationSources, "findings" | "verifyAttempts">;

  const profiles = new WeakMap<object, WorkPublicationSources["profiles"]>();
  const findings = new WeakMap<object, Findings>();
  const readers = new WeakMap<object, Reader>();
  const suggestions = new WeakMap<object, BotEvidenceOwner>();
  const evidence = new WeakMap<object, WorkEvidenceOwner>();
  const publisher = "Omnyo";

  function inspect(id: string, minimum: string): BotSourceRegistration {
    if (!catalog.length) return { kind: "catalog-offline" };
    const entry = catalog.find((item) => item.pluginId === id);

    if (!entry) return { kind: "unsupported" };
    const row = installed(id);

    if (!row || row.removedAt !== null) return { kind: "missing", publisher };

    if (
      row.id !== id ||
      row.sourceKind !== "builtin" ||
      row.sourceBuiltinName !== entry.name
    )
      return { kind: "untrusted" };

    if (!row.enabled) return { kind: "disabled", publisher };
    const { handle, status } = active(id);

    if (
      status === "incompatible" ||
      !semver.satisfies(row.version, ">=" + minimum)
    )
      return { kind: "incompatible", publisher };
    const loaded = handle && registrations.get(handle);

    if (
      !loaded ||
      loaded.source.pluginId !== id ||
      loaded.source.version !== row.version ||
      loaded.row.rootDir !== row.rootDir ||
      loaded.row.installedAt !== row.installedAt ||
      loaded.row.activeArtifactId !== row.activeArtifactId
    )
      return { kind: "unavailable", publisher };

    if (status === "needs-configuration")
      return { kind: "disconnected", publisher };

    if (status !== "running") return { kind: "unavailable", publisher };

    return { ...loaded.source };
  }

  function candidate(
    row: Installation,
    manifest: Pick<PluginManifest, "id" | "version">,
  ) {
    const source: Active = {
      kind: "active",
      pluginId: manifest.id,
      version: manifest.version,
      publisher,
      registrationId: randomUUID(),
      artifact: "",
      adapter: null,
    };

    const trusted =
      row.sourceKind === "builtin" &&
      manifest.id === row.id &&
      catalog.some(
        (item) =>
          item.pluginId === row.id && item.name === row.sourceBuiltinName,
      );

    function currentOwner() {
      if (!trusted || row.id !== "automations") return false;
      const owner = inspect(row.id, "0.1.0");

      return (
        owner.kind === "active" &&
        owner.registrationId === source.registrationId
      );
    }

    function reflectionOwner() {
      if (!currentOwner()) return;
      const memory = inspect("memory", "0.2.0");

      if (memory.kind !== "active" || !memory.adapter) return;
      const handle = active("memory").handle;

      return handle && reflections.get(handle);
    }

    function activeReader() {
      const issuer = inspect(row.id, "0.0.0");

      if (
        !trusted ||
        issuer.kind !== "active" ||
        issuer.registrationId !== source.registrationId ||
        !issuer.adapter ||
        inspect("automations", "0.1.0").kind !== "active"
      )
        return;
      const handle = active("automations").handle;

      return handle && readers.get(handle);
    }

    let botOwner: BotEvidenceOwner | undefined;
    let workOwner: WorkEvidenceOwner | undefined;

    function activePeer(id: string, minimum: string): BotSourceRegistration {
      const current = inspect(row.id, "0.0.0");

      if (
        !trusted ||
        current.kind !== "active" ||
        current.registrationId !== source.registrationId
      )
        return { kind: "host-unavailable" };

      return inspect(id, minimum);
    }

    function peer<T>(id: string, entries: WeakMap<object, T>) {
      if (activePeer(id, "0.0.0").kind !== "active") return;
      const handle = active(id).handle;

      return handle && entries.get(handle);
    }

    let reflection: Reflection | undefined;
    let recall: Recall | undefined;
    let worker: WorkerOwner | undefined;
    let open: Open | undefined;

    async function selected<T>(
      read: (s: WorkerOwner["selection"]) => Promise<T>,
    ) {
      const owner = peer("automations", workerOwners);

      if (!owner)
        throw new Error("Open Automations to review the private worker.");
      const result = await read(owner.selection);

      if (owner !== peer("automations", workerOwners))
        throw new Error("The worker changed. Refresh the selection.");

      return result;
    }

    let reader: Reader | undefined;
    let pool: Pool | undefined;
    let verifier: GrantVerifier | undefined;

    let workProfiles: WorkPublicationSources["profiles"] | undefined;
    let workFindings: Findings | undefined;

    function publicationOwner<T>(id: string, entries: WeakMap<object, T>) {
      const tasks = inspect("tasks", "0.0.0");

      if (
        tasks.kind !== "active" ||
        tasks.registrationId !== source.registrationId
      )
        throw new Error("Reconnect Tasks before reviewing this change.");

      if (inspect(id, "0.0.0").kind !== "active") return;
      const handle = active(id).handle;

      return handle ? entries.get(handle) : undefined;
    }

    function knowledgeProject(principalId: string, projectId: string) {
      return checkScope({
        principalId,
        projectId,
        hostId: "coordinator",
        operation: "memory.read",
      }) === "allowed"
        ? knowledgeCore?.project(principalId, projectId)
        : null;
    }

    let lunaReader: Projection | undefined;

    const directory: BotSourceDirectory = {
      ...(trusted &&
        row.id === "workflows" && {
          workers: {
            issuer: "workflows",
            register(callback) {
              if (open) throw new Error("Duplicate worker history.");
              open = callback;
            },
            core() {
              return peer("automations", workerOwners)?.workers;
            },
          },
        }),
      ...(trusted &&
        row.id === "side-chat" && {
          workers: {
            issuer: "side-chat",
            selection: {
              source: (ctx, id, seq) => selected((s) => s.source(ctx, id, seq)),
              lookup: (ctx, key) => selected((s) => s.lookup(ctx, key)),
              submit: (ctx, request) => selected((s) => s.submit(ctx, request)),
            },
          },
        }),

      ...(trusted &&
        luna &&
        ["team-chat", "tasks", "canvas"].includes(row.id) && {
          registerLunaSource(next) {
            if (lunaReader) throw new Error("Duplicate Luna source.");
            lunaReader = next;
          },
        }),
      ...(trusted &&
        luna &&
        row.id === "automations" && {
          luna: {
            workspace: luna.workspace,
            inspect(projectId, source, ctx) {
              const service = currentOwner();

              if (!service) return null;

              return inspectLunaSource(
                luna.db,
                luna.workspace(),
                projectId,
                source,
                ctx,
                (id) => {
                  const current = inspect(id, "0.0.0");
                  const handle = active(id).handle;

                  if (!currentOwner() || current.kind !== "active" || !handle)
                    return null;

                  return {
                    artifact: current.artifact,
                    read: lunaReaders.get(handle),
                  };
                },
              );
            },
          },
        }),

      ...(trusted &&
        row.id === "memory" &&
        knowledgeCore && {
          knowledge: {
            registerReflection(owner) {
              if (reflection)
                throw new Error("Reflection owner already registered.");
              reflection = owner;
            },
            ready: () => !!activeReader()?.knowledge,
            protectedThread: knowledgeCore.protectedThread,
            request(id) {
              if (!activeReader()?.knowledge) return null;
              const request = knowledgeCore.request?.(id);

              return request &&
                knowledgeProject(request.ownerUserId, request.projectId)
                ? request
                : null;
            },
            privateCheck(key) {
              return activeReader()?.knowledge &&
                knowledgeProject(key.ownerUserId, key.projectId)
                ? (knowledgeCore.privateCheck?.(key) ?? null)
                : null;
            },
            registerPrivateRecall(...handlers) {
              if (recall) throw new Error("Duplicate Memory registration.");
              recall = handlers;
            },
            readerOwner: (ctx) =>
              activeReader()?.knowledge ? knowledgeCore.readerOwner(ctx) : null,
            selection: (actor, projectId, span) =>
              activeReader()?.knowledge && knowledgeProject(actor, projectId)
                ? (knowledgeCore.selection?.(actor, projectId, span) ?? null)
                : null,
            assignments(workspaceId, principalId, assignmentId) {
              const owner = activeReader();
              const authority = inspect("automations", "0.1.0");

              if (!owner?.knowledge || authority.kind !== "active")
                throw new Error("Memory assignments unavailable.");

              return owner.knowledge(workspaceId, assignmentId).flatMap((a) => {
                const project = knowledgeProject(principalId, a.projectId);

                return project
                  ? [{ ...a, project, registration: authority.registrationId }]
                  : [];
              });
            },
          },
        }),
      ...(trusted &&
        row.id === "automations" && {
          learningRegistration() {
            if (
              !currentOwner() ||
              !knowledgeCore?.request ||
              !peer("memory", recalls)
            )
              return null;
            const memory = inspect("memory", "0.2.0");

            return memory.kind === "active" && memory.adapter
              ? memory.registrationId
              : null;
          },
          workers: {
            issuer: "automations",
            register(next) {
              if (worker) throw new Error("Duplicate worker owner.");
              worker = next;
            },
            async open(reference, reader) {
              const launch = peer("workflows", historyOwners);

              if (!launch)
                throw new Error("Enable Workflows to review private workers.");
              await launch(reference, reader);

              if (launch !== peer("workflows", historyOwners))
                throw new Error(
                  "Reopen the original worker to inspect its receipt.",
                );
            },
          },
          suggestions: {
            register(next: BotEvidenceOwner) {
              if (botOwner) throw new Error("Duplicate suggestion owner.");
              botOwner = next;
            },
            work() {
              const owner = peer("tasks", evidence);

              if (!owner?.background) return owner;
              const { background } = owner;

              function allowed(
                scope: Parameters<typeof background.inspect>[0],
              ) {
                return (
                  currentOwner() &&
                  peer("tasks", evidence) === owner &&
                  scope.audienceId === "private" &&
                  checkScope({
                    projectId: scope.projectId,
                    principalId: scope.ownerId,
                    operation: "bot_access_list",
                    hostId: "coordinator",
                  }) === "allowed"
                );
              }

              return {
                ...owner,
                background: {
                  inspect(scope) {
                    return allowed(scope) ? background.inspect(scope) : null;
                  },
                  read(scope, connection) {
                    if (!allowed(scope)) return null;
                    const rows = background.read(scope, connection);

                    return allowed(scope) ? rows : null;
                  },
                },
              };
            },
          },
        }),
      ...(trusted &&
        row.id === "tasks" && {
          evidence: {
            register(next: WorkEvidenceOwner) {
              if (workOwner) throw new Error("Duplicate evidence owner.");
              workOwner = next;
            },
            suggestions: () => peer("automations", suggestions),
          },
        }),
      ...(trusted &&
        row.id === "automations" && {
          maintenanceMemory: {
            read(scope, cursor) {
              return structuredClone(
                reflectionOwner()?.read(structuredClone(scope), cursor) ?? null,
              );
            },
            stage(scope, policy, edits, current) {
              const live = reflectionOwner();

              return (
                live?.stage(
                  structuredClone(scope),
                  policy,
                  structuredClone(edits),
                  () => current() && live === reflectionOwner(),
                ) ?? "conflict"
              );
            },
          },
          registerWorkProfiles(next) {
            if (workProfiles) throw new Error("Duplicate Work profile owner.");
            workProfiles = next;
          },
        }),
      ...(trusted &&
        row.id === "workspace-github" && {
          registerWorkFindings(next) {
            if (workFindings) throw new Error("Duplicate Work finding owner.");
            workFindings = next;
          },
        }),
      ...(trusted &&
        row.id === "tasks" && {
          workPublication: {
            profiles(workspace, project) {
              return (
                publicationOwner("automations", profiles)?.(
                  workspace,
                  project,
                ) ?? null
              );
            },
            findings(target) {
              return (
                publicationOwner("workspace-github", findings)?.findings(
                  structuredClone(target),
                ) ?? null
              );
            },
            async verifyAttempts(target, watch, head, epoch, revisions) {
              const issuer = publicationOwner("workspace-github", findings);

              if (!issuer)
                throw new Error(
                  "Reconnect Workspace GitHub and refresh the finding.",
                );
              await issuer.verifyAttempts(
                structuredClone(target),
                watch,
                head,
                epoch,
                [...revisions],
              );

              if (issuer !== publicationOwner("workspace-github", findings))
                throw new Error(
                  "Workspace GitHub changed. Refresh the finding.",
                );
            },
          },
        }),
      registerPrivatePool(next) {
        if (!trusted || row.id !== "account-pool" || pool)
          throw new Error("Invalid private account owner.");
        pool = next;
      },
      registerGrantVerifier(next) {
        if (!trusted || row.id !== "automations" || verifier)
          throw new Error("Invalid bot grant owner.");
        verifier = next;
      },
      registerReader(next, watch, knowledge) {
        if (!trusted || row.id !== "automations" || reader)
          throw new Error("Invalid bot read owner.");
        reader = { read: next, watch, knowledge };
      },
      ...(trusted &&
        row.id === "workspace-github" && {
          githubWatch: {
            mentions: {
              async resolve() {
                const owner = activeReader()?.watch?.mentions;

                if (!owner) return [];
                const items = await owner.resolve();

                return activeReader()?.watch?.mentions === owner
                  ? structuredClone(items)
                  : [];
              },
              async receive(input) {
                const owner = activeReader()?.watch?.mentions;

                if (!owner)
                  throw new Error("GitHub mention owner unavailable.");
                const result = await owner.receive(structuredClone(input));

                if (activeReader()?.watch?.mentions !== owner)
                  throw new Error("GitHub mention owner changed.");

                return structuredClone(result);
              },
            },
            grants(principal, repo, number, operation) {
              const grants = activeReader()?.watch?.grants(
                principal,
                repo,
                number,
                operation,
              );

              return grants ? structuredClone(grants) : [];
            },
            current(grant) {
              return (
                activeReader()?.watch?.current(structuredClone(grant)) === true
              );
            },
          },
        }),
      async read(request) {
        const owner = activeReader();

        if (!owner) throw new Error("Bot read unavailable.");

        return owner.read(row.id, structuredClone(request));
      },
      checkScope(scope) {
        return currentOwner() ? checkScope(scope) : "host-unavailable";
      },
      activeGrantSession(principalId, sessionId) {
        return currentOwner() && activeGrantSession(principalId, sessionId);
      },
      register(adapter: BotSourceAdapter) {
        if (
          !trusted ||
          source.adapter ||
          adapter.contract !== "scoped-read-v1" ||
          [
            adapter.describe,
            adapter.test,
            adapter.read,
            adapter.cancel,
            adapter.reconcile,
          ].some((fn) => typeof fn !== "function")
        )
          throw new Error("Invalid or duplicate scoped read adapter.");
        source.adapter = adapter;
      },
      inspect(id, minimum) {
        if (
          trusted &&
          id === "automations" &&
          ["omnyo--slack-bot", "omnyo--linear-bot", "tasks"].includes(row.id)
        ) {
          const owner = activePeer(id, minimum);

          return owner.kind === "active" ? { ...owner, adapter: null } : owner;
        }

        if (!trusted || row.id !== "automations") return { kind: "untrusted" };

        if (!currentOwner()) return { kind: "host-unavailable" };

        return inspect(id, minimum);
      },
    };

    return {
      trusted,
      directory,
      verifiedBuild() {
        const live = inspect(row.id, "0.0.0");

        return trusted &&
          live.kind === "active" &&
          live.registrationId === source.registrationId
          ? live.artifact
          : null;
      },
      bind(handle: object, digest: string) {
        if (!trusted || !digest) return;
        source.artifact = digest;
        registrations.set(handle, { row: { ...row }, source });

        if (lunaReader) lunaReaders.set(handle, lunaReader);

        if (worker) workerOwners.set(handle, worker);

        if (open) historyOwners.set(handle, open);

        if (pool) pools.set(handle, pool);

        if (botOwner) suggestions.set(handle, botOwner);

        if (workOwner) evidence.set(handle, workOwner);

        if (workProfiles) profiles.set(handle, workProfiles);

        if (workFindings) findings.set(handle, workFindings);

        if (reflection) reflections.set(handle, reflection);

        if (recall) recalls.set(handle, recall);

        if (reader) readers.set(handle, reader);

        if (verifier) verifiers.set(handle, verifier);
      },
    };
  }

  const prepareGrant: GrantVerifier = (...args) => {
    const owner = inspect("automations", "0.1.0");
    const handle = active("automations").handle;
    const verify = handle && verifiers.get(handle);

    if (owner.kind !== "active" || !verify)
      throw new Error("Bot grant owner unavailable.");
    const grant = verify(...structuredClone(args));
    const issuer = inspect(grant.issuer, "0.0.0");

    if (
      issuer.kind !== "active" ||
      !issuer.adapter ||
      grant.artifact !== issuer.artifact
    )
      throw new Error("Bot grant issuer changed.");

    return grant;
  };

  function privatePool() {
    const handle = active("account-pool").handle;

    return handle && inspect("account-pool", "0.0.0").kind === "active"
      ? pools.get(handle)
      : undefined;
  }

  function memory() {
    const row = inspect("memory", "0.2.0");
    const handle = active("memory").handle;

    return handle && row.kind === "active" && row.adapter
      ? recalls.get(handle)
      : undefined;
  }

  function currentWorker(
    reference: string,
    threadId: string,
    requestId: string,
  ) {
    const handle = active("automations").handle;

    return (
      !!handle &&
      inspect("automations", "0.1.0").kind === "active" &&
      workerOwners.get(handle)?.current(reference, threadId, requestId) === true
    );
  }

  return {
    currentWorker,
    candidate,
    prepareGrant,
    privatePool,
    inspect,
    privateRecall: () => memory()?.[0],
    prepareCheck: () => memory()?.[1],
  };
}
