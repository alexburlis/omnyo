import { spawn } from "node:child_process";
import { rotateLocalAuthToken } from "@omnyo/config/local-auth";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getAppSettings, setAppSettings } from "@omnyo/db";
import { it, expect } from "vitest";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";
import {
  seedThreadFixture,
  seedThreadRuntimeState,
  seedPrimaryHost,
} from "../helpers/seed.js";

const modulePath = process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE;

const dist = process.env.OMNYO_FRONTEND_APP_DIST;

const cli = process.env.OMNYO_FRONTEND_CLI_ENTRY;

function decide(
  origin: string,
  dataDir: string,
  label: string,
  allow: boolean,
) {
  if (!cli || !/^[A-F0-9]{8}$/u.test(label))
    throw new Error("Missing CLI or comparison label");

  return new Promise<void>((complete, fail) => {
    const child = spawn(
      "/bin/zsh",
      [
        "-fc",
        'exec /usr/bin/script -q /dev/null "$@" < <(cat)',
        "omnyo-test",
        process.execPath,
        cli,
        "auth",
        "approve",
      ],
      {
        cwd: dataDir,
        env: {
          PATH: process.env.PATH,
          HOME: dataDir,
          OMNYO_DATA_DIR: dataDir,
          OMNYO_SERVER_URL: origin,
          TERM: "dumb",
        },
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      },
    );

    let text = "",
      answered = false;

    const timer = setTimeout(() => {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
      fail(new Error("Approval did not finish in the test terminal"));
    }, 15000);

    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.stderr.on("data", (bytes: Buffer) => {
      text += bytes.toString("utf8");
    });
    child.stdout.on("data", (bytes: Buffer) => {
      text += bytes.toString("utf8");

      if (!answered && text.includes("[y/N]") && text.includes(label)) {
        answered = true;
        child.stdin.write(allow ? "y\n" : "\n");
      }
    });
    child.once("exit", () => child.stdin.end());
    child.on("close", (code) => {
      clearTimeout(timer);

      if (
        code === 0 &&
        answered &&
        text.includes(allow ? "Approved." : "Declined.") &&
        !text.includes("omnyolt_")
      )
        complete();
      else
        fail(
          new Error(
            answered
              ? "CLI did not confirm the decision"
              : "CLI did not reach confirmation (" +
                  code +
                  "). " +
                  ([
                    "No waiting browsers",
                    "Could not verify",
                    "Start the local coordinator",
                    "interactive Terminal",
                    "unknown command",
                    "script:",
                    "Cannot find module",
                    "Cannot find package",
                    "Error:",
                    "[y/N]",
                  ].find((value) => text.includes(value)) ??
                    "No known diagnostic."),
          ),
        );
    });
  });
}

it.skipIf(!modulePath || !dist || !cli || process.platform !== "darwin")(
  "opens an existing local coordinator with the terminal, remembers either host and survives a restart",
  async () => {
    if (!modulePath || !dist)
      throw new Error("Missing compiled app or browser");
    const { chromium } = await import(modulePath);
    const dataDir = await mkdtemp(join(tmpdir(), "omnyo-browser-fixture-"));

    const start = async (port: number) => {
      const server = await startTestServer({
        staticDir: resolve(dist),
        persistentFixture: { dataDir, port },
        databaseSource: join(dataDir, "coordinator.sqlite"),
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      setAppSettings(server.db, {
        ...getAppSettings(server.db),
        onboardingCompletedAt: new Date().toISOString(),
      });

      return server;
    };

    let server: RunningTestServer | undefined;

    try {
      server = await start(0);
      const origin = server.baseUrl;
      const alias = origin.replace("127.0.0.1", "localhost");
      const title = "Standalone approval test chat";

      const { thread, host, project, environment } = seedThreadFixture(server, {
        thread: { title },
      });

      seedPrimaryHost(server.deps, host.id);
      const message = "Standalone approval test message";
      seedThreadRuntimeState(server.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "fixture-provider",
        inputText: message,
      });

      const path = "/projects/" + project.id + "/threads/" + thread.id;

      const browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        executablePath:
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      });

      try {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        page.setDefaultTimeout(20000);

        let requests = 0,
          sockets = 0;

        page.on("request", (req: { url(): string }) => {
          if (req.url().endsWith("/browser/v1/start")) requests++;
        });
        page.on(
          "websocket",
          (socket: { on(event: string, callback: () => void): void }) =>
            socket.on("framereceived", () => {
              sockets++;
            }),
        );

        const local = page.getByRole("button", {
          name: "Continue on this Mac",
        });

        const events: string[] = [];
        page.on("pageerror", (e: Error) => events.push(e.name));
        page.on("response", (response: { url(): string; status(): number }) => {
          const { pathname } = new URL(response.url());

          if (
            /\/(?:config|finish|boot|session|choose|visit)$/u.test(pathname) ||
            response.status() >= 400
          )
            events.push(
              pathname.split("/").at(-1)?.slice(0, 20) +
                " " +
                response.status(),
            );
        });

        const waitForChat = async (expected: string, tab = page) => {
          try {
            await tab
              .getByText(message, { exact: true })
              .filter({ visible: true })
              .first()
              .waitFor({ timeout: 15000 });
          } catch {
            const ui = await tab.evaluate(() => ({
              title: document.title.slice(0, 55),
              content: document.body.innerText
                .replace(/https?:\S+|[\w-]{25,}/gu, "…")
                .slice(0, 175),
              locked: !!document.querySelector("[data-local-unlock]"),
            }));

            throw new Error(
              JSON.stringify({ ui, events: events.slice(-10), sockets }),
            );
          }

          expect(tab.url()).toBe(expected + path);
          expect(
            (
              await tab.request.get(expected + "/api/v1/system/config")
            ).status(),
          ).toBe(200);
          expect(await tab.locator("[data-local-unlock]").count()).toBe(0);
        };

        await page.goto(alias + path);
        await local.waitFor();
        expect(page.url()).toBe(origin + path);
        expect(requests).toBe(0);
        expect(
          await page
            .getByRole("button", { name: "Sign in with Omnyo Connect" })
            .isVisible(),
        ).toBe(true);
        expect(await page.locator('input[type="password"]').count()).toBe(0);
        expect(sockets).toBe(0);
        expect(
          (await page.request.get(origin + "/api/v1/system/config")).status(),
        ).toBe(401);

        const decideHere = async (allow: boolean) => {
          const listening = page.waitForRequest((req: { url(): string }) =>
            req.url().endsWith("/browser/v1/finish"),
          );

          await local.click();
          await listening;
          const label = await page.locator("[data-approval-label]").innerText();
          await decide(origin, dataDir, label, allow);
        };

        await decideHere(false);
        await page.getByText(/Access was declined/).waitFor();
        expect(
          (await page.request.get(origin + "/api/v1/system/config")).status(),
        ).toBe(401);
        await decideHere(true);
        await waitForChat(origin);
        await expect.poll(() => sockets).toBeGreaterThan(0);
        expect(
          await page.evaluate(
            () =>
              new Promise<boolean>((resolve) => {
                const socket = new WebSocket("/ws");

                const timer = setTimeout(() => {
                  socket.close();
                  resolve(false);
                }, 5000);

                socket.onopen = () =>
                  socket.send(JSON.stringify({ type: "ping" }));
                socket.onmessage = (event) => {
                  if (JSON.parse(String(event.data)).type === "pong") {
                    clearTimeout(timer);
                    socket.close();
                    resolve(true);
                  }
                };
              }),
          ),
        ).toBe(true);
        await page.goto(alias + path);
        await waitForChat(origin);

        const identity = async () => {
          const result = await ctx.request.get(
            origin + "/api/v1/boot?parts=systemConfig",
          );

          expect(result.status()).toBe(200);
          const boot = (await result.json()) as { serverIdentity: string };
          expect(boot.serverIdentity).toMatch(/^[a-f0-9]{64}$/u);

          return boot.serverIdentity;
        };

        const before = await identity();
        const different = await startTestServer();

        try {
          expect(
            (
              await ctx.request.get(different.baseUrl + "/api/v1/system/config")
            ).status(),
          ).toBe(401);
        } finally {
          await different.close();
        }

        await page.close();
        const port = Number(new URL(origin).port);
        await server.close();
        server = undefined;
        server = await start(port);
        const after = await ctx.newPage();
        after.setDefaultTimeout(20000);
        await after.goto(origin + path);
        await waitForChat(origin, after);
        expect(
          (await after.request.get(origin + "/api/v1/system/config")).status(),
        ).toBe(200);
        expect(requests).toBe(2);
        expect(await identity()).toBe(before);
        await after.close();

        const legacy = await browser.newContext();

        const signedIn = await legacy.request.post(
          alias + "/_omnyo/auth/local",
          {
            headers: { origin: alias },
            data: { token: server.localAuthToken },
          },
        );

        expect(signedIn.status()).toBe(200);
        const other = await legacy.newPage();
        await other.goto(origin + path);
        await waitForChat(alias, other);
        await legacy.close();

        const saved = await browser.newContext();
        await saved.addInitScript(() =>
          localStorage.setItem("omnyo.promptbox.contents.saved", "saved draft"),
        );
        const draft = await saved.newPage();
        await draft.goto(alias + path);
        await draft
          .getByRole("button", { name: "Continue on this Mac" })
          .waitFor({ timeout: 15000 });
        expect(draft.url()).toBe(alias + path);
        expect(
          await draft.evaluate(() =>
            localStorage.getItem("omnyo.promptbox.contents.saved"),
          ),
        ).toBe("saved draft");
        await draft
          .getByRole("button", { name: "Continue on this Mac" })
          .click();
        await draft.getByRole("button", { name: "Cancel" }).click();
        expect(
          (await draft.request.get(alias + "/api/v1/system/config")).status(),
        ).toBe(401);
        await saved.close();
        await server.close();
        server = undefined;
        await rotateLocalAuthToken({ dataDir });
        server = await start(port);
        const rotated = await ctx.newPage();
        await rotated.goto(origin + path);
        await rotated
          .getByRole("button", { name: "Continue on this Mac" })
          .waitFor({ timeout: 15000 });
        expect(
          (await ctx.request.get(origin + "/api/v1/system/config")).status(),
        ).toBe(401);
      } finally {
        await browser.close();
      }
    } finally {
      await server?.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  120000,
);
