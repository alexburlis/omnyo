import { z } from "zod";

export const omnyoDesktopConnectServerSchema = z
  .object({
    handle: z.string().min(1).max(128),
    name: z.string().min(1).max(200),
    url: z.string().url().max(512),
    live: z.boolean().optional(),
    role: z.enum(["owner", "admin", "member"]).optional(),
  })
  .strict();

export type OmnyoDesktopConnectServer = z.infer<
  typeof omnyoDesktopConnectServerSchema
>;

export const omnyoDesktopAccountDiscoveryResultSchema = z
  .object({
    signedIn: z.boolean(),
    cancelled: z.boolean().optional(),
    servers: z.array(omnyoDesktopConnectServerSchema),
    error: z.string().optional(),
  })
  .strict();

export type OmnyoDesktopAccountDiscoveryResult = z.infer<
  typeof omnyoDesktopAccountDiscoveryResultSchema
>;

export const omnyoDesktopConnectResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1) }).strict(),
]);

export type OmnyoDesktopConnectResult = z.infer<
  typeof omnyoDesktopConnectResultSchema
>;

export const omnyoDesktopLinkWorkerResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      hostId: z.string().min(1),
      hostName: z.string().min(1),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1) }).strict(),
]);

export type OmnyoDesktopLinkWorkerResult = z.infer<
  typeof omnyoDesktopLinkWorkerResultSchema
>;

export const omnyoDesktopServerModeSchema = z
  .object({
    kind: z.enum(["builtin", "connect", "custom"]),
    serverName: z.string().optional(),
    serverUrl: z.string().optional(),
    localRuntimeRunning: z.boolean(),
  })
  .strict();

export type OmnyoDesktopServerMode = z.infer<
  typeof omnyoDesktopServerModeSchema
>;

export interface OmnyoDesktopOnboardingAccountApi {
  signInAndDiscoverServers(): Promise<OmnyoDesktopAccountDiscoveryResult>;
  connectControllerOnly(
    server: OmnyoDesktopConnectServer,
  ): Promise<OmnyoDesktopConnectResult>;
  connectAndLinkWorker(
    server: OmnyoDesktopConnectServer,
  ): Promise<OmnyoDesktopLinkWorkerResult>;
  getServerMode(): Promise<OmnyoDesktopServerMode>;
}
