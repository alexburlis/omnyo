import { z } from "zod";

const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}_. -]+$/u);

const ref = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[\w][\w./-]*$/u);

const draft = z.strictObject({
  label: name,
  source: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[^\0\r\n]+$/u),
  remote: ref,
  base: ref,
  ownership: z.enum(["create", "adopt"]),
  branch: ref,
});

const members = z.array(draft).min(2).max(12);

const target = { id: z.uuid(), revision: z.number().int().positive() };

const token = z.string().length(64);

export const repositoryActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("preview"), members }),
  z.strictObject({ action: z.literal("reserve"), members, token }),
  z.strictObject({
    action: z.enum(["prepare", "retry", "inspect", "reviewRemoval", "retain"]),
    ...target,
  }),
  z.strictObject({ action: z.literal("remove"), ...target, token }),
]);

export type RepositoryAction = z.infer<typeof repositoryActionSchema>;

export type RepositoryDraft = z.infer<typeof draft>;

export interface RepositoryMember extends RepositoryDraft {
  id: string;
  path: string;
  pin: string;
  revision: number;
  checkoutId: string | null;
  state:
    | "planned"
    | "creating"
    | "ready"
    | "failed"
    | "offline"
    | "uncertain"
    | "retiring"
    | "retired";
  error: string | null;
  updatedAt: number;
}

export interface RepositoryObservation {
  id: string;
  checkedAt: number;
  dirty: boolean;
  head: string;
  ahead: number;
  behind: number;
  branch: string;
  retain: string | null;
}

export interface RepositoryReport {
  members: RepositoryMember[];
  ready: boolean;
  token?: string;
  observation?: RepositoryObservation;
}
