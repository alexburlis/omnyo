import { createHash } from "node:crypto";
import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);

export const time = z.iso.datetime({ offset: true });

const named = z.object({ id, name: z.string().min(1) });

export const person = named.extend({ active: z.boolean(), app: z.boolean() });

const timestamped = { id, createdAt: time, updatedAt: time };

export const installation = z.object({
  installationId: id,
  connectionId: id,
  connectionRevision: id,
  organizationId: id,
  appUserId: id,
  oauthClientId: id,
  credentialKey: id.max(64),
  webhookId: id.nullable(),
  poll: z.boolean(),
  teamIds: z.array(id).nonempty(),
  actorIds: z.array(id).nonempty(),
  assigneeId: id,
  triggers: z.object({
    created: z.boolean(),
    assigned: z.boolean(),
    entered: z.array(id),
    mentioned: z.boolean(),
  }),
  enabledAt: z.int().nonnegative(),
  expiresAt: z.int().positive(),
  assignmentId: id,
  generation: z.int().positive(),
  audience: id,
  bindingRevision: id,
  projectId: id,
});

export type Installation = z.infer<typeof installation>;

export const status = z.object({ state: id, assignee: id.nullable() });

export const reference = z.object({
  type: z.enum(["issue", "mention"]),
  id,
  issueId: id,
  updatedAt: time,
  status: status.optional(),
});

export type Reference = z.infer<typeof reference>;

export const issue = z.object({
  ...timestamped,
  title: z.string(),
  description: z.string().nullable(),
  identifier: z.string().regex(/^[A-Za-z0-9_]+-\d+$/u),
  url: z.url({ protocol: /^https$/, hostname: /^linear\.app$/ }),
  team: named,
  state: named,
  assignee: named.nullable(),
  creator: person.nullable(),
  archivedAt: time.nullable(),
  trashed: z.boolean().nullable(),
  history: z.object({
    nodes: z.array(
      z.object({
        ...timestamped,
        actor: person.nullable(),
        fromState: named.nullable(),
        toState: named.nullable(),
        fromAssigneeId: id.nullable(),
        toAssigneeId: id.nullable(),
      }),
    ),
  }),
});

export type Issue = z.infer<typeof issue>;

export const mention = z.object({
  ...timestamped,
  issueId: id,
  type: z.enum(["issueMention", "issueCommentMention"]),
  user: z.object({ id }),
  actor: person.nullable(),
  comment: z
    .object({
      ...timestamped,
      user: person.nullable(),
      body: z.string(),
      archivedAt: time.nullable(),
    })
    .nullable(),
});

export interface Reader {
  changes(since: number, through: number): Promise<Reference[]>;
  issue(issueId: string): Promise<Issue>;
  actor(actorId: string, teamId: string): Promise<z.infer<typeof person> | null>;
  mention(ref: Reference): Promise<z.infer<typeof mention>>;
}

export function digest(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function active(config: Installation | null, now: number): config is Installation {
  return config !== null && config.enabledAt <= now && config.expiresAt > now;
}

// This local SQLite key contains public identifiers only. Keep the OAuth
// client ID distinct from the user ID when resuming an installation.
export function scope(config: Installation) {
  return JSON.stringify([
    config.installationId,
    config.organizationId,
    config.connectionId,
    config.connectionRevision,
    config.appUserId,
    config.oauthClientId,
    config.assignmentId,
    config.generation,
    config.audience,
    config.bindingRevision,
    config.projectId,
  ]);
}
