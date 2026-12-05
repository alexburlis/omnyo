import {
  getMembershipGeneration,
  getTeamMemberRemoval,
  type DbConnection,
} from "@omnyo/db";
import type { WebSocket as NodeWebSocket } from "ws";

const memberSockets = new WeakMap<
  DbConnection,
  Map<string, Set<NodeWebSocket>>
>();

export function trackTeamMemberSocket(
  db: DbConnection,
  member: { userId: string; generation: number | undefined },
  socket: NodeWebSocket,
): void {
  const { userId, generation } = member;

  if (
    getTeamMemberRemoval(db, userId) ||
    getMembershipGeneration(db, userId) !== generation
  ) {
    socket.close(4003, "membership_revoked");

    return;
  }

  let members = memberSockets.get(db);

  if (!members) {
    members = new Map();
    memberSockets.set(db, members);
  }

  const sockets = members.get(userId) ?? new Set<NodeWebSocket>();
  members.set(userId, sockets);
  sockets.add(socket);
  socket.once("close", () => {
    sockets.delete(socket);

    if (sockets.size === 0) members.delete(userId);
  });
}

export function disconnectTeamMemberSockets(
  db: DbConnection,
  userId: string,
  reason: string,
): void {
  for (const socket of memberSockets.get(db)?.get(userId) ?? []) {
    socket.close(4003, reason);
  }
}
