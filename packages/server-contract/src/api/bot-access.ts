import { z } from "zod";

const tier = z.enum(["admin", "review"]);

const device = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);

export const botAccessCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["status", "cancel", "logout"]) }),
  z.strictObject({ action: z.literal("request"), tier, device }),
  z.strictObject({
    action: z.enum(["confirm", "decline", "revoke"]),
    id: z.uuid(),
  }),
]);

export type BotAccessCommand = z.infer<typeof botAccessCommandSchema>;

const entry = z.strictObject({
  id: z.uuid(),
  device,
  expiresAt: z.number().int(),
  tier,
});

export type BotAccessEntry = z.infer<typeof entry>;

export const botAccessStateSchema = z.strictObject({
  account: z.string(),
  installation: z.string(),
  adminRoute: z.enum(["relay", "desktop"]).nullable(),
  status: z.enum([
    "idle",
    "pending",
    "confirmed",
    "expired",
    "cancelled",
    "declined",
    "revoked",
  ]),
  current: entry.nullable(),
  requests: z.array(entry),
  sessions: z.array(entry),
});

export type BotAccessState = z.infer<typeof botAccessStateSchema>;
