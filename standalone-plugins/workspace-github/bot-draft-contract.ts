import { z } from "zod";

const id = z.string().min(1).max(256);

const sha = z.string().regex(/^[a-f0-9]{40}$/u);

const digest = z.string().regex(/^[a-f0-9]{64}$/u);

const number = z.int().positive();

const repo = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,38}\/[\w.][\w.-]{0,99}$/iu)
  .refine((value) => ![".", ".."].includes(value.split("/")[1]));

const branch = z
  .string()
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/u)
  .refine((value) =>
    value
      .split("/")
      .every(
        (part) =>
          part &&
          !part.startsWith(".") &&
          !part.endsWith(".") &&
          !part.endsWith(".lock") &&
          !part.includes(".."),
      ),
  );

export const draftTarget = z.strictObject({ repo, number });

const request = draftTarget.extend({ requestId: id });

const revision = z.object({
  workspaceId: id,
  projectId: id,
  assignmentId: id,
  generation: number,
  roleRevision: number,
  ruleRevision: number,
  principalId: id,
  audience: id,
  claimId: id,
  connectionRevision: id,
  accountRevision: id,
  evidenceRevision: id,
  pushGrant: id,
  draftGrant: id,
  expiresAt: number,
});

const publisher = z.strictObject({
  accountId: z.string().regex(/^[1-9]\d*$/u),
  actorId: number,
  login: id,
});

const tested = request.extend({
  repositoryId: number,
  baseBranch: branch,
  baseSha: sha,
  head: sha,
  patchDigest: digest,
  checks: z
    .array(
      z.strictObject({ name: id, result: z.literal("passed"), head: sha, patchDigest: digest }),
    )
    .min(1),
  identity: z.discriminatedUnion("mode", [
    publisher.extend({ mode: z.literal("app"), installationId: number }),
    publisher.extend({ mode: z.literal("personal") }),
  ]),
  title: z.string().min(1).max(4096),
  body: z.string().max(65536),
});

const retainedTree = z.strictObject({ tree: sha, files: z.array(z.string().min(1)).min(1) });

export const draftBinding = tested.extend({
  ...revision.shape,
  source: z.union([
    z.strictObject({ hostId: id, path: z.string().min(1), branch }),
    retainedTree.extend({
      kind: z.literal("retained"),
      operationId: id,
      receiptId: id,
      reference: id,
      hostId: id,
      hostIdentity: id,
      connection: z.enum(["app", "personal"]),
      timestamp: z.iso.datetime({ offset: true }),
    }),
  ]),
});

export type DraftBinding = z.infer<typeof draftBinding>;

const patch = z.strictObject({
  patch: z
    .string()
    .min(1)
    .max(4 * 1024 * 1024),
  subject: z.string().max(4096),
  timestamp: z.iso.datetime({ offset: true }),
});

export const patchSchema = z.union([
  patch.extend({ commitObject: z.string().max(128 * 1024) }),
  patch.extend({ retained: retainedTree }),
]);

export type TestedPatch = z.infer<typeof patchSchema>;

const seed = tested.extend({
  projectId: id,
  accountRevision: id,
  connectionRevision: id,
  runId: z.string().regex(/^bot-[0-9a-f-]{36}$/u),
  branch: z.string().regex(/^github\/auto-bot-[0-9a-f-]{36}$/u),
  bindingDigest: digest,
  changeDigest: digest,
  draft: z.literal(true),
});

export const draftIntent = seed.extend({
  tree: sha,
  publishedHead: sha,
  files: z.array(z.string().min(1)).min(1),
});

export type DraftIntent = z.infer<typeof draftIntent>;

export const draftEffect = z.enum(["push", "draft"]);

export type DraftEffect = z.infer<typeof draftEffect>;

export const draftJob = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("preview"), seed, change: patchSchema }),
  z.strictObject({ kind: z.literal("push"), intent: draftIntent, change: patchSchema }),
  z.strictObject({ kind: z.literal("draft"), intent: draftIntent }),
  z.strictObject({ kind: z.literal("read"), intent: draftIntent, effect: draftEffect }),
]);

export type DraftJob = z.infer<typeof draftJob>;

export type DraftSeed = z.infer<typeof seed>;

export const draftReply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("preview"), intent: draftIntent }),
  z.strictObject({ kind: z.literal("push"), head: sha }),
  z.strictObject({ kind: z.literal("draft"), head: sha, number }),
  z.strictObject({ kind: z.literal("conflict") }),
  z.strictObject({ kind: z.literal("missing") }),
]);

export type DraftReply = z.infer<typeof draftReply>;

const attempt = z.uuid();

const approval = { owner: id, approvedAt: number, expiresAt: number };

const pushed = { ...approval, pushAttempt: attempt };

const drafting = { ...pushed, draftAttempt: attempt };

export const draftState = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("review") }),
  z.strictObject({ phase: z.literal("private") }),
  z.strictObject({ phase: z.literal("stale") }),
  z.strictObject({ phase: z.literal("pushing"), ...pushed }),
  z.strictObject({
    phase: z.literal("branch"),
    ...pushed,
    blocked: z.enum(["changed", "access", "conflict"]).optional(),
  }),
  z.strictObject({ phase: z.literal("drafting"), ...drafting }),
  z.strictObject({ phase: z.literal("verified"), ...drafting, number }),
  z.strictObject({ phase: z.literal("delivered"), ...drafting, number }),
]);

export type DraftState = z.infer<typeof draftState>;

export const draftView = z.strictObject({
  digest,
  intent: draftIntent,
  state: draftState,
  problem: z.enum(["conflict", "unavailable", "access", "changed"]).optional(),
  patch: z.string().optional(),
});

export type DraftView = z.infer<typeof draftView>;

export const draftCommand = z.union([
  request.extend({ action: z.literal("review") }),
  request.extend({ action: z.enum(["decline", "approve", "check", "continue"]), digest }),
]);

export type DraftCommand = z.infer<typeof draftCommand>;

export const draftContract = {
  draftRequests: { input: draftTarget, output: z.array(id) },
  botDraft: { input: draftCommand, output: draftView },
};
