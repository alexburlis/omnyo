import { z } from "zod";
import type { Actor } from "./adapter.js";

export const executionPrincipalSchema = z.strictObject({
  userId: z.string().min(1),
  role: z.enum(["owner", "admin", "member"]),
  callerSurface: z.enum(["app", "cli", "agent", "plugin"]),
});

export type ExecutionPrincipal = z.infer<typeof executionPrincipalSchema>;

export const legacyOwnerPrincipal: ExecutionPrincipal = {
  userId: "local-owner",
  role: "owner",
  callerSurface: "plugin",
};

export function actorPrincipal(actor?: Actor): ExecutionPrincipal {
  return executionPrincipalSchema.parse(actor?.principal ?? legacyOwnerPrincipal);
}

export function isLocalOwner(principal: ExecutionPrincipal): boolean {
  return principal.userId === "local-owner" && principal.role === "owner";
}
