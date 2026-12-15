import type { ExperimentalPluginRpcHandlerContext } from "./rpc-contract.js";

export interface TeamFactHead {
  id: string;
  version: number;
  deletionGeneration: number;
}

export interface TeamFact extends TeamFactHead {
  summary: string;
}

export type TeamFactChange =
  | { kind: "save"; reviewId: string; literal: string; reviewedAt: number }
  | { kind: "forget"; reviewId: string; head: TeamFactHead };

export interface TeamFacts {
  (
    scope: {
      workspaceId: string;
      projectId: string;
      assignmentId: string;
      generation: number;
      botId: string;
      audienceKind: "member" | "room";
      audience: string;
      epoch: number;
    },
    memberId: string,
    current: () => boolean,
    invalidate: () => void,
    change?: TeamFactChange,
  ): TeamFact[];
}

export interface TeamQuestionSlot {
  requestId: string;
  messageId: string;
  question: string;
  runAt: number;
  status:
    | "pending"
    | "approved"
    | "running"
    | "skipped"
    | "declined"
    | "failed"
    | "done";
}

export interface TeamSlotOwner {
  propose(request: TeamBotRequest, runAt: number): void;
  list(grant: TeamBotGrant): TeamQuestionSlot[];
  status(
    grant: TeamBotGrant,
    key: string,
  ): TeamQuestionSlot["status"] | undefined;
  decide(
    grant: TeamBotGrant,
    slot: TeamQuestionSlot,
    approve: boolean,
    context: ExperimentalPluginRpcHandlerContext,
  ): void;
  permission(
    grant: TeamBotGrant,
    occurrence: string,
  ): { id: string; revision: number } | undefined;
  cancel(grant: TeamBotGrant): void;
  bind(run: (request: TeamBotRequest) => Promise<void>): () => void;
  due(id: string, now: number): Promise<void>;
  recover(): void;
}

export interface TeamBotRoom {
  channelId: string;
  generation: number;
  epoch: string;
}

export interface TeamBotAssignment {
  workspaceId: string;
  projectId: string;
  project: string;
  profileId: string;
  handle: string;
  assignmentId: string;
  generation: number;
  assignmentRevision: number;
  roleRevision: number;

  routeRevision: string;
  routeLabel: string;
  usage: string;
}

export interface TeamBotScope {
  assignment: TeamBotAssignment;
  memberId: string;
  membershipGeneration: number;
  room: TeamBotRoom | null;
  operations: ("ask" | "read" | "share" | "schedule" | "memory" | "handoff")[];
  context: "question" | "selected";
  expiresAt: number;
}

export type TeamBotGrant = TeamBotScope & {
  id: string;
  revision: number;
  issuedBy: string;
  lastUsedAt: number | null;
  state: "active" | "stopping" | "unknown" | "stopped";
};

export type TeamBotWithdrawal =
  | { kind: "archive"; channelId: string; generation: number }
  | { kind: "leave"; room: TeamBotRoom; memberId: string }
  | { kind: "workspace"; memberId: string; membershipGeneration: number };

export interface TeamBotRequest {
  fact?: TeamFact;
  handoff?: { targets: string[]; purpose: string };
  operationKey: string;
  grant: TeamBotGrant;
  messageId: string | null;
  text: string;
  excerpt: { messageId: string; text: string } | null;
}

export type TeamBotResult =
  | { state: "queued" | "running" | "unknown" | "failed" }
  | { state: "answered"; text: string; revision: string };

export interface TeamBotRooms {
  current(channelId: string, memberId: string): TeamBotRoom | null;
  readable(request: TeamBotRequest): boolean;
  selection?(
    grant: TeamBotGrant,
    key: string,
    excerpt: NonNullable<TeamBotRequest["excerpt"]>,
  ): boolean;
  invalidate(userIds: string[]): void;
}

/** Only the trusted Team Chat instance receives this capability. No client RPC accepts a scope. */
export interface TeamBotRuntime {
  facts?(grant: TeamBotGrant, change?: TeamFactChange): TeamFact[];
  proposeSlot?(request: TeamBotRequest, runAt: number): void;
  slots?(grant: TeamBotGrant): TeamQuestionSlot[];
  decideSlot?(
    grant: TeamBotGrant,
    slot: TeamQuestionSlot,
    approve: boolean,
    context: ExperimentalPluginRpcHandlerContext,
  ): void;

  available?(): boolean;
  links?(
    channelId: string,
    memberId: string | null,
  ): { id: string; phase: string }[];
  bind(rooms: TeamBotRooms): () => void;
  assignments(): TeamBotAssignment[];
  grants(memberId: string | null): TeamBotGrant[];
  issue(
    scope: TeamBotScope,
    reviewId: string,
    context: ExperimentalPluginRpcHandlerContext,
  ): void;
  withdraw(
    grant: TeamBotGrant,
    reason: "declined" | "revoked" | "expired",
  ): void;

  fence(operationId: string, scope: TeamBotWithdrawal): void | false;
  allows(
    grant: TeamBotGrant,
    action: TeamBotScope["operations"][number],
  ): boolean;
  submit(request: TeamBotRequest): Promise<void>;
  result(grant: TeamBotGrant, operationKey: string): TeamBotResult;
  releasable(
    grant: TeamBotGrant,
    operationKey: string,
    revision: string,
    excerpt: string,
  ): boolean;
}

/** Only the verified Automations instance supplies assignments and its grant ledger. */
export interface TeamBotOwner {
  /** One verified owner-approved excerpt. Member grants alone never authorize Luna. */
  bindLuna?(worker: {
    current(grant: TeamBotGrant): boolean;
    reserve(input: {
      threadId: string;
      sequence: number;
      operation: string;
      grant: TeamBotGrant;
      binding: string;
      caller: ExperimentalPluginRpcHandlerContext;
      review: { digest: string; expiresAt: number };
      purpose: string;
      excerpt: string;
      deadline: number;
    }): boolean;
    submit(input: {
      operation: string;
      grant: TeamBotGrant;
      binding: string;
      purpose: string;
      excerpt: string;
      deadline: number;
      current(): boolean;
    }): Promise<void>;
    stop(operation: string): void;
    started(operation: string): boolean;
    result(operation: string, grant: TeamBotGrant): TeamBotResult;
  }): void;
  slots?: TeamSlotOwner;
  transfers?: {
    request(input: {
      key: string;
      memberId: string;
      grantId: string;
      revision: number;
      excerpt: NonNullable<TeamBotRequest["excerpt"]>;
      targets: string[];
      purpose: string;
    }): Promise<void>;
    links: NonNullable<TeamBotRuntime["links"]>;
  };
  /** Only Core can attest the room epoch or reserve a child against the original turn. */
  bindTransfers?(worker: {
    available(assignmentIds: string[]): boolean;
    peer(
      memberId: string,
      grantId: string,
      revision: number,
    ): {
      assignmentId: string;
      generation: number;
      assignmentRevision: number;
      roleRevision: number;
      botId: string;
      grantId: string;
      grantRevision: number;
      scope: {
        workspaceId: string;
        projectId: string;
        principalId: string;
        membershipGeneration: number;
        audienceId: string;
        room: {
          channelId: string;
          generation: number;
          membershipEpoch: string;
        };
      };
    } | null;
    selected(
      memberId: string,
      grantId: string,
      revision: number,
      key: string,
      excerpt: NonNullable<TeamBotRequest["excerpt"]>,
    ): { requestId: string; startedAt: number; deadline: number } | null;
    start(input: {
      key: string;
      parentId: string;
      memberId: string;
      grantId: string;
      revision: number;
      purpose: string;
      excerpt: string;
      deadline: number;
      current(): boolean;
    }): Promise<void>;
    result(
      memberId: string,
      grantId: string,
      revision: number,
      key: string,
    ): TeamBotResult;
    stop(key: string): void;
  }): void;

  /** Retain only the private answer, identity and immutable request digest. */
  runs?: {
    claim(
      key: string,
      grantId: string,
      audience: string,
      digest: string,
      fact?: TeamFactHead,
    ): boolean;
    load(key: string):
      | {
          grantId: string;
          audience: string;
          digest: string;
          selectedFact?: TeamFactHead;
          result: TeamBotResult;
        }
      | undefined;
    finish(key: string, digest: string, result: TeamBotResult): boolean;
    pending(grantId: string): string[];
  };
  candidates(workspaceId: string): Array<{
    assignment: Omit<
      TeamBotAssignment,
      "project" | "routeRevision" | "routeLabel" | "usage"
    >;
    hostId: string;
    providerId: string;
    model: string;
    reasoning: string | null;
    backgroundLimit?: number;
  }>;
  grants: {
    list(memberId: string | null): TeamBotGrant[];
    issue: TeamBotRuntime["issue"];
    current(grant: TeamBotGrant): boolean;
    used(grant: TeamBotGrant): void;
    withdraw(grant: TeamBotGrant, operationId: string, reason: string): void;
    pending(): { grant: TeamBotGrant; operationId: string }[];
    reconcile(operationId: string, state: "stopped" | "unknown"): void;
  };
}
