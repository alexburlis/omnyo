import { z } from "zod";

export const sharedResourceKindSchema = z.enum([
  "project",
  "thread",
  "environment",
  "host",
]);

export const resourcePermissionSchema = z.enum([
  "view",
  "comment",
  "edit",
  "use",
]);

const generationSchema = z.number().int().nonnegative().safe();

export const createGrantRequestSchema = z.discriminatedUnion("subjectType", [
  z
    .object({
      subjectType: z.literal("user"),
      subjectId: z.string().min(1),
      expectedMembershipGeneration: generationSchema,
      permission: resourcePermissionSchema,
    })
    .strict(),
  z
    .object({
      subjectType: z.literal("workspace"),
      subjectId: z.literal("default"),
      permission: resourcePermissionSchema,
    })
    .strict(),
]);

export const updateGrantRequestSchema = z
  .object({
    permission: resourcePermissionSchema,
    expectedMembershipGeneration: generationSchema,
  })
  .strict();

export const revokeGrantQuerySchema = z.object({
  expectedMembershipGeneration: z.coerce.number().int().nonnegative().safe(),
});

export const grantSummarySchema = z.object({
  id: z.string(),
  resourceKind: sharedResourceKindSchema,
  resourceId: z.string(),
  subjectType: z.enum(["user", "workspace"]),
  subjectId: z.string(),
  permission: resourcePermissionSchema,
  grantedByUserId: z.string(),
  membershipGeneration: generationSchema,
  createdAt: z.number(),
  revokedAt: z.number().nullable(),
});

export type ResourceGrantSummary = z.infer<typeof grantSummarySchema>;

export interface ResourceGrantsResponse {
  grants: ResourceGrantSummary[];
}

export const resourceVisibilitySchema = z.object({
  visibility: z.enum(["private", "restricted", "workspace"]),
  canManage: z.boolean(),
  effectivePermission: z
    .enum(["owner", "edit", "comment", "view", "use"])
    .nullable(),
});

export type ResourceVisibilityResponse = z.infer<
  typeof resourceVisibilitySchema
>;

export const updateResourceVisibilitySchema = z.discriminatedUnion(
  "visibility",
  [
    z.object({ visibility: z.literal("private") }).strict(),
    z
      .object({
        visibility: z.literal("workspace"),
        permission: resourcePermissionSchema,
      })
      .strict(),
  ],
);

export const resourceAuditQuerySchema = z.object({
  beforeCreatedAt: z.coerce.number().int().nonnegative().safe().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const resourceGrantAuditDetailSchema = z
  .object({
    grants: z.array(
      z
        .object({
          grantId: z.string().min(1),
          subjectType: z.enum(["user", "workspace"]),
          subjectId: z.string().min(1),
          membershipGeneration: generationSchema,
          permission: resourcePermissionSchema,
          operation: z.enum(["granted", "updated", "revoked"]),
        })
        .strict(),
    ),
  })
  .strict();

export type ResourceGrantAuditDetail = z.infer<
  typeof resourceGrantAuditDetailSchema
>;

export interface ResourceAuditEvent {
  id: string;
  actorUserId: string;
  actorRole: "owner" | "admin" | "member";
  action: string;
  resourceKind: string;
  resourceId: string;
  outcome: "allow" | "deny" | "error";
  detail: ResourceGrantAuditDetail | null;
  createdAt: number;
}

export interface ResourceAuditResponse {
  events: ResourceAuditEvent[];
}

export const createThreadCommentSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    body: z.string().trim().min(1).max(20000),
    anchorMessageId: z.string().min(1).max(256).nullable().optional(),
  })
  .strict();

export const updateThreadCommentSchema = z
  .object({ body: z.string().trim().min(1).max(20000) })
  .strict();

export const threadCommentSchema = z.object({
  kind: z.enum(["comment", "reply"]),
  id: z.string(),
  threadId: z.string(),
  authorUserId: z.string(),
  anchorMessageId: z.string().nullable(),
  body: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable(),
});

export type ThreadComment = z.infer<typeof threadCommentSchema>;

export interface ThreadCommentsResponse {
  comments: ThreadComment[];
}
