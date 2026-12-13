import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { accessId } from "./bot-access-contract.js";

const key = z.strictObject({
  projectId: accessId,
  operationId: accessId,
  revision: z.int().positive(),
});

const setup = z.strictObject({
  state: z.enum(["paused", "enabled"]),
  version: z.string().length(64),
  permissions: z.array(accessId),
  since: z.int().nonnegative().nullable(),
  messages: z.array(
    z.strictObject({
      requestId: z.uuid(),
      session: z.string().length(64),
      actor: accessId,
      source: accessId,
      subject: z.string().max(8192),
      kind: accessId,
      at: z.int().nonnegative(),
      replyId: z.uuid().nullable(),
    }),
  ),
});

export type ConnectorSetup = z.infer<typeof setup>;

export const setupContract = defineRpcContract({
  bot_connector_bind: {
    input: key.extend({
      credentialKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    }),
    output: z.literal("saved"),
  },
  bot_connector_setup: {
    input: key.extend({
      command: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("status") }),
        z.strictObject({
          kind: z.enum(["pause", "enable", "disconnect"]),
          version: z.string().length(64),
          reviewId: accessId,
        }),
      ]),
    }),
    output: setup,
  },
});
