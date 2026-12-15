import type { BotIntent } from "@omnyo/domain";
import type Database from "better-sqlite3";
import type { ExperimentalPluginRpcHandlerContext } from "./rpc-contract.js";
import type { BotSourceScope, WorkAttemptBinding } from "./backend-contract.js";

import { z } from "zod";

const id = z.string().min(1);

const scope = z.strictObject({
  decisionId: id,
  host: id,
  model: id,
  reads: z.int().positive(),
  wallMs: z.int().positive(),
  destination: id,
});

const check = z.strictObject({
  name: id,
  attempt: z.int().nonnegative(),
  url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
  revision: id,
});

const context = z.strictObject({
  project: id,
  bot: id,
  repo: id,
  prNumber: z.int().positive(),
  head: id,
  checks: z.array(check).min(1),
});

const argv = z.array(id);

const test = z.strictObject({ argv, outcome: id, tree: id });

const report = z.strictObject({
  kind: z.literal("report").optional(),
  observed: id,
  likelyCause: id,
  uncertainty: id,
  next: id,
  classification: id,
  reproduction: z.union([
    z.strictObject({ kind: z.literal("skipped"), reason: id }),
    z.strictObject({
      kind: z.enum(["reproduced", "not-reproduced"]),
      command: test,
    }),
  ]),
});

export const investigationView = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("held"), reason: id, recovery: id }),
  context.extend({
    kind: z.literal("finding"),
    review: scope,
    checkout: id.nullable(),
    evidence: z.array(id),
  }),
  context.extend({
    kind: z.literal("running"),
    mode: z.enum(["diagnose", "fix"]),
    destination: id,
  }),
  context.extend({
    kind: z.literal("report"),
    report,
    historical: z.boolean(),
    canShare: z.boolean(),
    editHold: id.optional(),
    edit: scope
      .extend({
        checkout: id,
        files: z.array(id),
        tests: z.array(argv),
        retain: id,
      })
      .nullable(),
  }),
  context.extend({
    kind: z.literal("patch"),
    files: z.array(id),
    tree: id,
    diffDigest: id,
    retained: id,
    publication: z
      .strictObject({ number: z.int().positive(), head: id })
      .optional(),
    tests: z.array(test),
    outcome: z.enum(["completed", "failed", "stopped"]),
    historical: z.boolean(),
  }),
]);

export type InvestigationView = z.infer<typeof investigationView>;

export type InvestigationAction = {
  watchId: string;
  head: string;
  revision: string;
  epoch: number;
  taskId?: string | undefined;
  home?: boolean | undefined;
  action:
    | { kind: "review" | "status" | "retry" }
    | { kind: "diagnose" | "fix"; decisionId: string }
    | { kind: "prepare-edit"; file: string; test: string[] };
};

export type InvestigationCheck = {
  name: string;
  stream: string;
  provider: "actions" | "check" | "status";
  id: number;
  runId: number;
  attempt: number;
  revision: string;
  conclusion: string;
  pending: boolean;
  url: string;
};

export interface InvestigationWatch {
  scope: BotSourceScope;
  grantId: string;
  grantRevision: number;
  connectionRevision: string;
  target: { repositoryId: number; repo: string; number: number };
  head: string;
  epoch: number;
  ready: boolean;
  checks: InvestigationCheck[];
}

export type RuleWatch = InvestigationWatch & {
  observedAt?: number;
  publicRepository?: boolean;
  watchId: string;
  node: string;
  complete: boolean;
  streams: {
    name: string;
    provider: InvestigationCheck["provider"];
    /** Present only on a complete, currently reviewed watch. */
    latest?: Pick<
      InvestigationCheck,
      "revision" | "attempt" | "pending" | "conclusion"
    > & { completedAt?: number };
    key: string;
  }[];
  occurrences: { revision: string; key: string; completedAt: number }[];
};

export type InvestigationRule = {
  id: string;
  revision: number;
  requestId: string;
  ownerId: string;
  watchId: string;
  head: string;
  epoch: number;
  check: string;
  expires: number;
  edit: { file: string; test: string[] } | null;
};

export type RuleResult =
  | { kind: "held" | "failed"; reason: string }
  | { kind: "active" | "follow" }
  | { kind: "report"; reportId: string; summary: string }
  | {
      kind: "patch";
      patchDigest: string;
      testReceipt: string;
      retained: string;
    }
  | { kind: "unknown" };

export type InvestigationAccess = {
  role: string;
  roleRevision: number;
  profileId: string;
  model: string;
  reasoning: string;
  name: string;
  grantSession?: string;
  grants: BotIntent["grants"];
  home: string | null;
};

type ReviewWatch = Pick<InvestigationWatch, "head" | "epoch"> & {
  watchId: string;
  grantId: string;
  issuerRevision: number;
  current(): boolean;
};

type PrivateMerge = ReviewWatch & {
  prNodeId: string;
  mergeCommitSha: string;
  mergedAt: string;
};

type DeploymentProof = {
  environment: string;
  deploymentId: number;
  deployedAt: string;
  deploySha: string;
  ancestry: "exact" | "descendant";
  mergeSha: string;
  mergedAt: string;
};

type WatchDeployment = {
  deploymentSource: {
    id: string;
    revision: number;
    projectId: string;
    project: string;
    environment: string;
  };
  deployment: DeploymentProof | null;
  history: DeploymentProof[];
  refreshDeployment(): Promise<void>;
};

type LinkedWork = {
  key: string;
  stage: string;
  at: string;
  blockers: {
    kind: "worker" | "wait" | "approval" | "draft" | "question";
    label: string;
    threadId: string | null;
  }[];
};

interface ReviewWorker {
  id: string;
  label: string;
  run(
    operationId: string,
    events: readonly {
      id: string;
      revision: string;
      kind: "comment" | "ci" | "conflict";
      summary: string;
      url: string;
    }[],
  ): Promise<ReviewReceipt>;
  receipt(operationId: string): ReviewReceipt;
}

type ReviewReceipt =
  | { state: "admitted" | "verified-nonstart"; id: string; answer?: string }
  | { state: "unknown" };

export type InvestigationOwner =
  | {
      kind: "automations";
      event?(requestId: string): InvestigationRule | null;
      access(
        scope: BotSourceScope,
        edit: boolean,
        logs: boolean,
        connectionRevision: string,
        background?: boolean,
      ): InvestigationAccess | null;
      consume(grants: BotIntent["grants"]): void;
      readable(grants: BotIntent["grants"], scope: BotSourceScope): boolean;
    }
  | {
      kind: "tasks";
      reviewDeployment?(
        request: PrivateMerge,
        watch: InvestigationWatch,
        signal: AbortSignal,
      ): WatchDeployment | null;
      reviewWork?(
        scope: BotSourceScope,
        watchId: string,
        head: string,
      ): LinkedWork | null;
      taskKey?(taskId: string): string | null;
      assignment(
        taskId: string,
        scope: BotSourceScope,
        checkUrl: string,
      ): number | null;
      bindPrivateAttempt(
        binding: WorkAttemptBinding,
        details: {
          profileId: string;
          intent: string;
          submission: string;
          destination: string;
        },
      ): void;
      assertAttempt(binding: WorkAttemptBinding): void;
      settlePrivateAttempt(binding: WorkAttemptBinding): void;
    };

export type InvestigationIssuer = {
  watches?(owner: string): RuleWatch[];
  inspect(owner: string, watch: string): InvestigationWatch | null;
  verify(
    owner: string,
    watch: string,
    head: string,
    epoch: number,
    revisions: string[],
  ): Promise<void>;
  read(
    owner: string,
    watch: string,
    revision: string,
    kind: "log" | "diff",
    file?: string,
  ): Promise<string>;
};

export type InvestigationUpdate = {
  head: string;
  check: string;
  repo: string;
  prNumber: number;
  historical: boolean;
  summary: string;
  url: string;
};

interface TestedPrivatePatch {
  requestId: string;
  workspaceId: string;
  principalId: string;
  projectId: string;
  assignmentId: string;
  generation: number;
  audience: string;
  repositoryId: number;
  repo: string;
  number: number;
  baseSha: string;
  head: string;
  patchDigest: string;
  checks: {
    name: string;
    result: "passed";
    head: string;
    patchDigest: string;
  }[];
  source: {
    kind: "retained";
    operationId: string;
    receiptId: string;
    reference: string;
    hostId: string;
    hostIdentity: string;
    connection: "app" | "personal";
    tree: string;
    files: string[];
    timestamp: string;
  };
}

interface RetainedInvestigation {
  patch: TestedPrivatePatch;
  scope: BotSourceScope;
  roleRevision: number;
  ruleRevision: number;
  expiresAt: number;
  claimId: string;
  connectionRevision: string;
  evidenceRevision: string;
}

export interface InvestigationApi {
  privatePatches?(
    target: { repo: string; number: number } | { requestId: string },
    context: ExperimentalPluginRpcHandlerContext,
  ): RetainedInvestigation[];
  readPrivatePatch?(
    requestId: string,
    patchDigest: string,
    context: ExperimentalPluginRpcHandlerContext,
  ): Promise<string>;
  linkDraft?(
    requestId: string,
    receipt: { digest: string; number: number; head: string },
    context: ExperimentalPluginRpcHandlerContext,
  ): void;
  reviewWorkers?(
    request: ReviewWatch & { verify(): Promise<void> },
    context: ExperimentalPluginRpcHandlerContext,
  ): readonly ReviewWorker[];
  reviewDeployment?(
    request: PrivateMerge,
    context: ExperimentalPluginRpcHandlerContext,
  ): WatchDeployment | null;
  reviewWork?(
    watchId: string,
    head: string,
    context: ExperimentalPluginRpcHandlerContext,
  ): LinkedWork | null;
  workerHistory?: import("./private-workers.js").WorkerCore["observed"];
  watches?(owner: string): RuleWatch[];
  eventAccess?(
    watch: RuleWatch,
    edit: boolean,
    logs: boolean,
  ): {
    access: InvestigationAccess;
    hostIdentity: string;
    assignment: number;
    workspace: number;
  } | null;
  /** Only a stale, reviewed private event can interrupt its own running worker. */
  stopInvalidEvent?(requestId: string): void;
  runEvent?(requestId: string, lookup: boolean): Promise<RuleResult>;
  callbacks(thread: string): InvestigationUpdate[];
  registerOwner(db: Database.Database, registration: InvestigationOwner): void;
  registerIssuer(issuer: InvestigationIssuer): void;
  review(
    input: InvestigationAction,
    context: ExperimentalPluginRpcHandlerContext,
  ): Promise<InvestigationView>;
}

export function investigationMigration(source: "automations" | "tasks") {
  const table =
    source === "automations"
      ? "bot_pr_investigations"
      : "task_bot_investigations";

  return `CREATE TABLE ${table} (
    operation_id TEXT PRIMARY KEY, intent TEXT NOT NULL, digest TEXT NOT NULL,
    decision_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  ); CREATE TABLE ${table}_reviews(
    decision_id TEXT PRIMARY KEY, intent TEXT NOT NULL, expires INTEGER NOT NULL, approved INTEGER NOT NULL DEFAULT 0
  );`;
}

export const investigationCallbackMigration = `
  CREATE TABLE bot_investigation_callbacks (
    delivery_id TEXT PRIMARY KEY, binding TEXT NOT NULL, home_id TEXT NOT NULL, reference TEXT, receipt_id TEXT
  );
`;
