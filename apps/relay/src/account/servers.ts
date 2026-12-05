import { eq } from "drizzle-orm";
import {
  type ConnectDb,
  isLive,
  SERVER_OFFLINE_AFTER_MS,
  server,
  type TunnelConnectedLookup,
} from "../connect-db/index.js";
import { type DeviceIdentity, deviceBelongsToServer } from "../gate/resolve.js";
import { listActiveMemberServers } from "../team/server-team.js";

export interface AccountServerListing {
  handle: string;
  name: string;
  live: boolean;
  role?: "admin" | "member";
}

export async function listAccountServers(
  db: ConnectDb,
  userId: string,
  now: number,
  tunnelConnected: TunnelConnectedLookup | null,
  device: DeviceIdentity | null = null,
): Promise<AccountServerListing[]> {
  const rows = (
    await db
      .select({
        id: server.id,
        createdAt: server.createdAt,
        subdomain: server.subdomain,
        name: server.name,
        lastSeenAt: server.lastSeenAt,
        credentialHash: server.credentialHash,
        revokedAt: server.revokedAt,
      })
      .from(server)
      .where(eq(server.userId, userId))
      .all()
  ).filter(
    (row) =>
      device === null ||
      deviceBelongsToServer(device, {
        serverId: row.id,
        userId,
        createdAt: row.createdAt.getTime(),
      }),
  );

  const listings: AccountServerListing[] = await Promise.all(
    rows.map(async (row) => {
      const handle = row.subdomain;
      const trimmed = row.name.trim();
      const connected = row.credentialHash != null && row.revokedAt == null;

      const live =
        connected &&
        isLive({
          lastSeenMs: row.lastSeenAt?.getTime() ?? null,
          now,
          offlineAfterMs: SERVER_OFFLINE_AFTER_MS,
          tunnelConnected:
            tunnelConnected === null ? null : await tunnelConnected(handle),
        });

      return {
        handle,
        name: trimmed.length > 0 ? trimmed : handle,
        live,
      };
    }),
  );

  if (device === null || device.boundServerId !== null) {
    const memberServers = await listActiveMemberServers(
      db,
      userId,
      now,
      tunnelConnected,
      device === null ? null : device.boundServerId,
    );

    const seen = new Set(listings.map((s) => s.handle));

    for (const srv of memberServers) {
      if (!seen.has(srv.handle)) listings.push(srv);
    }
  }

  return listings;
}
