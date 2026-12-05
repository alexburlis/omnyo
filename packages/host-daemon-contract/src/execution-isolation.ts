import { z } from "zod";

export const hostDaemonIsolationConfigurationSchema = z
  .object({ isolationMode: z.enum(["full", "sandboxed"]) })
  .strict();

export const hostDaemonExecutionContextSchema = z
  .object({
    isolationMode: z.literal("sandboxed"),
    runId: z.string().min(1),
    sessionId: z.string().min(1),
    actorUserId: z.string().min(1),
    threadId: z.string().min(1),
    sourceEnvironmentId: z.string().min(1),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export type HostDaemonExecutionContext = z.infer<
  typeof hostDaemonExecutionContextSchema
>;

export const hostDaemonIsolationReportSchema = z
  .object({
    backend: z.literal("darwin-seatbelt"),
    version: z.literal(1),
    verified: z.literal(true),
  })
  .strict();

export type HostDaemonIsolationReport = z.infer<
  typeof hostDaemonIsolationReportSchema
>;

const providerRequestMethods = new Map([
  ["/v1/messages", "POST"],
  ["/v1/messages/count_tokens", "POST"],
  ["/claude/v1/models", "GET"],
  ["/v1/responses", "POST"],
  ["/v1/responses/compact", "POST"],
  ["/v1/models", "GET"],
  ["/v1/images/generations", "POST"],
  ["/v1/images/edits", "POST"],
  ["/v1/alpha/search", "POST"],
]);

export const SHARED_PROVIDER_BASE_PATH = "/api/v1/plugins/account-pool/http";

export function isSharedRunProviderRequest(
  method: string,
  target: string,
): boolean {
  return (
    target.startsWith(SHARED_PROVIDER_BASE_PATH) &&
    providerRequestMethods.get(
      target.slice(SHARED_PROVIDER_BASE_PATH.length),
    ) === method
  );
}
