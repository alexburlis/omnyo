import { z } from "zod";
import { pluginSignalSchema } from "./api/shared.js";

export const sharingRevokedSignalSchema = pluginSignalSchema.extend({
  pluginId: z.literal("thread-sharing"),
  channel: z.literal("access-revoked"),
  payload: z
    .object({
      resourceKind: z.enum(["thread", "project", "host", "environment"]),
      resourceId: z.string(),
    })
    .strict(),
});

export const threadCommentsChangedSignalSchema = pluginSignalSchema.extend({
  pluginId: z.literal("thread-sharing"),
  channel: z.literal("comments-changed"),
  payload: z.object({ threadId: z.string() }).strict(),
});
