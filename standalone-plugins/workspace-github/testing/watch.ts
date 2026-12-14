import Database from "better-sqlite3";
import { z } from "zod";
import { vi } from "vitest";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import { createPrWatches } from "../bot-watch.js";
import type { WatchAccess, WatchGrant, WatchCall } from "../bot-watch-access.js";
import { watchContract, type WatchCommand } from "../bot-watch-contract.js";
import { watchMigration } from "../bot-watch-store.js";
import { WatchHold } from "../bot-checks.js";

const session = {
  ownerKey: "workspace",
  sessionId: "granted",
  expiresAt: Number.MAX_SAFE_INTEGER,
  ownerInteractive: true,
  ownerAdminInteractive: false,
} as const;

export const owner: ExperimentalPluginRpcHandlerContext = {
  experimental_signal: new AbortController().signal,
  experimental_caller: { kind: "client" },
  callerSurface: "app",
  experimental_callerUser: { userId: "owner", role: "owner" },
  experimental_humanActionContext: session,
};

export const grant: WatchGrant = {
  grantId: "grant-1",
  grantRevision: 1,
  connectionRevision: "revision",
  bot: "Reviewer",
  project: "Web",
  account: "app",
  duration: "rule",
  scope: {
    profileId: "review",
    assignmentRevision: 1,
    principalId: "owner",
    workspaceId: "workspace",
    projectId: "web",
    assignmentId: "assignment",
    generation: 1,
    audience: "private",
    hostId: "host",
    operation: "github.checks.read",
    resourceId: "github:37:acme/web#84",
    accountId: "app:1",
    organizationId: "42",
    purpose: "Watch failed checks",
    unattended: true,
    rule: { id: "ci", revision: 1 },
  },
};

const target = { repo: "acme/web", number: 84, projectId: "web" };

export const watch = {
  kind: "watch",
  projectId: "web",
  grantId: grant.grantId,
  grantRevision: 1,
} as const;

export const initial = "a".repeat(40);

interface FixtureState {
  now: number;
  head: string;
  draft: boolean;
  closed: boolean;
  merged: boolean;
  attempt: number;
  conclusion: string | null;
  revoked: boolean;
  partial: boolean;
  rate: boolean;
  lose: boolean;
}

export function fixture() {
  let db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(watchMigration);
  const repo = { id: 37, full_name: "acme/web" };

  const state: FixtureState = {
    now: 1_800_000_000_000,
    head: initial,
    draft: false,
    closed: false,
    merged: false,
    attempt: 1,
    conclusion: "failure",
    revoked: false,
    partial: false,
    rate: false,
    lose: false,
  };

  const calls: string[] = [];
  const requests: WatchCall[] = [];
  const notify = vi.fn();

  const get = vi.fn(async (path: string) => {
    calls.push(path);

    if (state.rate) throw new WatchHold("Rate limited", state.now + 5000);
    const sha = state.head;

    if (path === "pulls/84")
      return {
        number: 84,
        node_id: "node",
        base: { repo },
        head: { sha, ref: "main", repo },
        draft: state.draft,
        state: state.closed ? "closed" : "open",
        merged: state.merged,
        updated_at: new Date(state.now).toISOString(),
      };

    if (path.startsWith("actions/runs?"))
      return {
        total_count: 1,
        workflow_runs: [
          {
            id: 14,
            head_branch: "main",
            head_sha: sha,
            head_repository: repo,
            workflow_id: 5,
            run_number: 6,
            run_attempt: state.attempt,
            check_suite_id: 29,
            status: "completed",
            conclusion: "failure",
          },
        ],
      };

    if (path.startsWith("actions/runs/14/jobs?")) {
      const job = {
        run_id: 14,
        head_sha: sha,
        run_attempt: 1,
        status: "completed",
        conclusion: "failure",
      };

      return {
        total_count: state.partial ? 3 : 2,
        jobs: [
          {
            ...job,
            id: state.attempt,
            name: "A",
            run_attempt: state.attempt,
            conclusion: state.conclusion,
            status: state.conclusion === null ? "queued" : "completed",
          },
          { ...job, id: 92, name: "B" },
        ],
      };
    }

    if (path === `commits/${sha}/check-runs?filter=latest&per_page=100`)
      return { total_count: 0, check_runs: [] };

    if (path === `commits/${sha}/statuses?per_page=100`) return [];
    throw new Error("Unexpected request");
  });

  const access: WatchAccess = {
    grants: () => [grant],
    current: (g) => !state.revoked && g.scope.assignmentId === grant.scope.assignmentId,
    async read(call) {
      const retry = requests.some((item) => item.operationKey === call.operationKey);
      requests.push(call);

      const result = retry
        ? await service.adapter.reconcile(call)
        : await service.adapter.read(call, () => {
            if (state.revoked) throw new Error("revoked");
          });

      if (result === "unknown" || result === "cancelled") return { state: "held" };

      if (state.lose) throw new Error("Lost reply");

      return { state: "completed", ...result };
    },
  };

  const open = () =>
    createPrWatches({
      db,
      access,
      changed: notify,
      now: () => state.now,
      signal: owner.experimental_signal,
      connect: async () => ({
        get: async (path) => z.json().parse(await get(path)),
        accountId: grant.scope.accountId,
        organizationId: "42",
        accountLabel: "App",
        connectionRevision: "revision",
      }),
    });

  let service = open();

  const run = async (command: WatchCommand, context = owner) =>
    watchContract.privateChecks.output.parse(
      await service.privateChecks({ ...target, command }, context),
    );

  const row = async (command: WatchCommand = { kind: "status" }) =>
    (await run(command)).watches[0]!;

  return {
    state,
    run,
    get,
    row,
    calls,
    requests,
    notify,
    access,
    get service() {
      return service;
    },
    get db() {
      return db;
    },
    restart() {
      const image = db.serialize();
      db.close();
      db = new Database(image);
      service = open();
    },
  };
}
