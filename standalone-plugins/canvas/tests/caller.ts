import type { ExperimentalPluginTeamMember } from "@omnyo/plugin-sdk";
import type { FakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { CanvasAccessResult } from "../access-contract";

export const asOwner = {
  experimental_caller: { kind: "client" },
  callerSurface: "app",
  experimental_callerUser: { userId: "local-owner", role: "owner" },
} as const satisfies NonNullable<Parameters<FakePluginHost["harness"]["callRpc"]>[2]>;

export function asMember(userId: string) {
  return {
    experimental_caller: { kind: "client" as const },
    callerSurface: "app" as const,
    experimental_callerUser: { userId, role: "member" as const },
  };
}

export const ownerAudience = {
  board: (_key: string) => ["local-owner"],
  project: (_projectId: string) => ["local-owner"],
};

export const team: (ExperimentalPluginTeamMember & { membershipGeneration: number })[] = [
  {
    userId: "local-owner",
    role: "owner",
    membershipGeneration: 0,
    displayName: "Riley Chen",
    handle: "riley",
    avatarUrl: null,
    githubLogin: null,
  },
  {
    userId: "u_priya",
    role: "member",
    membershipGeneration: 0,
    displayName: "Priya Shah",
    handle: "priya",
    avatarUrl: null,
    githubLogin: null,
  },
  {
    userId: "u_sam",
    role: "member",
    membershipGeneration: 0,
    displayName: "Sam Ortiz",
    handle: "sam",
    avatarUrl: null,
    githubLogin: null,
  },
];

export function withTeam<T extends Pick<FakePluginHost, "harness">>(host: T): T {
  host.harness.experimental_setTeamMembers(team);

  return host;
}

export function ownerProjectAccess(projectId: string): CanvasAccessResult {
  return {
    projectId,
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility: "private",
    teamLevel: "edit",
    people: [],
    peopleCount: 1,
    level: "owner",
    roster: team,
  };
}
