import { QueryClient } from "@tanstack/react-query";
import type {
  TeamMeResponse,
  TeamMembersResponse,
} from "@omnyo/server-contract";
import { describe, expect, it } from "vitest";
import {
  applyUpdateTeamMeResult,
  beginRevokeTeamInviteTransaction,
  beginRevokeTeamMemberTransaction,
  beginUpdateTeamMeTransaction,
  beginUpdateWorkspaceNameTransaction,
  rollbackRevokeTeamInviteTransaction,
  rollbackRevokeTeamMemberTransaction,
  rollbackUpdateTeamMeTransaction,
  rollbackUpdateWorkspaceNameTransaction,
  teamMeQueryKey,
  teamMembersQueryKey,
} from "./team-cache-owner";

function sampleMe(): TeamMeResponse {
  return {
    userId: "usr_owner",
    role: "owner",
    relayUserId: "usr_owner",
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
    githubLogin: "alex",
    onboardingCompletedAt: null,
    workspaceName: "Acme",
    hasExecutionHost: true,
    hasTeam: true,
    connectPaired: true,
  };
}

function sampleMembers(): TeamMembersResponse {
  return {
    workspaceName: "Acme",
    members: [
      {
        userId: "usr_owner",
        relayUserId: "usr_owner",
        role: "owner",
        githubLogin: "alex",
        displayName: "Alex",
        handle: "alex",
        avatarUrl: null,
        joinedAt: 1000,
        onboardingCompletedAt: null,
      },
      {
        userId: "usr_alice",
        relayUserId: "usr_alice",
        role: "member",
        githubLogin: "alice",
        displayName: "Alice",
        handle: "alice",
        avatarUrl: null,
        joinedAt: 2000,
        onboardingCompletedAt: 2000,
      },
    ],
    invites: [
      {
        id: "inv_1",
        expectedGithubLogin: "bob",
        note: null,
        createdAt: 1000,
        expiresAt: 9999999999999,
        acceptedAt: null,
        acceptedByUserId: null,
        acceptedByHandle: null,
        revokedAt: null,
        joinUrl: "https://omnyo.link/join/abc",
      },
    ],
  };
}

describe("team-cache-owner", () => {
  it("optimistically updates profile and rolls back on failure", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(teamMeQueryKey(), sampleMe());
    queryClient.setQueryData(teamMembersQueryKey(), sampleMembers());

    const transaction = beginUpdateTeamMeTransaction({
      queryClient,
      input: { displayName: "Alex B.", handle: "alexb" },
    });

    expect(queryClient.getQueryData(teamMeQueryKey())).toMatchObject({
      displayName: "Alex B.",
      handle: "alexb",
    });
    expect(queryClient.getQueryData(teamMembersQueryKey())).toMatchObject({
      members: [
        expect.objectContaining({
          userId: "usr_owner",
          displayName: "Alex B.",
          handle: "alexb",
        }),
        expect.objectContaining({ userId: "usr_alice" }),
      ],
    });

    rollbackUpdateTeamMeTransaction({ queryClient, transaction });

    expect(queryClient.getQueryData(teamMeQueryKey())).toMatchObject({
      displayName: "Alex",
      handle: "alex",
    });
    expect(queryClient.getQueryData(teamMembersQueryKey())).toMatchObject({
      members: [
        expect.objectContaining({
          userId: "usr_owner",
          displayName: "Alex",
          handle: "alex",
        }),
        expect.objectContaining({ userId: "usr_alice" }),
      ],
    });

    const updatedMe = {
      ...sampleMe(),
      displayName: "Alex B.",
      handle: "alexb",
    };

    applyUpdateTeamMeResult({ queryClient, next: updatedMe });
    expect(queryClient.getQueryData(teamMeQueryKey())).toEqual(updatedMe);
  });

  it("optimistically updates workspace name and rolls back on failure", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(teamMeQueryKey(), sampleMe());
    queryClient.setQueryData(teamMembersQueryKey(), sampleMembers());

    const transaction = beginUpdateWorkspaceNameTransaction({
      queryClient,
      name: "Acme Ops",
    });

    expect(queryClient.getQueryData(teamMeQueryKey())).toMatchObject({
      workspaceName: "Acme Ops",
    });
    expect(queryClient.getQueryData(teamMembersQueryKey())).toMatchObject({
      workspaceName: "Acme Ops",
    });

    rollbackUpdateWorkspaceNameTransaction({ queryClient, transaction });

    expect(queryClient.getQueryData(teamMeQueryKey())).toMatchObject({
      workspaceName: "Acme",
    });
    expect(queryClient.getQueryData(teamMembersQueryKey())).toMatchObject({
      workspaceName: "Acme",
    });
  });

  it("optimistically revokes an invite and rolls back on failure", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(teamMembersQueryKey(), sampleMembers());

    const transaction = beginRevokeTeamInviteTransaction({
      queryClient,
      inviteId: "inv_1",
    });

    const optimistic = queryClient.getQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
    );

    expect(optimistic?.invites[0]?.revokedAt).toBeTypeOf("number");

    rollbackRevokeTeamInviteTransaction({ queryClient, transaction });

    const restored = queryClient.getQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
    );

    expect(restored?.invites[0]?.revokedAt).toBeNull();
  });

  it("optimistically removes a member and restores at original index on failure", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(teamMembersQueryKey(), sampleMembers());

    const transaction = beginRevokeTeamMemberTransaction({
      queryClient,
      userId: "usr_alice",
    });

    expect(
      queryClient
        .getQueryData<TeamMembersResponse>(teamMembersQueryKey())
        ?.members.map((member) => member.userId),
    ).toEqual(["usr_owner"]);

    rollbackRevokeTeamMemberTransaction({ queryClient, transaction });

    expect(
      queryClient
        .getQueryData<TeamMembersResponse>(teamMembersQueryKey())
        ?.members.map((member) => member.userId),
    ).toEqual(["usr_owner", "usr_alice"]);
  });
});
