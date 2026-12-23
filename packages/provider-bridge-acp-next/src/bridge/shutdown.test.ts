import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createDynamicToolBridgeManager } from "./dynamic-tool-bridge.js";

const workerEntry = fileURLToPath(
  new URL(
    "../../../provider-bridge-protocol/src/bridge-worker-entry.ts",
    import.meta.url,
  ),
);

const bridgeModule = fileURLToPath(new URL("./bridge.ts", import.meta.url));

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;

  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for process state");
    }

    await delay(25);
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

it("closes accepted dynamic-tool sockets during bridge shutdown (#8567)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-acp-shutdown-"));
  const readyFile = join(dir, "ready");
  const toolPortFile = join(dir, "tool-port");
  const agentFile = join(dir, "agent.mjs");

  writeFileSync(
    agentFile,
    `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
setInterval(() => {}, 1000);
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    writeFileSync(process.env.READY_FILE, String(process.pid));
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } }) + "\\n");
  }
  if (message.method === "session/new") {
    const toolPort = message.params.mcpServers.flatMap((server) => server.env ?? [])
      .find(({ name }) => name === "OMNYO_ACP_DYNAMIC_TOOL_PORT");
    if (toolPort) writeFileSync(process.env.TOOL_PORT_FILE, toolPort.value);
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { sessionId: "shutdown-session" } }) + "\\n");
  }
});
`,
  );

  const worker = spawn(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      workerEntry,
      bridgeModule,
      "provider-acp-next",
      dir,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  let stdout = "";
  let stderr = "";
  worker.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  worker.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  const exited = new Promise<void>((resolve, reject) => {
    worker.once("exit", () => resolve());
    worker.once("error", reject);
  });

  function send(method: string, params: object, id: number) {
    worker.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
  }

  let toolSocket: Socket | undefined;

  try {
    send(
      "thread/start",
      {
        threadId: "shutdown-thread",
        cwd: dir,
        instructionMode: "append",
        dynamicTools: [
          {
            name: "example",
            description: "Example tool",
            inputSchema: { type: "object" },
          },
        ],
        options: {
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
          providerOptions: {
            acpLaunchSpec: {
              displayName: "Shutdown fixture",
              command: process.execPath,
              args: [agentFile],
              env: {
                READY_FILE: readyFile,
                TOOL_PORT_FILE: toolPortFile,
              },
            },
          },
        },
      },
      1,
    );

    await waitFor(() => stdout.includes('"id":1'));
    expect(stdout, stderr).not.toContain('"error"');
    await waitFor(() => existsSync(readyFile) && existsSync(toolPortFile));
    const agentPid = Number(readFileSync(readyFile, "utf8").trim());
    expect(isPidAlive(agentPid)).toBe(true);

    const port = Number(readFileSync(toolPortFile, "utf8"));
    toolSocket = createConnection({ host: "127.0.0.1", port });
    toolSocket.on("error", () => {});
    await once(toolSocket, "connect");

    worker.stdin.end();
    await waitFor(() => !isPidAlive(agentPid));
    await Promise.race([
      exited,
      delay(10_000).then(() => {
        throw new Error("Bridge did not exit");
      }),
    ]);
    expect(worker.exitCode, stderr).toBe(0);
  } finally {
    toolSocket?.destroy();
    worker.stdin.destroy();

    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill("SIGKILL");
    }

    await exited;
    worker.stdout.destroy();
    worker.stderr.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it("destroys open dynamic-tool sockets immediately when manager.close() runs", async () => {
  const manager = createDynamicToolBridgeManager({
    forwardDynamicToolCall: async () => ({
      ok: true,
      content: "",
      contentBlocks: [],
      images: [],
    }),
    resolveBridgeProcessArgsForMcpServer: () => [],
    resolveBridgeProcessEnvForMcpServer: () => [],
  });

  const servers = await manager.buildSessionMcpServers({
    threadId: "thr-close",
    cwd: process.cwd(),
    agent: { command: process.execPath, args: [] },
    envVars: {},
    permissionMode: "full",
    workspaceWriteRoots: [],
    modelSelection: undefined,
    launchReasoningLevel: undefined,
    nativeReasoning: undefined,
    parameterizedModelPicker: false,
    dynamicTools: [
      {
        name: "example",
        description: "Example tool",
        inputSchema: { type: "object" },
      },
    ],
  });

  const firstServer = servers[0];

  if (!firstServer || !("env" in firstServer)) {
    throw new Error("Expected stdio dynamic-tool MCP server config");
  }

  const portEnv = firstServer.env.find(
    (entry) => entry.name === "OMNYO_ACP_DYNAMIC_TOOL_PORT",
  );

  const port = Number(portEnv?.value);
  expect(Number.isInteger(port) && port > 0).toBe(true);

  const socket = createConnection({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await once(socket, "connect");

  try {
    await Promise.race([
      manager.close(),
      delay(2_000).then(() => {
        throw new Error("dynamicToolBridge.close() hung with an open socket");
      }),
    ]);
  } finally {
    socket.destroy();
  }
});

it("stops spawned agents and exits 0 on SIGTERM without closing stdin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-acp-sigterm-"));
  const readyFile = join(dir, "ready");
  const agentFile = join(dir, "agent.mjs");

  writeFileSync(
    agentFile,
    `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
setInterval(() => {}, 1000);
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    writeFileSync(process.env.READY_FILE, String(process.pid));
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1 } }) + "\\n");
  }
  if (message.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { sessionId: "sigterm-session" } }) + "\\n");
  }
});
`,
  );

  const worker = spawn(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      workerEntry,
      bridgeModule,
      "provider-acp-next",
      dir,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  let stdout = "";
  let stderr = "";
  worker.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  worker.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  const exited = new Promise<void>((resolve, reject) => {
    worker.once("exit", () => resolve());
    worker.once("error", reject);
  });

  try {
    worker.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "thread/start",
        params: {
          threadId: "sigterm-thread",
          cwd: dir,
          instructionMode: "append",
          options: {
            permissionMode: "full",
            permissionScope: "full",
            approvalReviewer: null,
            permissionEscalation: null,
            providerOptions: {
              acpLaunchSpec: {
                displayName: "SIGTERM fixture",
                command: process.execPath,
                args: [agentFile],
                env: { READY_FILE: readyFile },
              },
            },
          },
        },
      })}\n`,
    );

    await waitFor(() => stdout.includes('"id":1'));
    expect(stdout, stderr).not.toContain('"error"');
    await waitFor(() => existsSync(readyFile));
    const agentPid = Number(readFileSync(readyFile, "utf8").trim());
    expect(isPidAlive(agentPid)).toBe(true);

    worker.kill("SIGTERM");
    await waitFor(() => !isPidAlive(agentPid));
    await Promise.race([
      exited,
      delay(10_000).then(() => {
        throw new Error("Bridge did not exit on SIGTERM");
      }),
    ]);
    expect(worker.exitCode, stderr).toBe(0);
  } finally {
    worker.stdin.destroy();

    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill("SIGKILL");
    }

    await exited;
    worker.stdout.destroy();
    worker.stderr.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
