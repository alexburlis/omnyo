import type {
  ExperimentalPluginRpcCallerUser,
  ExperimentalPluginTeamMember,
} from "@omnyo/plugin-sdk";
import type { FakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { Task } from "./shared/contract.js";
import type { WorkSession } from "./shared/work-contract";
import { createElement, type ComponentType } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";

export function withTasksTooltipProvider<Props extends object>(registration: {
  component: ComponentType<Props>;
}): { component: ComponentType<Props> } {
  const Component = registration.component;

  return {
    component: (props) =>
      createElement(TooltipProvider, null, createElement(Component, props)),
  };
}

export function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "01HZZZZZZZZZZZZZZZZZZZZZT1",
    projectId: "01HZZZZZZZZZZZZZZZZZZZZZP1",
    number: 1,
    key: "TSK-1",
    title: "Test task",
    description: "",
    status: "todo",
    priority: "none",
    dueDate: null,
    parentTaskId: null,
    milestone: null,
    position: 0,
    createdAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
    labelIds: [],
    ownerUserId: "local-owner",
    creatorUserId: "local-owner",
    statusSource: "manual",
    statusChangedAt: null,
    ...overrides,
  };
}

export function rpcInput(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(
      `expected an RPC input object, got ${JSON.stringify(input)}`,
    );
  }

  return Object.fromEntries(Object.entries(input));
}

export const OWNER = { userId: "local-owner", role: "owner" } as const;

export const PRIYA = { userId: "usr_priya", role: "member" } as const;

export const SAM = { userId: "usr_sam", role: "member" } as const;

export const TEAM: ExperimentalPluginTeamMember[] = [
  {
    ...OWNER,
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
    githubLogin: "alexburlis",
  },
  {
    ...PRIYA,
    displayName: "Priya Shah",
    handle: "priya",
    avatarUrl: null,
    githubLogin: "priya-s",
  },
  {
    ...SAM,
    displayName: "Sam Ortiz",
    handle: "sam",
    avatarUrl: null,
    githubLogin: null,
  },
];

export function asUser(
  harness: FakePluginHost["harness"],
  user: ExperimentalPluginRpcCallerUser | null,
) {
  const options = {
    experimental_callerUser: user,
    callerSurface: "app" as const,
  };

  return {
    call: (method: string, input?: unknown) =>
      harness.callRpc(method, input, options),
    callParsed: <T>(
      method: string,
      input: unknown,
      config: { schema: { parse(value: unknown): T } },
    ) => harness.callRpcParsed(method, input, { ...options, ...config }),
    fetch: (method: string, path: string, init?: RequestInit) =>
      harness.fetchHttp(method, path, init, options),
  };
}

export function makeWorkSession(
  user: ExperimentalPluginRpcCallerUser = OWNER,
): WorkSession {
  const members = TEAM.map(
    ({ userId, displayName, avatarUrl, githubLogin }) => ({
      userId,
      displayName,
      avatarUrl,
      githubLogin,
    }),
  );

  const member = members.find(({ userId }) => userId === user.userId);
  const owner = user.role === "owner";

  return {
    currentUser: {
      displayName: user.userId,
      avatarUrl: null,
      githubLogin: null,
      ...member,
      ...user,
    },
    members,
    capabilities: {
      manageProjects: owner,
      managePresets: owner,
      delegate: owner,
      configureDeploySources: owner,
      uploadAttachments: owner,
      manageMilestones: owner,
    },
    github: { status: "ready", message: null, checkedAt: null },
  };
}
