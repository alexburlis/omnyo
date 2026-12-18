import { z } from "zod";
import type { ConnectCredential } from "./credential.js";
import { requestConnectJson, type ConnectRequestAuth } from "./http-json.js";
import { deriveConnectBaseUrl, serverUrlForHandle } from "./urls.js";

const accountServerSchema = z.object({
  handle: z.string().min(1),
  name: z.string().min(1),
  live: z.boolean(),
  role: z.enum(["owner", "admin", "member"]).optional(),
});

export const accountServersResponseSchema = z.object({
  servers: z.array(accountServerSchema),
});

const serverHandlesResponseSchema = z.object({
  servers: z.array(z.object({ handle: z.string() })),
});

type AccountServer = z.infer<typeof accountServerSchema>;

export type AccountServerWithUrl = AccountServer & {
  url: string;
};

export type ListAccountServersResult = {
  servers: AccountServerWithUrl[];
  selfHandle: string;
};

function withAccountServerUrls(
  servers: AccountServer[],
  credential: ConnectCredential,
): AccountServerWithUrl[] {
  const base = deriveConnectBaseUrl(credential.serverUrl);

  return servers.map((server) => ({
    ...server,
    url: serverUrlForHandle(base, server.handle),
  }));
}

export async function fetchAccountServerHandles(
  auth: ConnectRequestAuth,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string[]> {
  const response = await requestConnectJson({
    auth,
    path: "/api/connect/servers",
    label: "List servers",
    schema: serverHandlesResponseSchema,
    fetchImpl,
  });

  return response.servers.map((server) => server.handle);
}

export async function listAccountServers(
  credential: ConnectCredential,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ListAccountServersResult> {
  const { servers } = await requestConnectJson({
    auth: credential,
    path: "/api/connect/servers",
    label: "List servers",
    schema: accountServersResponseSchema,
    fetchImpl,
  });

  return {
    servers: withAccountServerUrls(servers, credential),
    selfHandle: credential.handle,
  };
}
