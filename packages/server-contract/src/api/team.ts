import { WORKSPACE_ROLES } from "@omnyo/domain";
import { z } from "zod";

export const teamRoleSchema = z.enum(WORKSPACE_ROLES);

export type TeamRole = z.infer<typeof teamRoleSchema>;

export const teamMemberSummarySchema = z.object({
  userId: z.string().min(1),
  relayUserId: z.string().nullable(),
  role: teamRoleSchema,
  membershipGeneration: z.number().int().nonnegative().optional(),
  removalState: z.enum(["active", "removal_pending"]).optional(),
  githubLogin: z.string().nullable(),
  displayName: z.string(),
  handle: z.string(),
  avatarUrl: z.string().nullable(),
  joinedAt: z.number().int(),
  onboardingCompletedAt: z.number().int().nullable(),
});

export type TeamMemberSummary = z.infer<typeof teamMemberSummarySchema>;

export const teamInviteSummarySchema = z.object({
  id: z.string().min(1),
  expectedGithubLogin: z.string().nullable(),
  expectedEmail: z.string().nullable().optional(),
  role: z.enum(["admin", "member"]).optional(),
  deliveryStatus: z
    .enum(["not-requested", "pending", "sent", "failed"])
    .optional(),
  note: z.string().nullable(),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
  acceptedAt: z.number().int().nullable(),
  acceptedByUserId: z.string().nullable(),
  acceptedByHandle: z.string().nullable(),
  revokedAt: z.number().int().nullable(),
  joinUrl: z.string().nullable(),
});

export type TeamInviteSummary = z.infer<typeof teamInviteSummarySchema>;

export interface TeamMeResponse {
  userId: string;
  role: TeamRole;
  relayUserId: string | null;
  displayName: string;
  handle: string;
  avatarUrl: string | null;
  githubLogin: string | null;
  onboardingCompletedAt: number | null;
  workspaceName: string;
  hasExecutionHost: boolean;
  hasTeam: boolean;
  connectPaired: boolean;
}

export const updateTeamMeRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    handle: z
      .string()
      .transform((value) => value.trim().replace(/^@+/u, "").toLowerCase())
      .pipe(
        z
          .string()
          .min(1, "Handle cannot be empty")
          .max(32, "Handle must be 32 characters or fewer")
          .regex(
            /^[a-z0-9][a-z0-9_-]{0,31}$/u,
            "Handle must start with a letter or number and use only lowercase letters, numbers, hyphens, or underscores",
          ),
      )
      .optional(),
    onboardingCompleted: z.boolean().optional(),
  })
  .strict();

export type UpdateTeamMeRequest = z.infer<typeof updateTeamMeRequestSchema>;

export interface TeamMembersResponse {
  workspaceName: string;
  members: TeamMemberSummary[];
  invites: TeamInviteSummary[];
}

export const createTeamInviteRequestSchema = z
  .object({
    expectedGithubLogin: z.string().trim().max(80).nullable().optional(),
    expectedEmail: z
      .string()
      .trim()
      .toLowerCase()
      .email()
      .max(254)
      .nullable()
      .optional(),
    role: z.enum(["admin", "member"]).optional(),
    note: z.string().trim().max(160).nullable().optional(),
  })
  .strict();

export type CreateTeamInviteRequest = z.infer<
  typeof createTeamInviteRequestSchema
>;

export interface CreateTeamInviteResponse {
  invite: TeamInviteSummary;
  joinUrl: string;
}

export const revokeTeamInviteRequestSchema = z
  .object({
    inviteId: z.string().min(1),
  })
  .strict();

export type RevokeTeamInviteRequest = z.infer<
  typeof revokeTeamInviteRequestSchema
>;

export const revokeTeamMemberRequestSchema = z
  .object({
    userId: z.string().min(1),
    expectedMembershipGeneration: z.number().int().nonnegative().optional(),
  })
  .strict();

export const retryTeamMemberRemovalRequestSchema =
  revokeTeamMemberRequestSchema.extend({
    expectedMembershipGeneration: z.number().int().nonnegative(),
  });

export interface TeamMemberRemovalResponse {
  ok: true;
  removalState: "removal_pending" | "removed";
  membershipGeneration: number;
}

export const updateTeamMemberRoleRequestSchema =
  revokeTeamMemberRequestSchema.extend({
    role: z.enum(["admin", "member"]),
  });

export type RevokeTeamMemberRequest = z.infer<
  typeof revokeTeamMemberRequestSchema
>;

export const updateWorkspaceNameRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
  })
  .strict();

export type UpdateWorkspaceNameRequest = z.infer<
  typeof updateWorkspaceNameRequestSchema
>;

export interface TeamWorkspaceResponse {
  name: string;
}

export interface CreateTeamMobileCodeResponse {
  code: string;
  expiresAt: number;
  serverUrl: string;
}
