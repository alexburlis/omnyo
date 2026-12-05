import type { NotificationHub } from "../../src/ws/hub.js";

export function subscribeMockHubSocket(
  hub: NotificationHub,
  socket: Parameters<NotificationHub["subscribe"]>[0],
  target: Parameters<NotificationHub["subscribe"]>[1],
): void {
  if (!hub.getOptionalClientPrincipal(socket)) {
    hub.registerClient(socket, { userId: "local-owner", role: "owner" });
  }

  hub.subscribe(socket, target);
}

interface MockHubSocket {
  closed: Array<{ code?: number; reason?: string }>;
  messages: string[];
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

export function createMockHubSocket(): MockHubSocket {
  const messages: string[] = [];
  const closed: Array<{ code?: number; reason?: string }> = [];

  return {
    closed,
    messages,
    close(code?: number, reason?: string) {
      closed.push({ code, reason });
    },
    send(data: string) {
      messages.push(data);
    },
  };
}
