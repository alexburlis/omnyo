import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import {
  checksOnly,
  type Observation,
  type Mandate,
  type Source,
} from "./policy.js";

export const monday = Date.parse("2026-03-23T08:00:00Z");

export const week = 7 * 86400000;

export const owner: Caller = {
  experimental_caller: { kind: "client" },
  callerSurface: "app",
  experimental_callerUser: { userId: "owner", role: "owner" },
  experimental_humanActionContext: {
    ...{ ownerKey: "workspace" },
    sessionId: "session",
    ownerInteractive: true,
    ownerAdminInteractive: true,
    expiresAt: monday + week * 6,
  },
  experimental_signal: new AbortController().signal,
};

export const automations: Caller = {
  experimental_caller: { kind: "plugin", pluginId: "automations" },
  callerSurface: "plugin",
  experimental_signal: new AbortController().signal,
};

export const github: Source = {
  id: "watch",
  assignmentId: "a",
  generation: 1,
  projectId: "one",
  audience: "private",
  audienceEpoch: 2,
  grantRevision: "read-3",
  connectionRevision: "account-2",
  operation: "github.watch",
  filter: "repo-9",
  fields: ["status"],
  cursor: "r1",
  expiresAt: monday + week * 5,
  maxReads: 2,
  freshnessMinutes: 90,
};

export const work: Source = {
  ...github,
  id: "summary",
  projectId: "two",
  assignmentId: "b",
  operation: "work.summary",
  filter: "linked-7",
};

export const weekly = {
  weekday: 1,
  model: "reviewed-model",
  hostId: "host",
  account: {
    route: "pool" as const,
    accountId: "dc0bf461-33c2-4041-a657-d4286d436e76",
    accountRevision: "a".repeat(64),
  },
  question: "Which tests failed?",
  recheckId: null,
  calls: 1 as const,
};

export const draft: Mandate = {
  ...checksOnly,
  ownerId: "owner",
  workspaceId: "workspace",
  botId: "review",
  roleRevision: "v2",
  mode: "specialist",
  goal: "Check release readiness",
  success: "Identify a failed test",
  questions: [weekly.question],
  exclusions: ["Chat history"],
  timezone: "Europe/Berlin",
  sources: [github],
};

export function fact(s: Source = github, revision = "r2"): Observation {
  return {
    ref: {
      sourceId: s.id,
      objectId: s.filter,
      revision,
      token: "ref-" + s.id,
      obligation: "issue-" + s.id,
    },
    signal: "failure",
    fact: "Tests failed for " + s.projectId,
    checkedAt: monday,
    impact: 5,
    quality: 4,
    urgency: 2,
    effort: 1,
    status: "open",
    dueAt: null,
    missingRead: null,
    ownerRunId: null,
  };
}
