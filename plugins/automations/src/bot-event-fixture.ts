import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, onTestFinished } from "vitest";
import {
  botEventMigration,
  createBotEvents,
  type BotEventOwners,
  type EventSources,
} from "./bot-events.js";
import { migrations } from "./data.js";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import type { Level, Policy, Evidence } from "./bot-event-contract.js";

export const scope = {
  assignmentId: "assignment",
  generation: 1,
  projectId: "project",
  triggerId: "web",
};

export const owner: ExperimentalPluginRpcHandlerContext = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_humanActionContext: {
    ...{ ownerKey: "workspace" },
    sessionId: "session",
    expiresAt: 2000000,
    ownerInteractive: true,
    ownerAdminInteractive: true,
  },
  experimental_callerUser: { userId: "local-owner", role: "owner" },
  experimental_signal: new AbortController().signal,
};

export const check = {
  kind: "github" as const,
  repositoryId: 44,
  repo: "acme/web",
  prNumber: 84,
  name: "web-test",
  head: "a".repeat(40),
};

export const event = {
  ...check,
  accountRevision: "account",
  connection: "app",
  revision: "attempt-2",
  occurredAt: 1000001,
  ready: true,
  provider: "actions",
  runId: 46,
  checkId: 56,
  attempt: 2,
  conclusion: "failure",
} satisfies Evidence;

export function reviewed(level: Level): Policy {
  return {
    ...scope,
    level,
    principal: "local-owner",
    workspaceId: "workspace",
    assignmentRevision: 1,
    roleRevision: 1,
    audience: "private",
    connection: "app",
    accountRevision: "account",
    actionId: "review",
    actionRevision: 1,
    sourceGrant: { id: "read", revision: 1 },
    expiresAt: 1500000,
    maxAgeMs: 100000,
    privateThreadId: "private-home",
    condition: null,
    wait: null,
    filter: {
      ...check,
      watch: {
        watchId: "watch",
        epoch: 1,
        node: "node",
        profileId: "review",
        accountId: "app:1",
        organizationId: "42",
        hostId: "host",
        ruleRevision: null,
      },
    },
    allowance:
      level === "notify"
        ? null
        : {
            grant: { id: "model", revision: 1 },
            model: "local",
            hostIdentity: "host-key",
            provider: "codex",
            hostId: "host",
            projectDaily: 2,
            workspaceDaily: 4,
          },
    edit:
      level !== "fix"
        ? null
        : {
            grant: { id: "edit", revision: 1 },
            repositoryId: 44,
            paths: ["src/web"],
            tests: [["test", "web"]],
            maxFiles: 2,
            change: "Repair fixture load",
          },
  };
}

export function eventFixture(machine?: {
  binding: NonNullable<Policy["wait"]>;
  transition: EventSources["transition"];
  time: () => number;
  advance: (n: number) => void;
  restart: () => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-events-"));
  const file = join(dir, "automations.db");
  let db = new Database(file);
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const sql of migrations) db.exec(sql);
  db.exec(botEventMigration);
  let clock = 1000000;

  const host = machine ?? {
    time: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };

  const patch: Partial<Policy> = { wait: machine?.binding ?? null };
  const actions: string[] = [];

  const owners: BotEventOwners = {
    review: (target, _user, level) => ({
      policy: { ...reviewed(level), ...target, ...patch },
      reason: null,
    }),
    readable: () => true,
    observe: async () => ({ kind: "complete", events: [event] }),
    verify: () => "current",
    start: async (input, current) => {
      if (!current()) return { kind: "held", reason: "Attempt changed." };
      actions.push(input.mode);
      expect(input.destination).toBe("private-home");
      expect(input.reference.kind).toBe("private");
      expect(input.event.attempt).toBe(2);

      return input.mode === "diagnose"
        ? { kind: "report", reportId: "result" }
        : {
            kind: "patch",
            patchDigest: "f".repeat(64),
            testReceipt: "test-result",
          };
    },
    lookup: async () => ({ kind: "unknown" }),
  };

  const sources: EventSources = {
    transition:
      machine?.transition ??
      (async () => {
        throw new Error("No machine configured.");
      }),
    check: async () => "met",
    wake: async () => null,
  };

  const open = () => createBotEvents(db, owners, sources, host.time);
  let events = open();

  function restart() {
    db.close();
    db = new Database(file);
    machine?.restart();
    events = open();
  }

  function view(target = scope) {
    return events.handle({ ...target, command: { kind: "view" } }, owner);
  }

  function enable(level: Level = "investigate", target = scope) {
    const v = view(target);
    const digest = v.choices.find((c) => c.level === level)!.digest!;

    return events.handle(
      {
        ...target,
        command: { kind: "enable", revision: v.revision, level, digest },
      },
      owner,
    );
  }

  return {
    patch,
    owners,
    sources,
    host,
    actions,
    restart,
    enable,
    view,
    get database() {
      return db;
    },
    get events() {
      return events;
    },
    rows: () =>
      db
        .prepare(
          "SELECT phase,detail,receipt,effect FROM bot_event_receipts ORDER BY seq",
        )
        .all(),
  };
}
