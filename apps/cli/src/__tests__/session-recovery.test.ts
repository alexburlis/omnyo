import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  INBOX_CALLER_THREAD_HEADER,
  MACHINE_ACCESS_REQUEST_HEADER,
} from "@omnyo/domain";
import { makeThread, makeHost } from "./helpers/command-output-fixtures.js";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bindCliSession, readCliSession } from "@omnyo/config/cli";
import { recoverCliSession } from "../session-recovery.js";

const home = () => {
  const root = mkdtempSync(join(tmpdir(), "session-"));
  dirs.push(root);

  return root;
};

const dirs: string[] = [];

afterEach(() => {
  for (const root of dirs.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const context = {
  threadId: "thr_current",
  projectId: "proj_origin",
  environmentId: "env_worker",
  serverUrl: "http://127.0.0.1:39100",
};

const active = {
  ...context,
  id: context.threadId,
  status: "active",
  archivedAt: null,
  deletedAt: null,
};

it("recovers only the live assignment from outside the workspace and expires on release", async () => {
  const root = home();
  const session = bindCliSession(context, root);
  const binding = readCliSession(session.key, root);
  const env = {};
  await recoverCliSession(binding, env, async () => active);
  expect(env).toEqual({
    OMNYO_PROJECT_ID: context.projectId,
    OMNYO_THREAD_ID: context.threadId,
    OMNYO_ENVIRONMENT_ID: context.environmentId,
    OMNYO_SERVER_URL: context.serverUrl,
  });
  session.release();
  expect(() => readCliSession(session.key, root)).toThrow();
  expect(() => readCliSession("../bad", root)).toThrow();
  expect(() =>
    bindCliSession({ ...context, serverUrl: "https://example.com" }, root),
  ).toThrow();
});

it("refuses conflicting, scoped and stale bindings without touching the caller", async () => {
  const binding = { ...context, pid: process.pid };
  const check = vi.fn(async () => active);

  for (const env of [
    { OMNYO_RUN_TOKEN: "synthetic" },
    { OMNYO_THREAD_ID: "other" },
    { OMNYO_SERVER_HEADERS: "{}" },
  ]) {
    await expect(recoverCliSession(binding, env, check)).rejects.toThrow(
      "replace",
    );
  }

  expect(check).not.toHaveBeenCalled();

  for (const delta of [
    { status: "idle" },
    { projectId: "changed" },
    { environmentId: "moved" },
    { archivedAt: 1 },
    { id: "another" },
  ]) {
    const env = {};
    await expect(
      recoverCliSession(binding, env, async () => ({ ...active, ...delta })),
    ).rejects.toThrow("no longer active");
    expect(env).toEqual({});
  }
});

it("recovers status through the CLI entry point with no inherited Omnyo variables", async () => {
  const root = home();

  const thread = makeThread({
    id: context.threadId,
    projectId: context.projectId,
    environmentId: context.environmentId,
    providerId: "codex",
    status: "active",
  });

  const starts: unknown[] = [];

  const source = {
    id: "folder",
    type: "local_path",
    path: "/project",
    hostId: "origin",
  };

  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    res.setHeader("Content-Type", "application/json");

    if (req.url === "/api/v1/threads/" + thread.id)
      res.end(JSON.stringify(thread));
    else if (req.url === "/api/v1/projects/" + thread.projectId)
      res.end(
        JSON.stringify({
          id: thread.projectId,
          name: "Origin",
          sources: [source],
        }),
      );
    else if (path === "/api/v1/hosts")
      res.end(
        JSON.stringify([
          makeHost({
            id: source.hostId,
            name: "Origin",
            executionEnabled: true,
          }),
        ]),
      );
    else if (path === "/api/v1/terminals") {
      let body = "";

      for await (const chunk of req) body += chunk;
      starts.push({
        body: JSON.parse(body),
        caller: req.headers[INBOX_CALLER_THREAD_HEADER],
        request: req.headers[MACHINE_ACCESS_REQUEST_HEADER],
      });
      res.end(JSON.stringify({ id: "term" }));
    } else if (path === "/api/v1/terminals/term/output") {
      res.end(
        JSON.stringify({
          status: "exited",
          exitCode: 0,
          nextSeq: 0,
          chunks: [],
        }),
      );
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const address = server.address();

    if (!address || typeof address === "string")
      throw new Error("Missing session fixture port");

    const session = bindCliSession(
      { ...context, serverUrl: "http://127.0.0.1:" + address.port },
      root,
    );

    try {
      const run = (...command: string[]) =>
        promisify(execFile)(
          process.execPath,
          [
            "--conditions=source",
            "--import",
            "tsx",
            "src/index.ts",
            "--session",
            session.key,
            ...command,
          ],
          {
            cwd: fileURLToPath(new URL("../../", import.meta.url)),
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              HOME: root,
              USERPROFILE: root,
            },
            timeout: 15000,
            windowsHide: true,
          },
        );

      const { stdout } = await run("status", "--json");
      expect(JSON.parse(stdout)).toMatchObject({
        project: { id: thread.projectId },
        thread: { id: thread.id, status: "active" },
      });
      await run(
        "run",
        "--no-request-access",
        "--machine",
        source.hostId,
        "--source",
        source.id,
        "--",
        "pwd",
      );
      expect(starts).toEqual([
        {
          caller: thread.id,
          request: undefined,
          body: expect.objectContaining({
            target: {
              kind: "host_path",
              hostId: source.hostId,
              cwd: source.path,
            },
            start: { mode: "argv", argv: ["pwd"] },
          }),
        },
      ]);
    } finally {
      session.release();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 20000);
