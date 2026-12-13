import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  BotMemoryStore,
  botMemoryMigration,
  type MemoryAccess,
} from "./bot-memory.js";
import {
  type Fact,
  type Head,
  type Intent,
  factSchema,
} from "./bot-memory-contract.js";
import { memoryTurnMigration, type Turn } from "./bot-memory-turn.js";
import { memoryContext, type Window } from "./bot-memory-context.js";
import type { Task } from "./bot-memory-selection.js";
import {
  proposeObservations,
  settleObservations,
  type Observation,
  type LearningOwner,
} from "./bot-memory-learning.js";

export const permitted = {
  remember: true,
  automatic: true,
  recall: true,
  reflection: true,
};

export const space: Window = {
  remaining: 12000,
  instructionSpace: 1000,
  observations: 2000,
  reply: 2000,
};

export function fact(
  subject: string,
  value = subject,
  patch: Partial<Fact> = {},
) {
  return factSchema.parse({
    subject,
    kind: "fact",
    value,
    summary: value,
    property: "build",
    observedAt: 100,
    evidence: [
      {
        issuer: "build",
        object: subject,
        revision: "one",
        proof: "verified",
        authorization: "web",
        digest: subject,
      },
    ],
    ...patch,
  });
}

export function protectedRecall(a: MemoryAccess, terms: string) {
  const turn: Turn = {
    access: { ...a, authority: "reader" },
    requestId: "run-1",
    turnId: "turn",
    threadId: "protected",
    contextId: "context",
    purpose: "private-ask",
    origin: "private",
    inputDigest: "request-1",
    permitted,
  };

  const task: Task = {
    operation: "recall",
    title: "",
    terms,
    entities: [],
    keys: [],
    resources: [],
    changed: [],
    overrides: [],
    applies: () => true,
  };

  return { turn, task, window: space, limits: {} };
}

export function fixture(snapshot?: Buffer) {
  const db = new Database(snapshot ?? ":memory:");

  if (!snapshot) db.exec(botMemoryMigration + memoryTurnMigration);
  const library = { db, store: new BotMemoryStore(db) };
  const revoked = new Set<string>();

  const access: MemoryAccess = {
    scope: {
      projectId: "web",
      assignmentId: "a",
      generation: 1,
      workspaceId: "workspace",
      botId: "reviewer",
      audience: "me",
      audienceKind: "owner",
      epoch: 1,
    },
    actor: "me",
    authority: "admin",
    revision: "1",
    authorized: (e) => e.authorization === "web" && !revoked.has(e.object),
    current: () => !revoked.has("assignment"),
    uses: () => [],
    invalidate: (scope, heads) => invalidations.push({ scope, heads }),
  };

  const invalidations: { scope: MemoryAccess["scope"]; heads: Head[] }[] = [];

  function commit(intent: Intent) {
    const preview = library.store.preview(access, intent);

    return library.store.confirm(access, randomUUID(), intent, preview.digest);
  }

  function save(f: Fact, expected: Head | null = null) {
    return commit({
      kind: "learn",
      operation: "save",
      outputs: [{ expected, fact: f }],
      inputs: [],
      reason: "Owner correction",
    });
  }

  function turn(name: string, contextId = name): Turn {
    return {
      access: { ...access, authority: "reader" },
      requestId: name,
      turnId: name,
      threadId: "private",
      contextId,
      purpose: "private-ask",
      origin: "private",
      inputDigest: "inputs-1",
      permitted,
    };
  }

  const task: Task = {
    operation: "investigate",
    title: "",
    terms: "fixture",
    keys: [],
    entities: [],
    changed: [],
    overrides: [],
    resources: [
      {
        id: "repo",
        revision: "r1",
        anchors: ["web/fixture.json"],
        failure: "missing",
      },
    ],
    applies: (f) => !f.qualifier || f.qualifier === "r1",
  };

  function context(name: string, contextId = name) {
    return memoryContext(library, turn(name, contextId), task);
  }

  function capture() {
    const bytes = db.serialize();
    db.close();

    return bytes;
  }

  const repair = fact("repo", "Generate fixture 🧪 before testing", {
    property: "missing",
    qualifier: "r1",
    conditions: "web tests",
    exception: "CI generates it",
    anchors: ["web/fixture.json"],
    kind: "procedure",
  });

  function lesson(name: string): Observation {
    const t = turn(name);

    return {
      actor: t.access.actor,
      requestId: t.requestId,
      origin: t.origin,
      purpose: t.purpose,
      inputDigest: t.inputDigest,
      resultId: "result-" + name,
      provenance: "durable",
      ambiguous: false,
      fact: repair,
      basis: {
        kind: "procedure",
        resource: "repo",
        anchor: "web/fixture.json",
        failure: "missing",
        operation: "test-web",
        check: "fixture-check",
        result: "verified",
        cause: "omitted",
      },
    };
  }

  function owner(o: Observation): LearningOwner {
    return {
      authorize: (_, __, authority) => ({ ...access, authority }),
      observation: () => o,
      current: () => !revoked.has(o.resultId),
      settlement: () => ({
        phase: "completed",
        requestId: o.requestId,
        resultId: o.resultId,
        inputDigest: o.inputDigest,
        checks: [
          {
            operation: "test-web",
            check: "fixture-check",
            digest: "repo",
            outcome: "passed",
          },
        ],
      }),
    };
  }

  function learn(name: string) {
    proposeObservations(library, turn(name), { observations: ["proof"] });

    return settleObservations(library, turn(name), owner(lesson(name)));
  }

  return {
    library,
    access,
    revoked,
    invalidations,
    commit,
    save,
    turn,
    task,
    context,
    capture,
    repair,
    lesson,
    owner,
    learn,
  };
}
