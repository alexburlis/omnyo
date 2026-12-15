import { itemRpc } from "./lib/item-contract";
import type { rpcContract } from "./contract";
import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const LOCAL_OWNER = "local-owner";

export const visibilitySchema = z.enum(["private", "team", "people"]);

export const teamLevelSchema = z.enum(["view", "edit"]);

export const accessLevelSchema = z.enum(["owner", "edit", "view"]);

const person = {
  userId: z.string(),
  displayName: z.string(),
  handle: z.string(),
  avatarUrl: z.string().nullable(),
};

export const accessPersonSchema = z.object({ ...person, level: teamLevelSchema });

export const rosterPersonSchema = z.object({
  ...person,
  role: z.enum(["owner", "admin", "member"]),
});

const fields = {
  projectId: z.string(),
  ownerUserId: z.string(),
  ownerName: z.string().nullable(),
  visibility: visibilitySchema,
  teamLevel: teamLevelSchema,
  peopleCount: z.number().int().positive(),
  level: accessLevelSchema,
};

export const canvasAccessSchema = z.object({
  ...fields,
  viewer: z
    .object({
      userId: z.string(),
      role: z.enum(["owner", "admin", "member"]),
      membershipGeneration: z.number().int().nonnegative().optional(),
    })
    .optional(),
  people: z.array(accessPersonSchema),
  roster: z.array(rosterPersonSchema).nullable(),
});

export const accessListEntrySchema = z.object({ ...fields, projectName: z.string().nullable() });

export const accessSetSchema = z
  .object({
    projectId: z.string().min(1),
    visibility: visibilitySchema,
    teamLevel: teamLevelSchema.optional(),
    members: z
      .array(z.object({ userId: z.string().min(1), level: teamLevelSchema }))
      .max(200)
      .optional(),
  })
  .strict();

export const accessRpc = defineRpcContract({
  ...itemRpc,
  "members.prune": {
    input: z.object({ userId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "access.viewer": {
    input: z.object({}),
    output: z.object({
      userId: z.string(),
      role: z.enum(["owner", "admin", "member"]),
      membershipGeneration: z.number().int().nonnegative().optional(),
    }),
  },
  "access.list": { input: z.object({}), output: z.array(accessListEntrySchema) },
  "access.get": { input: z.object({ projectId: z.string().min(1) }), output: canvasAccessSchema },
  "access.set": { input: accessSetSchema, output: canvasAccessSchema },
});

export const accessRealtimeChannel = "canvas.access.changed";

export type CanvasAccessResult = z.infer<typeof canvasAccessSchema>;

export type AccessListEntry = z.infer<typeof accessListEntrySchema>;

export type AccessSet = z.infer<typeof accessSetSchema>;

export type AccessLevel = z.infer<typeof accessLevelSchema>;

export type AccessRule =
  | { kind: "read" | "write" | "canvasOwner"; target: "project" | "board" }
  | { kind: "replay"; target: "project" }
  | { kind: "workspaceOwner"; target: "board" }
  | { kind: "ownerChat" | "filter" | "signedIn" | "sharing" | "coreTeam" | "item" | "itemSharing" };

export const rpcAccess = {
  "item.get": { kind: "item" },
  "item.list": { kind: "item" },
  "item.edit": { kind: "item" },
  "item.comment": { kind: "item" },
  "item.access.get": { kind: "itemSharing" },
  "item.access.set": { kind: "itemSharing" },
  "members.prune": { kind: "coreTeam" },
  "project.get": { kind: "read", target: "project" },
  "project.lunaSection": { kind: "read", target: "project" },
  "project.journal": { kind: "read", target: "project" },
  "project.info": { kind: "read", target: "project" },
  "access.get": { kind: "read", target: "project" },
  "board.get": { kind: "read", target: "board" },
  "board.history": { kind: "read", target: "board" },
  "board.historySummary": { kind: "read", target: "board" },
  "board.historyDetail": { kind: "read", target: "board" },
  "node.inspect": { kind: "read", target: "board" },
  "node.verify": { kind: "read", target: "board" },
  "source.list": { kind: "read", target: "board" },
  "project.section.create": { kind: "write", target: "project" },
  "project.section.update": { kind: "write", target: "project" },
  "project.section.move": { kind: "write", target: "project" },
  "project.section.archive": { kind: "write", target: "project" },
  "project.section.restore": { kind: "write", target: "project" },
  "project.view.put": { kind: "write", target: "project" },
  "project.view.remove": { kind: "write", target: "project" },
  "project.view.reorder": { kind: "write", target: "project" },
  "project.view.home": { kind: "write", target: "project" },
  "project.undo": { kind: "replay", target: "project" },
  "project.redo": { kind: "replay", target: "project" },
  "board.compose": { kind: "write", target: "board" },
  "board.link": { kind: "write", target: "board" },
  "board.undo": { kind: "write", target: "board" },
  "board.redo": { kind: "write", target: "board" },
  "node.add": { kind: "write", target: "board" },
  "node.duplicate": { kind: "write", target: "board" },
  "node.edit": { kind: "write", target: "board" },
  "node.move": { kind: "write", target: "board" },
  "node.pin": { kind: "write", target: "board" },
  "node.archive": { kind: "write", target: "board" },
  "render.report": { kind: "write", target: "board" },
  "project.chat.changes": { kind: "canvasOwner", target: "project" },
  "project.boards": { kind: "canvasOwner", target: "project" },
  "project.chat.put": { kind: "canvasOwner", target: "project" },
  "project.chat.move": { kind: "canvasOwner", target: "project" },
  "project.chat.resolve": { kind: "canvasOwner", target: "project" },
  "project.adopt": { kind: "canvasOwner", target: "project" },
  "project.return": { kind: "canvasOwner", target: "project" },
  "project.join": { kind: "canvasOwner", target: "project" },
  "board.markSeen": { kind: "canvasOwner", target: "board" },
  "source.put": { kind: "workspaceOwner", target: "board" },
  "source.refresh": { kind: "workspaceOwner", target: "board" },
  "source.pause": { kind: "workspaceOwner", target: "board" },
  "source.push": { kind: "workspaceOwner", target: "board" },
  "source.credential": { kind: "workspaceOwner", target: "board" },
  "workspace.get": { kind: "ownerChat" },
  "project.boardProject": { kind: "ownerChat" },
  "mode.off": { kind: "ownerChat" },
  "mode.get": { kind: "filter" },
  "board.batch": { kind: "filter" },
  "project.actions": { kind: "filter" },
  "project.view.resolve": { kind: "filter" },
  "project.link": { kind: "filter" },
  "project.unseen": { kind: "filter" },
  "access.list": { kind: "filter" },
  "access.viewer": { kind: "signedIn" },
  "access.set": { kind: "sharing" },
} as const satisfies { [Method in keyof typeof rpcContract]: AccessRule };
