import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReviewerSession, loadReviewerAccess } from "./reviewer.mjs";

const input = (text) => [{ type: "text", text }];

const source = fileURLToPath(new URL(".", import.meta.url));

export async function runReviewerTests() {
  const first = createReviewerSession();
  const second = createReviewerSession();

  const request = (session, method, path, body) =>
    session.request({
      method,
      path,
      body,
      query: new URLSearchParams(),
      serverUrl: "https://demo.invalid",
    });

  const created = request(first, "POST", "/api/v1/threads", {
    projectId: "proj_personal",
    input: input("Hello reviewer"),
  });

  assert.equal(created.status, 200);
  const threadId = created.body.id;
  assert.equal(created.body.projectId, "proj_personal");
  assert.equal(
    request(second, "GET", `/api/v1/threads/${threadId}`).status,
    404,
  );

  const rows = request(first, "GET", `/api/v1/threads/${threadId}/timeline`)
    .body.rows;

  assert.equal(rows.length, 2);
  assert.match(rows[1].text, /Simulated demo/);
  assert.equal(
    request(first, "POST", `/api/v1/threads/${threadId}/messages`, {
      input: [{ type: "localFile", path: "/etc/passwd" }],
    }).status,
    400,
  );
  assert.equal(
    request(first, "POST", "/api/v1/threads", {
      projectId: "other",
      input: input("No"),
    }).status,
    400,
  );
  assert.equal(
    request(first, "POST", `/api/v1/threads/${threadId}/terminals`, {
      command: "whoami",
    }).status,
    501,
  );
  assert.equal(
    request(first, "PATCH", `/api/v1/threads/${threadId}`, {
      title: "Renamed demo",
    }).body.title,
    "Renamed demo",
  );
  assert.equal(
    request(first, "POST", `/api/v1/threads/${threadId}/pin`).status,
    200,
  );
  assert.ok(request(first, "GET", `/api/v1/threads/${threadId}`).body.pinnedAt);
  assert.deepEqual(
    request(first, "POST", `/api/v1/threads/${threadId}/archive-all`).body
      .archivedThreadIds,
    [threadId],
  );
  assert.equal(
    request(first, "GET", "/api/v1/threads").body.some(
      (thread) => thread.id === threadId,
    ),
    false,
  );
  assert.equal(
    request(first, "POST", `/api/v1/threads/${threadId}/unarchive`).status,
    200,
  );

  const contract = request(first, "GET", "/api/v1/submissions/contract").body;

  const submission = {
    ...contract,
    submissionId: "sub_demo_replay",
    action: {
      kind: "thread-message",
      threadId,
      message: { input: input("A single accepted message") },
    },
    attachments: [],
  };

  assert.equal(
    request(first, "POST", "/api/v1/submissions", submission).body.replayed,
    false,
  );
  assert.equal(
    request(first, "POST", "/api/v1/submissions", submission).body.replayed,
    true,
  );
  assert.equal(
    request(first, "GET", `/api/v1/threads/${threadId}/timeline`).body.rows
      .length,
    4,
  );
  assert.equal(
    request(first, "POST", "/api/v1/submissions", {
      ...submission,
      action: {
        ...submission.action,
        message: { input: input("Changed content") },
      },
    }).status,
    409,
  );
  assert.equal(
    request(second, "POST", "/api/v1/submissions", submission).status,
    400,
  );

  const dir = await mkdtemp(join(tmpdir(), "omnyo-review-test-"));
  let server;
  let exited;

  try {
    for (const name of ["server.mjs", "fixtures.mjs", "reviewer.mjs"])
      await copyFile(join(source, name), join(dir, name));
    await mkdir(join(dir, "public"));
    await writeFile(join(dir, "public/index.html"), '<div id="root"></div>');
    await mkdir(join(dir, "public/demo-plugins/thread-list"), {
      recursive: true,
    });

    for (const name of ["app.js", "app.css", "app.meta.json"])
      await copyFile(
        join(source, "public/demo-plugins/thread-list", name),
        join(dir, "public/demo-plugins/thread-list", name),
      );
    const tokens = ["a".repeat(43), "b".repeat(43), "c".repeat(43)];
    const config = join(dir, "capabilities.json");
    await writeFile(
      config,
      JSON.stringify({
        capabilities: tokens.map((token, index) => ({
          sha256: createHash("sha256").update(token).digest("hex"),
          expiresAt: new Date(
            Date.now() + (index === 2 ? -60_000 : 60_000),
          ).toISOString(),
        })),
      }),
      { mode: 0o600 },
    );
    const missing = loadReviewerAccess(join(dir, "absent.json"));
    assert.equal(
      missing(
        { headers: {} },
        `/review/${tokens[0]}/api/v1/boot`,
        "https://demo.invalid",
      ),
      null,
    );
    const invalid = join(dir, "invalid.json");
    await writeFile(invalid, "{}");
    assert.throws(() => loadReviewerAccess(invalid), /Invalid reviewer/);
    server = spawn(
      process.execPath,
      [join(dir, "server.mjs"), "--review-capabilities", config],
      {
        env: { HOST: "127.0.0.1", PORT: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    exited = new Promise((resolve) => server.once("exit", resolve));

    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Reviewer test server did not start.")),
        5000,
      );

      exited.then(() => {
        clearTimeout(timer);
        reject(new Error("Reviewer test server exited."));
      });
      server.stdout.on("data", (chunk) => {
        const match = /listening on (\d+)/u.exec(String(chunk));

        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
    });

    const origin = `http://127.0.0.1:${port}`;

    const call = async (path, method = "GET", body, headers = {}) => {
      const response = await fetch(origin + path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

      return { response, body: await response.json() };
    };

    const prefix = `/review/${tokens[0]}`;
    assert.equal(
      (await call("/api/v1/threads", "POST", { input: input("anonymous") }))
        .response.status,
      501,
    );
    assert.equal(
      (await call(`/review/${"d".repeat(43)}/api/v1/boot`)).response.status,
      404,
    );
    assert.equal(
      (await call(`/review/${tokens[2]}/api/v1/boot`)).response.status,
      404,
    );
    assert.equal(
      (
        await call(`${prefix}/api/v1/boot`, "GET", undefined, {
          origin: "https://foreign.invalid",
        })
      ).response.status,
      404,
    );
    const boot = await call(`${prefix}/api/v1/boot`);
    assert.equal(boot.response.status, 200);
    assert.equal(boot.response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(
      boot.response.headers.get("x-robots-tag"),
      "noindex, nofollow",
    );
    assert.match(
      boot.response.headers.get("set-cookie"),
      /HttpOnly; SameSite=Strict/u,
    );
    assert.equal(
      (await call(`${prefix}/api/v1/system/execution-options`)).body
        .providers[0].displayName,
      "Simulated demo",
    );
    const cookie = boot.response.headers.get("set-cookie").split(";")[0];

    const throughCookie = await call(
      "/api/v1/threads",
      "POST",
      { projectId: "proj_personal", input: input("Cookie transport") },
      { cookie },
    );

    assert.equal(throughCookie.response.status, 200);
    assert.equal(
      (await call(`${prefix}/api/v1/threads/${throughCookie.body.id}`)).response
        .status,
      200,
    );
    assert.equal(
      (
        await call(
          `/review/${tokens[1]}/api/v1/threads/${throughCookie.body.id}`,
        )
      ).response.status,
      404,
    );
    assert.equal(
      (await call(`/api/v1/threads/${throughCookie.body.id}`)).response.status,
      404,
    );
    assert.equal(
      (
        await call(`${prefix}/api/v1/threads`, "POST", {
          input: input("x".repeat(20_000)),
        })
      ).response.status,
      400,
    );
    const socket = new WebSocket(`ws://127.0.0.1:${port}${prefix}/ws`);

    try {
      await new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve, { once: true });
        socket.addEventListener(
          "error",
          () => reject(new Error("Reviewer websocket failed.")),
          { once: true },
        );
      });

      const event = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("No reviewer change event.")),
          5000,
        );

        socket.addEventListener(
          "message",
          (message) => {
            clearTimeout(timer);
            resolve(JSON.parse(message.data));
          },
          { once: true },
        );
      });

      await call(
        `${prefix}/api/v1/threads/${throughCookie.body.id}/messages`,
        "POST",
        { input: input("Websocket update") },
      );
      assert.equal((await event).id, throughCookie.body.id);
    } finally {
      socket.close();
    }

    assert.equal(
      (await call("/api/v1/system/execution-options")).body.providers.length,
      0,
    );
  } finally {
    if (server) {
      server.kill("SIGTERM");
      await exited;
    }

    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runReviewerTests();
  console.log("PASS reviewer access, isolation, mutations, replay, and limits");
}
