import { z } from "zod";
import { requestConnectJson, type ConnectRequestAuth } from "./http-json.js";

const desktopSessionResponseSchema = z.object({
  cookie: z.object({
    domain: z.string().min(1),
    expiresAt: z.number().int().positive(),
    name: z.string().min(1),
    value: z.string().min(1),
  }),
});

export type DesktopSession = z.infer<typeof desktopSessionResponseSchema>;

export async function fetchDesktopSession(
  auth: ConnectRequestAuth,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DesktopSession> {
  return await requestConnectJson({
    auth,
    path: "/api/connect/desktop-session",
    method: "POST",
    label: "Desktop session",
    unauthorizedMessage: "Desktop session not authorized",
    schema: desktopSessionResponseSchema,
    fetchImpl,
  });
}
