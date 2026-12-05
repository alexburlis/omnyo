import { z } from "zod";
import { boardAddressSchema } from "../board-contract";

export const itemIdSchema = z.string().regex(/^ci_[a-f0-9-]{36}$/u);

export const itemPermissionSchema = z.enum(["view", "comment", "edit"]);

export const itemLevelSchema = z.enum(["owner", "view", "comment", "edit"]);

export const itemFieldsSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    body: z.string().max(8000).optional(),
    tone: z.enum(["neutral", "positive", "warning", "negative", "info"]).optional(),
    href: z
      .string()
      .url()
      .regex(/^https:\/\//u)
      .max(2000)
      .optional(),
    language: z.string().trim().min(1).max(32).optional(),
    html: z.string().max(32000).optional(),
    options: z.array(z.string().trim().min(1).max(80)).min(1).max(4).optional(),
    recommended: z.string().trim().min(1).max(80).optional(),
    progress: z.number().min(0).max(1).optional(),
    state: z.enum(["running", "done", "failed", "blocked", "waiting"]).optional(),
  })
  .strict();

export const itemNodeSchema = z
  .object({
    kind: z.enum(["note", "image", "video", "file", "decision", "status", "code", "html", "link"]),
    title: z.string().nullable(),
    body: z.string().nullable(),
    tone: z.enum(["neutral", "positive", "warning", "negative", "info"]),
    href: z.string().nullable(),
    language: z.string().nullable(),
    html: z.string().nullable(),
    options: z.array(z.string()),
    recommended: z.string().nullable(),
    progress: z.number().nullable(),
    state: z.enum(["running", "done", "failed", "blocked", "waiting"]).nullable(),
    assetId: z.string().nullable(),
  })
  .strict();

export const itemCommentSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    body: z.string(),
    createdAt: z.number(),
  })
  .strict();

export const itemSchema = z
  .object({
    itemId: itemIdSchema,
    level: itemLevelSchema,
    version: z.string().regex(/^[a-f0-9]{64}$/u),
    node: itemNodeSchema,
    comments: z.array(itemCommentSchema),
  })
  .strict();

export const itemMemberSchema = z
  .object({
    userId: z.string().min(1),
    level: itemPermissionSchema,
  })
  .strict();

export const itemAccessSchema = z
  .object({
    itemId: itemIdSchema,
    members: z.array(itemMemberSchema),
  })
  .strict();

export const itemRpc = {
  "item.get": { input: z.object({ itemId: itemIdSchema }).strict(), output: itemSchema },
  "item.list": { input: z.object({}).strict(), output: z.array(itemSchema) },
  "item.edit": {
    input: z
      .object({ itemId: itemIdSchema, expectedVersion: z.string(), fields: itemFieldsSchema })
      .strict(),
    output: itemSchema,
  },
  "item.comment": {
    input: z.object({ itemId: itemIdSchema, body: z.string().trim().min(1).max(8000) }).strict(),
    output: itemSchema,
  },
  "item.access.get": {
    input: boardAddressSchema.and(z.object({ nodeId: z.string().min(1).max(40) })),
    output: itemAccessSchema,
  },
  "item.access.set": {
    input: z.object({ itemId: itemIdSchema, members: z.array(itemMemberSchema).max(200) }).strict(),
    output: itemAccessSchema,
  },
};

export const itemRealtimeChannel = "canvas.item.changed";

export type CanvasItem = z.infer<typeof itemSchema>;
