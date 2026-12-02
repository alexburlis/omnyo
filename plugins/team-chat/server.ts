import type { PluginApi } from "@omnyo/plugin-sdk";
import { openTeamChatDatabase } from "./server/db";
import {
  registerTeamChatAttachments,
  sweepExpiredUploads,
} from "./server/attachments";
import { registerTeamChatService } from "./server/service";
import { prepareCached } from "./server/stmt-cache";

function callerUserIdFromWsHeaders(headers: Headers): string {
  const role = headers.get("x-omnyo-gate-user-role")?.trim();
  const userId = headers.get("x-omnyo-gate-user-id")?.trim();

  if (role === "member" && userId) {
    return userId;
  }

  return "local-owner";
}

export default function registerTeamChatPlugin(api: PluginApi): void {
  const db = openTeamChatDatabase(api);
  const { dataDir } = registerTeamChatAttachments(api, db);

  const onlineConnections = new Map<string, Set<unknown>>();

  const listOnlineUserIds = (): string[] => [...onlineConnections.keys()];

  const publishPresence = () => {
    const userIds = prepareCached<[], { user_id: string }>(
      db,
      `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
    )
      .all()
      .map((row) => row.user_id);

    api.realtime.publish(
      "chat",
      { type: "presence", onlineUserIds: listOnlineUserIds() },
      { userIds },
    );
  };

  registerTeamChatService({
    api,
    db,
    dataDir,
    presence: { listOnlineUserIds },
  });

  api.http.experimental_websocket(
    "/presence",
    (context) => {
      const userId = callerUserIdFromWsHeaders(context.headers);

      return {
        onOpen: (socket) => {
          let sockets = onlineConnections.get(userId);

          if (!sockets) {
            sockets = new Set();
            onlineConnections.set(userId, sockets);
          }

          sockets.add(socket);
          publishPresence();
        },
        onClose: (socket) => {
          const sockets = onlineConnections.get(userId);

          if (!sockets) return;
          sockets.delete(socket);

          if (sockets.size === 0) {
            onlineConnections.delete(userId);
            publishPresence();
          }
        },
      };
    },
    { auth: "local" },
  );

  void sweepExpiredUploads({ db, dataDir }).catch(() => undefined);
  api.background.schedule("sweep-expired-uploads", "0 3 * * *", async () => {
    await sweepExpiredUploads({ db, dataDir });
  });
}
