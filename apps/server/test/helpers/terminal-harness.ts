import {
  createTerminalSession,
  getTerminalSession,
  listTerminalSessions,
  updateTerminalSession,
  updateTerminalSessions,
} from "@omnyo/db";
import type {
  EnvironmentStatus,
  TerminalSessionCloseReason,
} from "@omnyo/domain";
import {
  hostDaemonServerWsMessageSchema,
  type HostDaemonServerWsMessage,
} from "@omnyo/host-daemon-contract";
import {
  terminalServerMessageSchema,
  type TerminalServerMessage,
} from "@omnyo/server-contract";
import { vi } from "vitest";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "./seed.js";
import {
  createTestAppHarness,
  requestRaw,
  type TestAppHarness,
} from "./test-app.js";

export interface FakeDaemonSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
  sentMessages: string[];
}

export interface FakeBrowserSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
  sentMessages: string[];
}

export interface TerminalRouteFixture {
  environment: ReturnType<typeof seedEnvironment>;
  harness: TestAppHarness;
  host: ReturnType<typeof seedHostSession>["host"];
  session: ReturnType<typeof seedHostSession>["session"];
  socket: FakeDaemonSocket;
  thread: ReturnType<typeof seedThread>;
}

type TestDb = TestAppHarness["db"];

export type TerminalOpenMessage = Extract<
  HostDaemonServerWsMessage,
  { type: "terminal.open" }
>;

export interface PendingTerminalOpen {
  openMessage: TerminalOpenMessage;
  responsePromise: Promise<Response>;
}

export interface CreateTerminalRouteFixtureArgs {
  environmentStatus?: EnvironmentStatus;
  terminalCloseTimeoutMs?: number;
  terminalOpenTimeoutMs?: number;
}

export function getTerminalSessionForThread(
  db: TestDb,
  args: { terminalId: string; threadId: string },
) {
  return getTerminalSession(db, {
    kind: "terminal",
    terminalId: args.terminalId,
  });
}

export function getThreadlessTerminalSessionForEnvironment(
  db: TestDb,
  args: { environmentId: string; terminalId: string },
) {
  return getTerminalSession(db, {
    kind: "terminal",
    terminalId: args.terminalId,
  });
}

export function listTerminalSessionsByThread(db: TestDb, threadId: string) {
  return listTerminalSessions(db, {
    scope: { kind: "thread", threadId },
    visible: false,
  });
}

export function markTerminalSessionExited(
  db: TestDb,
  args: {
    closeReason: TerminalSessionCloseReason;
    exitCode: number | null;
    terminalId: string;
  },
) {
  return updateTerminalSession(db, {
    scope: { kind: "terminal", terminalId: args.terminalId },
    update: {
      closeReason: args.closeReason,
      exitCode: args.exitCode,
      kind: "exit",
    },
  });
}

export function seedRunningTerminalSession(
  fixture: TerminalRouteFixture,
  overrides: { title?: string; status?: "starting" | "running" } = {},
) {
  return createTerminalSession(fixture.harness.db, {
    cols: 120,
    daemonSessionId: fixture.session.id,
    environmentId: fixture.environment.id,
    hostId: fixture.host.id,
    initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
    rows: 32,
    status: overrides.status ?? "running",
    threadId: fixture.thread.id,
    title: overrides.title ?? "Terminal 1",
  });
}

export function seedExitedTerminalSession(
  fixture: TerminalRouteFixture,
  args: { daemonSessionId: string },
) {
  const session = createTerminalSession(fixture.harness.db, {
    cols: 120,
    daemonSessionId: args.daemonSessionId,
    environmentId: fixture.environment.id,
    hostId: fixture.host.id,
    initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
    rows: 32,
    status: "running",
    threadId: fixture.thread.id,
    title: "Terminal 1",
  });

  markTerminalSessionExited(fixture.harness.db, {
    closeReason: "process-exit",
    exitCode: 1,
    terminalId: session.id,
  });

  return session;
}

export function markTerminalSessionUserInput(
  db: TestDb,
  args: { now: number; terminalId: string; threadId: string },
) {
  return updateTerminalSession(db, {
    now: args.now,
    scope: { kind: "terminal", terminalId: args.terminalId },
    update: { kind: "user-input" },
  });
}

function markTerminalSessionsExited(
  db: TestDb,
  scope: Parameters<typeof updateTerminalSessions>[1]["scope"],
  closeReason: TerminalSessionCloseReason,
) {
  return updateTerminalSessions(db, {
    scope: { ...scope, statuses: ["starting", "running", "disconnected"] },
    update: { closeReason, kind: "exit" },
  });
}

export function markThreadTerminalSessionsExited(
  db: TestDb,
  args: { closeReason: TerminalSessionCloseReason; threadId: string },
) {
  return markTerminalSessionsExited(
    db,
    { kind: "thread", threadId: args.threadId },
    args.closeReason,
  );
}

export function markEnvironmentTerminalSessionsExited(
  db: TestDb,
  args: { closeReason: TerminalSessionCloseReason; environmentId: string },
) {
  return markTerminalSessionsExited(
    db,
    { environmentId: args.environmentId, kind: "environment" },
    args.closeReason,
  );
}

export function markDaemonTerminalSessionsDisconnected(
  db: TestDb,
  args: { daemonSessionId: string },
) {
  return updateTerminalSessions(db, {
    scope: {
      daemonSessionId: args.daemonSessionId,
      kind: "daemon",
      statuses: ["starting", "running"],
    },
    update: { kind: "disconnect", retainDaemonSession: false },
  });
}

export function createFakeDaemonSocket(): FakeDaemonSocket {
  const sentMessages: string[] = [];

  return {
    close: vi.fn(),
    send: vi.fn((data: string) => {
      sentMessages.push(data);
    }),
    sentMessages,
  };
}

export function createFakeBrowserSocket(): FakeBrowserSocket {
  return createFakeDaemonSocket();
}

export function readBrowserMessages(
  socket: FakeBrowserSocket,
): TerminalServerMessage[] {
  return socket.sentMessages.map((message) =>
    terminalServerMessageSchema.parse(JSON.parse(message)),
  );
}

export function readDaemonOperationMessages(
  socket: FakeDaemonSocket,
  includeFlow = false,
): HostDaemonServerWsMessage[] {
  return socket.sentMessages
    .map((message) =>
      hostDaemonServerWsMessageSchema.parse(JSON.parse(message)),
    )
    .filter(
      (message) =>
        message.type !== "machine-environment.replace" &&
        message.type !== "diagnostics-policy.replace" &&
        message.type !== "command-catalog-retain" &&
        message.type !== "terminal.retain" &&
        (includeFlow ||
          (message.type !== "terminal.stream" &&
            message.type !== "terminal.ack" &&
            message.type !== "transport.bulk-ack")),
    );
}

export async function waitForDaemonMessage(
  socket: FakeDaemonSocket,
  messageIndex = 0,
): Promise<HostDaemonServerWsMessage> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const message = readDaemonOperationMessages(socket)[messageIndex];

    if (message !== undefined) {
      return message;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error("Timed out waiting for daemon message");
}

export async function createTerminalRouteFixture(
  args: CreateTerminalRouteFixtureArgs = {},
): Promise<TerminalRouteFixture> {
  const harness = await createTestAppHarness({
    ...(args.terminalCloseTimeoutMs === undefined
      ? {}
      : { terminalCloseTimeoutMs: args.terminalCloseTimeoutMs }),
    ...(args.terminalOpenTimeoutMs === undefined
      ? {}
      : { terminalOpenTimeoutMs: args.terminalOpenTimeoutMs }),
  });

  const seeded = seedHostSession(harness.deps, { id: "terminal-host" });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: seeded.host.id,
    path: "/tmp/terminal-project",
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: seeded.host.id,
    path: "/tmp/terminal-workspace",
    projectId: project.id,
    status: args.environmentStatus ?? "ready",
  });

  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: "idle",
  });

  const socket = createFakeDaemonSocket();
  harness.hub.registerDaemon(seeded.session.id, seeded.host.id, socket);

  return {
    environment,
    harness,
    host: seeded.host,
    session: seeded.session,
    socket,
    thread,
  };
}

async function startPendingTerminalOpenWithTarget(
  fixture: TerminalRouteFixture,
  target:
    | { kind: "thread"; threadId: string }
    | { kind: "environment"; environmentId: string }
    | { kind: "host_path"; hostId: string; cwd: string },
): Promise<PendingTerminalOpen> {
  const responsePromise = Promise.resolve(
    requestRaw(fixture.harness.app, "/api/v1/terminals", {
      body: { cols: 100, rows: 30, target },
    }),
  );

  const openMessage = await waitForDaemonMessage(fixture.socket);

  if (openMessage.type !== "terminal.open") {
    throw new Error(`Expected terminal.open, received ${openMessage.type}`);
  }

  return { openMessage, responsePromise };
}

export function startPendingTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  return startPendingTerminalOpenWithTarget(fixture, {
    kind: "thread",
    threadId: fixture.thread.id,
  });
}

export function startPendingEnvironmentTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  return startPendingTerminalOpenWithTarget(fixture, {
    kind: "environment",
    environmentId: fixture.environment.id,
  });
}

export function startPendingStandaloneTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  return startPendingTerminalOpenWithTarget(fixture, {
    kind: "host_path",
    hostId: fixture.host.id,
    cwd: "/tmp/standalone-terminal",
  });
}

export function acknowledgeTerminalOpen(
  fixture: TerminalRouteFixture,
  openMessage: TerminalOpenMessage,
  initialCwd = "/tmp/terminal-workspace",
): void {
  fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
    hostId: fixture.host.id,
    sessionId: fixture.session.id,
    message: {
      type: "terminal.opened",
      requestId: openMessage.requestId,
      terminalId: openMessage.terminalId,
      shell: "/bin/zsh",
      title: "zsh",
      initialCwd,
      cols: 100,
      rows: 30,
    },
  });
}
