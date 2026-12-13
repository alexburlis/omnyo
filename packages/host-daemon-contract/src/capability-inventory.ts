import { z } from "zod";

export const inventoryVersion = z
  .string()
  .regex(/^\d{1,5}\.\d{1,5}(?:\.\d{1,5})?$/u);

const inventorySource = z.enum([
  "claude-user",
  "claude-local",
  "workspace",
  "codex-user",
  "codex-project",
]);

export const inventoryProvider = z.enum(["codex", "claude-code"]);

export const inventoryResultSchema = z
  .object({
    providers: z
      .array(
        z
          .object({
            provider: inventoryProvider,
            status: z.enum([
              "ready",
              "not_installed",
              "expired",
              "unauthenticated",
              "unsupported_version",
              "unknown",
            ]),
            version: inventoryVersion.nullable(),
          })
          .strict(),
      )
      .max(2),
    acp: z.array(z.boolean()).max(128),
    profiles: z
      .array(z.enum(["ready", "disabled", "login", "unknown"]))
      .max(128)
      .nullable(),
    mcp: z
      .array(
        z
          .object({
            source: inventorySource,
            group: z.number().int().min(1).max(1280),
            transport: z.enum(["stdio", "http", "sse", "unknown"]),
            disabled: z.boolean(),
          })
          .strict(),
      )
      .max(1280),
    unreadable: z.array(inventorySource).max(5),
  })
  .strict();

export type HostInventory = z.infer<typeof inventoryResultSchema>;
