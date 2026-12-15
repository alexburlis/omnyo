import {
  visibleQuestion,
  type PrivateWorkerAnswerTransport,
} from "../interactions/bot-worker-questions.js";
import { deliverPrivateQuestion } from "./private-knowledge.js";
import { createHash } from "node:crypto";
import { and, desc, inArray, eq, isNull } from "drizzle-orm";
import {
  botReservations,
  threadWaits,
  ordinaryThread,
  threads,
  getEnvironment,
  privateEnvironmentPrefix,
  getProject,
  getThread,
  getHost,
  isPrivateBotThread,
  listThreadQuestions,
  getSessionById,
  readCoordinatorStoreId,
} from "@omnyo/db";
import type { BotIntent, BotHostCommand } from "@omnyo/domain";
import type { BotSubmissionApi, ProtectedPoolRoute } from "@omnyo/plugin-sdk";
import { withWorkGate } from "./work-assignments.js";
import { experimental_privateAskHostContract as contract } from "@omnyo/plugin-sdk/host";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { createRegisteredPrivatePlacement } from "../environments/bot-placement-host.js";
import type { PlacementIntent } from "../environments/bot-placement.js";
import { callPluginHostRpc } from "../plugins/plugin-host-rpc.js";
import type { createBotSourceRegistry } from "../plugins/bot-source-registry.js";
import {
  createBotSubmissions,
  createValidatedBotLedger,
} from "./bot-submissions.js";
import { assertModelAllowedForProvider } from "./thread-execution-override.js";
import { readScheduledInput } from "./scheduled-input.js";
import { botDigest, threadScope, type ResolveBotPolicy } from "./bot-ledger.js";
import { shapeThreadMessageResponse } from "./timeline-response-shaping.js";

type Registry = ReturnType<typeof createBotSourceRegistry>;

type Home = NonNullable<BotSubmissionApi["privateAsk"]>;

type ActivePool = NonNullable<ReturnType<Registry["privatePool"]>>;

type Account = Awaited<ReturnType<ActivePool["review"]>>;

export interface ProtectedInvestigation {
  accept(threadId: string): void;
  beforeHandoff(threadId: string): Promise<void>;
  run(
    threadId: string,
    respond: () => Promise<string>,
    signal: AbortSignal,
  ): Promise<"completed" | "failed" | "stopped">;
  settle(
    threadId: string,
    receiptId: string,
    outcome: "completed" | "failed" | "stopped" | "unstarted",
  ): void;
}

type Prepared = {
  actor: string;
  intent: BotIntent;
  threadId: string | null;
  current: () => boolean;
  save: Parameters<Home["prepare"]>[3];
  sessionId: string;
  account: Account;
  pool: ActivePool;
  placement: PlacementIntent;
  identity: string;
};

const denied = "Review the original account, host and private Ask access.";

function changed(): never {
  throw new Error(denied);
}

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });

  return { promise, resolve, reject };
}

async function answer(
  response: Response,
  current: () => boolean,
  selection = false,
) {
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("content-type")?.startsWith("text/event-stream")
  ) {
    await response.body?.cancel();

    return changed();
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();

  let buffer = "",
    text = "",
    length = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done || !current() || (length += value.length) > 2_000_000)
        return changed();
      const lines = (buffer + value).split("\n");
      buffer = lines.pop()!;

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));

        if (
          event.type === "response.output_text.delta" &&
          typeof event.delta === "string"
        )
          text += event.delta;

        if (
          event.type === "response.completed" &&
          event.response?.status === "completed"
        ) {
          if (text.trim() && text.length <= 32768) return text;

          if (selection) return "";

          return changed();
        }

        if (
          ["response.failed", "response.incomplete", "error"].includes(
            event.type,
          )
        )
          return changed();
      }
    }
  } finally {
    await reader.cancel();
  }
}

function validInvestigationGrants(
  grants: BotIntent["grants"],
  scope: BotIntent["executionConfinement"],
) {
  if (!scope) return grants.length === 0;

  if (grants.some((g) => g.issuer !== "workspace-github")) return false;
  const operations = grants.map((g) => g.operation);

  if (scope.kind === "approved-edit" && operations.pop() !== "github.diff.read")
    return false;

  return (
    !operations.length ||
    (operations.length === 1 && operations[0] === "github.logs.read")
  );
}

export function createPrivateAskRuntime(
  deps: LoggedPendingInteractionWorkSessionDeps &
    Pick<AppDeps, "workerQuestions">,
  registry: Registry,
) {
  const { db, hub } = deps;

  const running = new Map<
    string,
    { id: string; route: () => ProtectedPoolRoute | null; stop: () => void }
  >();

  type Continuation = {
    text: string;
    delivery: ReturnType<typeof pendingResult<(committed: boolean) => void>>;
  };

  const continuations = new Map<
    string,
    {
      requestId: string;
      accept(text: string): Promise<(committed: boolean) => void>;
      ready(): boolean;
      changed(): void;
    }
  >();

  const workerAnswers: PrivateWorkerAnswerTransport = {
    accepts(threadId, requestId) {
      const current = continuations.get(threadId);

      return current?.requestId === requestId && current.ready();
    },

    async deliver(threadId, requestId, text) {
      const current = continuations.get(threadId);

      if (current?.requestId !== requestId || !current.ready())
        return changed();

      return current.accept(text);
    },

    changed(threadId) {
      continuations.get(threadId)?.changed();
    },
  };

  async function answerSelection(
    threadId: string,
    requestId: string,
    instructions: string,
    input: string,
    send: (instructions: string, input: string) => Promise<Response>,
    current: () => boolean,
    signal: AbortSignal,
  ) {
    const received = pendingResult<Continuation | null>();

    const hasQuestions = () =>
      listThreadQuestions(db, threadId).some((q) =>
        visibleQuestion(deps.workerQuestions, threadId, q.id),
      );

    let waiting = false;
    let pending: Continuation | null = null;
    const stop = () => received.resolve(null);

    signal.addEventListener("abort", stop, { once: true });
    continuations.set(threadId, {
      requestId,
      ready: () => !signal.aborted && !pending,
      accept(text) {
        const delivery = pendingResult<(committed: boolean) => void>();
        pending = { text, delivery };
        received.resolve(pending);

        return delivery.promise;
      },
      changed() {
        if (waiting && !pending && !hasQuestions()) stop();
      },
    });

    try {
      const reply = await answer(
        await send(instructions, input),
        current,
        true,
      );

      if (!pending && !hasQuestions()) return reply;
      waiting = true;

      if (signal.aborted) return changed();

      const continuation = await received.promise;

      if (!current()) return changed();

      if (!continuation) return reply;

      const confirmed = pendingResult<boolean>();

      const result = await answer(
        await send(
          instructions,
          JSON.stringify({
            ...JSON.parse(input),
            priorReply: reply,
            ownerAnswer: continuation.text,
          }),
        ),
        current,
      );

      if (!current()) return changed();
      continuation.delivery.resolve(confirmed.resolve);

      if (!(await confirmed.promise) || !current()) return changed();

      return result;
    } catch (error) {
      received.promise.then((continuation) =>
        continuation?.delivery.reject(error),
      );
      stop();
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      continuations.delete(threadId);
    }
  }

  function session(hostId: string) {
    const id = hub.getDaemonSessionIdForHost(hostId);

    return id ? getSessionById(db, { sessionId: id }) : null;
  }

  function launcher(hostId: string) {
    const artifact = deps.pluginHostArtifacts.get("provider-codex");

    if (
      !artifact ||
      hub.getDaemonPlatformForHost(hostId) !== "darwin" ||
      registry.inspect("provider-codex", "0.1.0").kind !== "active" ||
      registry.inspect("environment-personal-workspace", "0.0.0").kind !==
        "active" ||
      !registry.privatePool()
    )
      return null;

    return artifact;
  }

  const revision = (a: Account) =>
    botDigest([a.accountIdentity, a.revision, a.upstream]);

  function messageForOwner(ownerId: string, projectId: string, id: string) {
    const [threadId, seq] = id.split("#msg=");

    if (
      !threadId ||
      !seq ||
      getProject(db, projectId)?.ownerUserId !== ownerId ||
      getProject(db, projectId)?.deletedAt !== null
    )
      return null;

    if (
      !/^[1-9]\d*$/.test(seq) ||
      id !== threadId + "#msg=" + seq ||
      !Number.isSafeInteger(Number(seq))
    )
      return null;
    const thread = getThread(db, threadId);

    if (
      !thread ||
      thread.ownerUserId !== ownerId ||
      thread.projectId !== projectId ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      isPrivateBotThread(db, threadId)
    )
      return null;

    try {
      const { message } = shapeThreadMessageResponse(db, thread, {
        seq: Number(seq),
        before: 0,
        after: 0,
        includeClearedContextHistory: false,
        completedTurnDisplay: "collapse",
        maxSeq: Number.MAX_SAFE_INTEGER,
      });

      return message.messageSeq === Number(seq) ? message.text : null;
    } catch {
      return null;
    }
  }

  function bind(
    caller: () => { userId: string; actor: string },
    investigation?: ProtectedInvestigation,
    grantCaller?: (
      userId: string,
      sessionId: string,
    ) => ReturnType<typeof caller>,
    scheduled = false,
  ): BotSubmissionApi {
    const prepared = new Map<string, Prepared>();

    function project(id: string) {
      const p = getProject(db, id);

      return p && p.deletedAt === null && p.ownerUserId === caller().userId
        ? p.name
        : null;
    }

    function check(p: Prepared) {
      const r = p.intent.route;

      return (
        caller().actor === p.actor &&
        p.current() &&
        registry.privatePool() === p.pool &&
        hub.getDaemonSessionIdForHost(r.hostId) === p.sessionId &&
        launcher(r.hostId)?.digest === r.launcherRevision &&
        p.account.validUntil > Date.now()
      );
    }

    const resolve: ResolveBotPolicy = (intent, actor) => {
      const p = prepared.get(intent.operationKey);

      if (
        !p ||
        p.actor !== actor ||
        botDigest(p.intent) !== botDigest(intent) ||
        !check(p)
      )
        return { kind: "held", reason: denied };

      const { accountId, accountRevision, routeId, allowanceId, model } =
        intent.route;

      return {
        kind: "verified",
        intentDigest: botDigest(intent),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        unattended: scheduled,
        includedOnly: true,
        allowance: {
          accountId,
          accountRevision,
          accountIdentity: p.account.accountIdentity,
          routeId,
          allowanceId,
          model,
          upstream: p.account.upstream,
          remaining: 1,
          validUntil: p.account.validUntil,
        },
        confinement: true,
        transcriptFence: true,
        manualQueued: false,
        limits: {},
      };
    };

    function submissions() {
      const { userId, actor } = caller();

      return createBotSubmissions(
        deps,
        userId,
        actor,
        resolve,
        scheduled
          ? (id, revision, scope, key, role, route) => {
              if (
                !scope.unattended ||
                !scope.rule ||
                (scope.operation !== "private.ask" &&
                  !(
                    investigation &&
                    ["github.logs.read", "github.diff.read"].includes(
                      scope.operation,
                    )
                  ))
              )
                return changed();

              const grant = registry.prepareGrant(
                id,
                revision,
                { ...scope, rule: null },
                key,
                role,
                route,
              );

              if (grant.duration !== "project") return changed();

              return grant;
            }
          : registry.prepareGrant,
        investigation?.accept,
      );
    }

    const message = (projectId: string, id: string) =>
      messageForOwner(caller().userId, projectId, id);

    const privateAsk: Home = {
      policy: 3,
      project,
      available: (host) => !!launcher(host),
      source(projectId, id, revision) {
        const value = message(projectId, id);

        return (
          value !== null &&
          createHash("sha256").update(value).digest("hex") === revision
        );
      },
      workerReceipt(ownerId, intent, sources) {
        if (
          investigation ||
          scheduled ||
          intent.mode !== "interactive" ||
          intent.executionConfinement ||
          intent.purpose !== "private-ask" ||
          intent.audience !== "private" ||
          intent.kind !== "turn" ||
          intent.grants.length !== 1 ||
          intent.storeId !== readCoordinatorStoreId(db)
        )
          return null;

        const row = db
          .select()
          .from(botReservations)
          .where(eq(botReservations.operationKey, intent.operationKey))
          .get();

        if (!row?.threadId || row.digest !== botDigest(intent)) return null;
        const thread = getThread(db, row.threadId);
        const project = getProject(db, intent.projectId);

        if (
          !project ||
          project.ownerUserId !== ownerId ||
          project.deletedAt !== null ||
          !thread ||
          thread.projectId !== project.id ||
          thread.ownerUserId !== ownerId ||
          thread.deletedAt !== null ||
          thread.archivedAt !== null ||
          thread.protectionDigest !== botDigest(threadScope(intent)) ||
          thread.protectionScopeJson !== JSON.stringify(threadScope(intent))
        )
          return null;

        for (const source of sources) {
          const message = messageForOwner(ownerId, project.id, source.id);

          if (
            message === null ||
            createHash("sha256").update(message).digest("hex") !==
              source.revision
          )
            return null;
        }

        return {
          requestId: row.id,
          digest: row.digest,
          threadId: thread.id,
          queuedMessageId: row.queuedMessageId,
          state: row.state,
          lastContact: row.lastContact,
        };
      },
      openWaits(projectId) {
        const { userId } = caller();

        if (scheduled || investigation || !project(projectId)) return changed();

        return db
          .select({
            threadId: threadWaits.threadId,
            id: threadWaits.id,
            generation: threadWaits.generation,
            kind: threadWaits.kind,
            changedAt: threadWaits.updatedAt,
          })
          .from(threadWaits)
          .innerJoin(threads, eq(threadWaits.threadId, threads.id))
          .where(
            and(
              eq(threads.ownerUserId, userId),
              eq(threads.projectId, projectId),
              isNull(threads.deletedAt),
              isNull(threads.archivedAt),
              ordinaryThread(db),
              isNull(threadWaits.questionId),
              inArray(threadWaits.status, ["live", "evaluating"]),
            ),
          )
          .orderBy(desc(threadWaits.updatedAt), threadWaits.id)
          .limit(501)
          .all();
      },
      questions(projectId, home) {
        if (!project(projectId)) return changed();

        return listThreadQuestions(
          db,
          undefined,
          false,
          caller().userId,
        ).flatMap((q) => {
          const thread = getThread(db, q.threadId);

          if (
            thread?.projectId !== projectId ||
            (isPrivateBotThread(db, q.threadId) && q.threadId !== home)
          )
            return [];

          return [
            {
              id: q.id,
              threadId: q.threadId,
              title: q.question.prompt,
              required: q.question.mode === "required",
              revision: q.revision,
              updatedAt: q.updatedAt,
            },
          ];
        });
      },
      obligations(threadId) {
        const thread = getThread(db, threadId);

        if (
          !thread ||
          thread.ownerUserId !== caller().userId ||
          !isPrivateBotThread(db, threadId)
        )
          return changed();

        const open = db
          .select({ id: botReservations.id })
          .from(botReservations)
          .where(
            and(
              eq(botReservations.threadId, threadId),
              isNull(botReservations.settledAt),
            ),
          )
          .all();

        return [
          ...open.map(() => "Private reply pending."),
          ...listThreadQuestions(db, threadId).map(
            () => "Answer the outstanding question.",
          ),
        ];
      },
      async account(scope) {
        const { userId } = caller();

        if (
          scope.operation === "schedule.input" &&
          scope.unattended &&
          !scope.rule &&
          scope.principalId === userId &&
          scope.organizationId === scope.projectId &&
          scope.accountId === "workspace" &&
          scope.purpose === "source-read"
        ) {
          const text = message(scope.projectId, scope.resourceId);

          if (text === null) return { kind: "denied" };

          return {
            kind: "connected",
            accountId: "workspace",
            organizationId: scope.projectId,
            accountLabel: "Private project message",
            connectionRevision: createHash("sha256").update(text).digest("hex"),
            resourceId: scope.resourceId,
            resourceLabel: scope.resourceId,
            operations: ["schedule.input"],
            validatedAt: Date.now(),
            validUntil: Date.now() + 60000,
          };
        }

        const pool = registry.privatePool();

        if (
          !pool ||
          scope.principalId !== userId ||
          scope.operation !== "private.ask" ||
          scope.purpose !== "private-ask" ||
          scope.rule ||
          scope.organizationId !== "account-pool" ||
          scope.resourceId !== scope.projectId ||
          !project(scope.projectId)
        )
          return { kind: "denied" };

        try {
          const a = await pool.review(
            scope.accountId,
            userId,
            AbortSignal.timeout(15000),
          );

          if (registry.privatePool() !== pool) return { kind: "unavailable" };

          return {
            kind: "connected",
            accountId: scope.accountId,
            organizationId: scope.organizationId,
            accountLabel: a.label,
            connectionRevision: revision(a),
            resourceId: scope.projectId,
            resourceLabel: project(scope.projectId) ?? changed(),
            operations: ["private.ask"],
            validatedAt: Date.now(),
            validUntil: a.validUntil,
          };
        } catch {
          return { kind: "unavailable" };
        }
      },
      async prepare(request, selection, current, save) {
        const { userId: ownerId, actor } = caller();
        const { threadId, hostId, model, reasoningLevel } = selection;

        const {
          workspaceId,
          assignmentId,
          projectId,
          generation,
          operationKey,
          audience,
        } = request;

        const original = session(hostId);
        const pool = registry.privatePool();
        const artifact = launcher(hostId);
        const grant = request.grants[0];
        const storeId = readCoordinatorStoreId(db);

        if (
          !original ||
          !pool ||
          !artifact ||
          !grant ||
          !storeId ||
          !current() ||
          !project(projectId) ||
          prepared.has(operationKey) ||
          audience !== "private" ||
          grant.issuer !== "automations" ||
          grant.operation !== "private.ask" ||
          grant.resourceId !== projectId ||
          !!request.executionConfinement !== !!investigation ||
          !validInvestigationGrants(
            request.grants.slice(1),
            request.executionConfinement,
          ) ||
          request.mode !== (scheduled ? "unattended" : "interactive") ||
          request.kind !== "turn" ||
          request.purpose !== "private-ask" ||
          request.attemptId !== operationKey ||
          request.rootId ||
          request.parentId ||
          !!request.rule !== scheduled
        )
          return changed();

        const account = await pool.review(
          grant.accountId,
          ownerId,
          AbortSignal.timeout(15000),
        );

        if (revision(account) !== grant.connectionRevision) return changed();

        const placement: PlacementIntent = {
          ownerId,
          threadId,
          revision: request.contextDigest,
          need: "empty",
          key: {
            workspaceId,
            assignmentId,
            projectId,
            generation,
            audience,
            hostId,
            operationId: operationKey,
          },
        };

        const provider = createRegisteredPrivatePlacement(deps, () => {
          if (
            caller().actor !== actor ||
            !current() ||
            session(hostId)?.id !== original.id ||
            launcher(hostId)?.digest !== artifact.digest
          )
            return changed();

          return true;
        });

        selection.recordHost(original.instanceId);
        const placed = await provider.place(placement);

        if (placed.kind !== "empty") return changed();

        const intent: BotIntent = {
          ...request,
          storeId,
          route: {
            hostId,
            hostIdentity: original.instanceId,
            environment: placed.directory.path,
            providerId: "codex",
            launcherRevision: artifact.digest,
            profileId: null,
            accountId: grant.accountId,
            accountRevision: account.revision,
            allowanceId: revision(account),
            routeId: "private-ask/" + operationKey,
            model,
            reasoningLevel,
            permissionMode: "accept-edits",
            tools: [],
            roots: [],
            destinations: [],
            credentialRefs: [],
          },
        };

        prepared.set(operationKey, {
          actor,
          intent: structuredClone(intent),
          threadId,
          current,
          save,
          sessionId: original.id,
          account,
          pool,
          placement,
          identity: placed.directory.identity,
        });

        return intent;
      },
      async release(intent) {
        const p = prepared.get(intent.operationKey);
        const { userId: ownerId, actor } = caller();

        const {
          operationKey,
          workspaceId,
          assignmentId,
          projectId,
          generation,
          audience,
          route,
        } = intent;

        const { hostId, hostIdentity } = route;
        const env = getEnvironment(db, privateEnvironmentPrefix + operationKey);

        if (!env) return "unused";

        if (
          env.projectId !== projectId ||
          env.hostId !== hostId ||
          (p &&
            (p.actor !== actor ||
              p.intent.contextDigest !== intent.contextDigest ||
              ("storeId" in intent &&
                botDigest(p.intent) !== botDigest(intent))))
        )
          return changed();

        const placement = createRegisteredPrivatePlacement(deps, () => {
          if (
            caller().actor !== actor ||
            session(hostId)?.instanceId !== hostIdentity
          )
            return changed();

          const row = db
            .select()
            .from(botReservations)
            .where(eq(botReservations.operationKey, operationKey))
            .get();

          if (
            row &&
            (!("storeId" in intent) ||
              row.state.phase !== "terminal" ||
              row.actor !== actor ||
              row.digest !== botDigest(intent))
          )
            return changed();

          return true;
        });

        try {
          if (env.status !== "destroyed")
            await placement.retire(
              p?.placement ?? {
                ownerId,
                threadId: env.ownerThreadId,
                need: "empty",
                revision: intent.contextDigest,
                key: {
                  workspaceId,
                  assignmentId,
                  projectId,
                  generation,
                  audience,
                  hostId,
                  operationId: operationKey,
                },
              },
            );
        } finally {
          prepared.delete(operationKey);
        }

        return "removed";
      },
    };

    return {
      ...(grantCaller &&
        !investigation && {
          scheduled(ownerId: string, sessionId: string) {
            const boundOwner = ownerId,
              boundGrantSession = sessionId;

            const owner = () => grantCaller(boundOwner, boundGrantSession);
            const api = bind(owner, undefined, undefined, true);

            const host = (hostId: string, model?: string) => {
              const current = session(hostId);
              const machine = getHost(db, hostId);

              if (
                !current ||
                current.status !== "active" ||
                current.leaseExpiresAt <= Date.now() ||
                current.hostId !== hostId ||
                !machine?.executionEnabled ||
                machine.phase !== "active" ||
                machine.availability !== "available" ||
                machine.destroyedAt !== null ||
                machine.ownerUserId !== owner().userId
              )
                return changed();

              if (model)
                assertModelAllowedForProvider(deps, {
                  hostId,
                  providerId: "codex",
                  model,
                  ownerUserId: owner().userId,
                  claudeProfileId: null,
                  cwd: null,
                });

              return {
                storeId: readCoordinatorStoreId(db) ?? changed(),
                hostIdentity: current.instanceId,
                launcherRevision: launcher(hostId)?.digest ?? null,
              };
            };

            return {
              ...api,
              host,
              async upkeep({
                ownerId,
                sessionId,
                attemptId,
                intent,
                zone,
                cap,
                current,
              }) {
                if (ownerId !== boundOwner || sessionId !== boundGrantSession)
                  return changed();
                const { actor } = owner();
                const pool = registry.privatePool();
                const { route, grants } = intent;
                const grant = grants[0];
                const host = session(route.hostId);

                if (
                  owner().userId !== ownerId ||
                  !pool ||
                  !host ||
                  host.instanceId !== route.hostIdentity ||
                  intent.storeId !== readCoordinatorStoreId(db) ||
                  !!intent.executionConfinement ||
                  intent.policyRevision !== 3 ||
                  !grant ||
                  grants.length !== 1 ||
                  grant.issuer !== "automations" ||
                  grant.operation !== "private.ask" ||
                  grant.resourceId !== intent.projectId ||
                  grant.accountId !== route.accountId ||
                  route.providerId !== "codex" ||
                  route.tools.length ||
                  route.roots.length ||
                  route.credentialRefs.length ||
                  route.destinations.length ||
                  route.environment !== "text" ||
                  route.profileId !== null ||
                  !intent.rule ||
                  !intent.rule.id ||
                  intent.parentId ||
                  intent.rootId ||
                  intent.mode !== "unattended" ||
                  intent.audience !== "private" ||
                  intent.purpose !== "upkeep" ||
                  intent.kind !== "text" ||
                  !attemptId ||
                  intent.attemptId !== attemptId ||
                  intent.operationKey !== "upkeep/" + attemptId ||
                  ![1, 2].includes(cap) ||
                  !current()
                )
                  return changed();

                const original = botDigest(intent);

                const account = await pool.review(
                  grant.accountId,
                  ownerId,
                  AbortSignal.timeout(15000),
                );

                const active = () =>
                  current() &&
                  registry.privatePool() === pool &&
                  owner().actor === actor &&
                  host.id === session(route.hostId)?.id &&
                  launcher(route.hostId)?.digest === route.launcherRevision &&
                  grant.connectionRevision === revision(account) &&
                  route.allowanceId === revision(account) &&
                  route.accountRevision === account.revision &&
                  account.validUntil > Date.now() &&
                  botDigest(intent) === original;

                if (!active()) return changed();

                const { ledger } = createValidatedBotLedger(
                  deps,
                  ownerId,
                  actor,
                  (candidate, principal) => {
                    if (
                      principal !== actor ||
                      botDigest(candidate) !== original ||
                      !active()
                    )
                      return { kind: "held", reason: denied };

                    const manual = db
                      .select({ id: botReservations.id })
                      .from(botReservations)
                      .where(
                        and(
                          eq(botReservations.workspaceId, intent.workspaceId),
                          isNull(botReservations.settledAt),
                        ),
                      )
                      .all();

                    return {
                      kind: "verified",
                      intentDigest: original,
                      zone,
                      unattended: true,
                      includedOnly: true,
                      allowance: {
                        accountId: grant.accountId,
                        accountRevision: account.revision,
                        accountIdentity: account.accountIdentity,
                        routeId: route.routeId,
                        allowanceId: revision(account),
                        model: route.model,
                        upstream: account.upstream,
                        remaining: 1,
                        validUntil: account.validUntil,
                      },
                      confinement: true,
                      transcriptFence: true,
                      manualQueued: manual.some(
                        (entry) => entry.id !== requestId,
                      ),
                      limits: { assignment: cap, wallMs: 60_000 },
                    };
                  },
                  (id, revision, scope, key, role, route) => {
                    if (
                      scope.purpose !== "upkeep" ||
                      scope.operation !== "private.ask" ||
                      !scope.unattended ||
                      !scope.rule
                    )
                      return changed();

                    const prepared = registry.prepareGrant(
                      id,
                      revision,
                      { ...scope, purpose: "private-ask", rule: null },
                      key,
                      role,
                      route,
                    );

                    if (prepared.duration !== "project") return changed();

                    return prepared;
                  },
                );

                let requestId: string | undefined;

                if (ledger.lookup(actor, intent)) return changed();
                const receipt = await ledger.reserve(actor, intent);
                requestId = receipt.requestId;

                if (receipt.state.phase !== "queued") return changed();
                const id = requestId;
                let phase: "reserved" | "admitted" | "settled" = "reserved";

                return {
                  current: () => phase !== "settled" && active(),
                  admit() {
                    if (phase !== "reserved" || !active()) return false;
                    let accepted = false;
                    ledger.handoff(
                      id,
                      ({ intent: issued, deadline }) => {
                        if (
                          !active() ||
                          botDigest(issued) !== original ||
                          deadline <= Date.now()
                        )
                          return changed();
                        accepted = true;
                      },
                      actor,
                    );

                    if (!accepted) return false;
                    ledger.record(id, "started");
                    phase = "admitted";

                    return true;
                  },
                  settle(outcome) {
                    if (phase === "settled") return;
                    ledger.record(
                      id,
                      phase === "reserved"
                        ? "unstarted"
                        : outcome === "consumed"
                          ? "completed"
                          : "failed",
                    );
                    phase = "settled";
                  },
                };
              },
              async reviewModel(
                hostId: string,
                accountId: string,
                model: string,
              ) {
                const pool = registry.privatePool();

                if (!pool || !host(hostId, model).launcherRevision)
                  return changed();

                const account = await pool.review(
                  accountId,
                  ownerId,
                  AbortSignal.timeout(15000),
                );

                if (
                  pool !== registry.privatePool() ||
                  account.validUntil <= Date.now()
                )
                  return changed();

                return {
                  accountRevision: account.revision,
                  allowanceId: revision(account),
                };
              },
              readInput(request, hostId, inputId, current, modelRoute) {
                const active = host(hostId);

                return readScheduledInput(
                  db,
                  owner(),
                  request,
                  hostId,
                  active.hostIdentity,
                  inputId,
                  registry.prepareGrant,
                  () =>
                    host(hostId).hostIdentity === active.hostIdentity &&
                    current(),
                  () =>
                    messageForOwner(owner().userId, request.projectId, inputId),
                  modelRoute,
                );
              },
            };
          },
        }),
      privateAsk,
      reserve: async () => changed(),
      lookupReceipt: (i) => submissions().lookupReceipt(i),
      async submit(input) {
        const { intent: i, threadId, text } = input;
        const api = submissions();
        const prior = await api.lookupReceipt(i);

        if (prior) return prior;
        const p = prepared.get(i.operationKey);

        if (
          !p ||
          !check(p) ||
          p.threadId !== threadId ||
          botDigest(p.intent) !== botDigest(i)
        )
          return changed();
        const accepted = await api.submit(input);
        const id = accepted.requestId;
        const thread = accepted.threadId ?? changed();

        function finish(
          outcome: "completed" | "failed" | "stopped" | "unstarted",
          cancel = false,
        ) {
          if (!investigation)
            return cancel
              ? api.cancel(id)
              : api.receive(p!.sessionId, id, outcome);

          return db.$client
            .transaction(() => {
              investigation.settle(thread, id, outcome);

              return cancel
                ? api.cancel(id)
                : api.receive(p!.sessionId, id, outcome);
            })
            .immediate();
        }

        if (investigation) {
          try {
            await investigation.beforeHandoff(thread);
          } catch {
            return finish("unstarted", true);
          }
        }

        const commands: BotHostCommand[] = [];
        const handoff = await api.handoff(id, (c) => commands.push(c));
        const command = commands[0];

        if (!command)
          return handoff.state.phase === "waiting"
            ? finish("unstarted", true)
            : handoff;
        const hostId = i.route.hostId;
        const controller = new AbortController();

        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(Math.max(1, command.deadline - Date.now())),
        ]);

        const route = () => api.poolRoute(thread);

        const current = () =>
          !signal.aborted && check(p) && route()?.kind === "included";

        let started = false;
        running.set(thread, { id, route, stop: () => controller.abort() });

        try {
          const artifact = launcher(hostId) ?? changed();

          if (!current()) return finish("unstarted");

          const result = contract.preparePrivateTurn.output.parse(
            await callPluginHostRpc(deps, {
              pluginId: "provider-codex",
              hostId,
              contract,
              artifact,
              method: "preparePrivateTurn",
              input: {
                id,
                deadline: command.deadline,
                intent: i,
                directory: { path: i.route.environment, identity: p.identity },
                text,
              },
              omitContributedEnvironment: true,
              signal,
            }),
          );

          const reviewed = JSON.parse(text);

          const expected = JSON.stringify({
            question: reviewed.question,
            evidence:
              reviewed.excerpt === null
                ? []
                : [
                    {
                      id: "excerpt",
                      revision: i.contextDigest,
                      text: reviewed.excerpt,
                    },
                  ],
          });

          if (
            result.id !== id ||
            result.instructions !== reviewed.role ||
            result.input !== expected ||
            !current()
          )
            return finish("unstarted");
          const bound = route();

          if (bound?.kind !== "included" || bound.requestId !== id)
            return changed();

          const respond = async () => {
            if (!current()) return changed();
            api.receive(p.sessionId, id, "started");
            started = true;

            const send = (instructions: string, input: string) =>
              withWorkGate(db, thread, () => {
                if (!current()) return changed();

                return p.pool.send(
                  bound,
                  instructions,
                  input,
                  i.route.reasoningLevel,
                  signal,
                );
              });

            const textResult = i.destination.startsWith("side-chat/")
              ? await answerSelection(
                  thread,
                  id,
                  result.instructions,
                  result.input,
                  send,
                  current,
                  signal,
                )
              : investigation ||
                  i.executionConfinement ||
                  i.rule ||
                  i.parentId ||
                  i.mode !== "interactive"
                ? await answer(
                    await send(result.instructions, result.input),
                    current,
                  )
                : await deliverPrivateQuestion(
                    registry,
                    { requestId: id, threadId: thread, intent: i },
                    { role: result.instructions, input: result.input },
                    current,
                    () => controller.abort(),
                    send,
                    answer,
                  );

            if (!current()) return changed();
            const answered = api.receive(p.sessionId, id, "answered");

            if (!investigation)
              p.save(
                answered,
                textResult,
                "Private empty directory. Cleanup pending.",
              );

            return textResult;
          };

          if (investigation)
            return finish(await investigation.run(thread, respond, signal));
          await respond();

          return api.receive(p.sessionId, id, "completed");
        } catch {
          if (investigation && !started) return finish("unstarted");

          return finish(controller.signal.aborted ? "stopped" : "failed");
        } finally {
          running.delete(thread);
        }
      },
    };
  }

  return {
    bind,
    workerAnswers,
    hostIdentity(hostId: string) {
      return launcher(hostId) ? session(hostId)?.instanceId : null;
    },
    route: (thread: string) => running.get(thread)?.route(),
    stop: (id: string) => {
      const run = [...running.values()].find((r) => r.id === id);

      if (!run) return false;
      run.stop();

      return true;
    },
  };
}
