import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import {
  hash,
  Knowledge,
  requireMemory,
  targetMatches,
  type MemoryAccess,
} from "./bot-memory-data.js";
import { memoryContext } from "./bot-memory-context.js";
import { prepareCheck, type CheckKey } from "./bot-memory-check.js";
import type { Head } from "./bot-memory-contract.js";
import type { Task } from "./bot-memory-selection.js";
import {
  settings,
  type Library,
  type LearningPolicy,
  type Turn,
} from "./bot-memory-turn.js";
import type { DirectPorts } from "./bot-memory-rpc.js";

type Directory = NonNullable<BotSourceDirectory["knowledge"]>;

type Request = NonNullable<ReturnType<Directory["request"]>>;

function matches(
  access: MemoryAccess,
  request: Request | null,
): request is Request {
  const s = access.scope;

  return (
    !!request &&
    request.workspaceId === s.workspaceId &&
    request.ownerUserId === access.actor &&
    request.botId === s.botId &&
    targetMatches(request, s) &&
    access.current()
  );
}

function taskFor(k: Knowledge, question: string, recall: boolean): Task {
  const review = /^\s*review knowledge ([a-z0-9-]{1,128})\s*$/iu.exec(question);

  const action =
    /^\s*(?:investigate|edit|diagnose|next step for)\s+([^\s,]+)(?:\s+(.+))?/iu.exec(
      question,
    );

  const resource = /\b(github:\d+)@([0-9a-f]{40,64})\s+([\w./-]+)/u.exec(
    question,
  );

  const resources = resource
    ? [{ id: resource[1]!, revision: resource[2]!, anchors: [resource[3]!] }]
    : [];

  const changed = review
    ? k.db
        .prepare<[string, string], Head>(
          "SELECT id,version,deletion_generation deletionGeneration FROM bot_fact_versions WHERE scope=? AND change_id=?",
        )
        .all(k.scope, review[1]!)
    : [];

  const temporary =
    /\b(?:for now|instead|this time|ignore|without (?:prior |using )?(?:memory|knowledge))\b/iu.test(
      question,
    );

  const operation = temporary
    ? "live"
    : review
      ? "review"
      : recall
        ? "recall"
        : action
          ? "investigate"
          : "live";

  return {
    operation,
    title: "",
    terms: action?.[2] ?? question,
    entities: action ? [action[1]!] : [],
    keys: [],
    resources,
    changed,
    overrides: [],

    applies: (fact) =>
      fact.kind === "procedure"
        ? fact.evidence.some((e) => e.issuer === "local-check") &&
          !!resource &&
          fact.conditions === "After editing " + resource[3]
        : !fact.conditions && !fact.qualifier,
  };
}

function privateTurn(
  request: Request,
  access: MemoryAccess,
  permitted: LearningPolicy,
): Turn {
  return {
    access,
    requestId: request.requestId,
    turnId: request.operationKey,
    threadId: request.threadId,
    contextId: hash(["fresh-private-ask", request.requestId]),
    origin: "private",
    purpose: "private-ask",
    inputDigest: request.contextDigest,
    permitted,
  };
}

type Reader = (request: CheckKey) => {
  access: MemoryAccess;
  allowed: LearningPolicy;
  assignmentRevision: number;
} | null;

export function directRecall(directory: Directory, reader: Reader) {
  const active = new Map<string, { scope: string; interrupt(): void }>();
  let storage: Library | undefined;

  function invalidate(access: MemoryAccess) {
    if (!storage) return;
    const scope = new Knowledge(storage.db, access).scope;

    for (const run of active.values()) if (run.scope === scope) run.interrupt();
  }

  const ports: Pick<
    DirectPorts,
    "activate" | "canViewRequest" | "history" | "invalidateTurn"
  > = {
    activate(library) {
      storage = library;
      directory.registerPrivateRecall(
        (requestId, question, recall, interrupt) => {
          const request = directory.request(requestId);

          if (!request) return null;
          requireMemory(!request.settled && !active.has(requestId));
          const source = reader(request);
          requireMemory(
            source &&
              matches(source.access, request) &&
              source.assignmentRevision === request.assignmentRevision,
          );
          const turn = privateTurn(request, source.access, source.allowed);

          const k = new Knowledge(library.db, source.access);
          const enabled = settings(k, source.allowed).effective.recall;
          requireMemory(
            !recall || enabled,
            "Recall is off for this assignment.",
          );

          const service = memoryContext(
            library,
            turn,
            taskFor(k, enabled ? question : "", recall),
          );

          const run = { scope: k.scope, interrupt };
          active.set(requestId, run);

          return {
            ...service,
            current(batch) {
              const latest = directory.request(requestId);

              return (
                active.get(requestId) === run &&
                !!latest &&
                !latest.settled &&
                latest.threadId === request.threadId &&
                latest.operationKey === request.operationKey &&
                latest.contextDigest === request.contextDigest &&
                matches(source.access, latest) &&
                service.current(batch)
              );
            },
            close() {
              if (active.get(requestId) === run) active.delete(requestId);
            },
          };
        },
        (key) => {
          const owner = reader(key);

          if (
            !owner ||
            owner.access.scope.botId !== key.botId ||
            owner.assignmentRevision !== key.assignmentRevision
          )
            return null;

          return prepareCheck(
            directory,
            library,
            key,
            owner.access,
            owner.allowed,
          );
        },
      );
    },
    canViewRequest(access, id) {
      return matches(access, directory.request(id));
    },
    history(owner, id) {
      if (!storage) return null;
      const k = new Knowledge(storage.db, owner);

      const row = storage.db
        .prepare<
          [string, string, string],
          { request: string; mode: string | null }
        >(
          "SELECT request,mode FROM bot_turns WHERE scope=? AND turn=? AND actor=?",
        )
        .get(k.scope, id, k.actor);

      if (!row) return null;
      const request = directory.request(row.request);

      if (
        !matches(owner, request) ||
        !request.settled ||
        request.operationKey !== id
      )
        return null;
      const result = reader(request);

      if (!result || !matches(result.access, request)) return null;

      return {
        turn: privateTurn(request, result.access, result.allowed),
        task: taskFor(k, "", row.mode === "recall"),
      };
    },
    invalidateTurn(turn) {
      active.get(turn.requestId)?.interrupt();
    },
  };

  return { ports, invalidate };
}
