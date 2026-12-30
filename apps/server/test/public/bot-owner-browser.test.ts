import { threadQuestionInputSchema } from "@omnyo/domain";
import { executeAttentionCommand } from "../../src/services/interactions/thread-attention.js";
import { seedThread } from "../helpers/seed.js";
import { getAppSettings, setAppSettings } from "@omnyo/db";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { installProjectMemory } from "../helpers/bot-memory.js";
import { startTestServer } from "../helpers/test-app.js";

const modulePath = process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE;

const dist = process.env.OMNYO_FRONTEND_APP_DIST;

async function startOwnerServer() {
  if (!dist) throw new Error("Missing app build");

  const server = await startTestServer({
    staticDir: resolve(dist),
    botOwnerDialog: async () => true,
  });

  setAppSettings(server.db, {
    ...getAppSettings(server.db),
    onboardingCompletedAt: "2026-12-13T00:00:00.000Z",
  });
  server.pluginService.bindSdk({ baseUrl: server.baseUrl });

  return server;
}

async function launchBrowser() {
  if (!modulePath) throw new Error("Missing browser");
  const { chromium } = await import(modulePath);

  return chromium.launch({
    headless: true,
    chromiumSandbox: true,
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
}

it.skipIf(!modulePath || !dist)(
  "signs in, approves a second client, reloads and revokes in the compiled app",
  async () => {
    const server = await startOwnerServer();

    try {
      const installed = await server.pluginService.install(
        "builtin:automations",
        { kind: "root" },
      );

      expect(installed.status, installed.statusDetail ?? undefined).toBe(
        "running",
      );

      expect(installed.app.bundle?.compatible).toBe(true);
      await installProjectMemory(server);

      const reminder = await server.app.request(
        "/api/v1/plugins/automations/rpc/automations_create",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            projectId: "proj_personal",
            name: "Checklist",
            enabled: false,
            trigger: {
              triggerType: "schedule",
              cron: "0 * * * *",
              timezone: "UTC",
            },
            execution: {
              mode: "script",
              interpreter: "sh",
              script: "echo check",
            },
            origin: "human",
          }),
        },
      );

      expect(reminder.status).toBe(200);

      const browser = await launchBrowser();

      try {
        const ownerContext = await browser.newContext();
        const owner = await ownerContext.newPage();

        const phone = await browser.newPage({
          viewport: { width: 360, height: 800 },
        });

        const url = server.baseUrl + "/settings/bot-access";
        const nativeModule = resolve("../mobile/src/lib/sdk/bot-access.ts");
        const { verifyBotAccess } = await import(nativeModule);
        let checks = 0;
        await phone.exposeFunction("checkSession", async (id: string) => {
          checks++;

          return verifyBotAccess(
            async (input: string, init: RequestInit) => {
              const response = await phone.request.post(input, {
                headers: init.headers,
                data: init.body,
              });

              return new Response(await response.text(), {
                status: response.status(),
              });
            },
            server.baseUrl,
            id,
          );
        });
        await phone.addInitScript(() => {
          Object.assign(window, {
            omnyo: {
              native: {
                bridgeVersion: 3,
                platform: "ios",
                appVersion: "1.0",
                profileMode: "direct",
                secureContext: true,
                safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
                capabilities: ["bot-access"],
                post() {},
                subscribe() {
                  return () => {};
                },
                async request(kind: string, payload: { id: string }) {
                  if (kind !== "bot-access")
                    throw new Error("Unexpected bridge call");

                  return {
                    verified: await Reflect.get(
                      window,
                      "checkSession",
                    )(payload.id),
                  };
                },
              },
            },
          });
        });

        for (const page of [owner, phone]) {
          page.setDefaultTimeout(10000);

          await page.goto(url);
          await page.getByRole("button", { name: "Advanced" }).click();
          await page
            .getByLabel("Local access token")
            .fill(server.localAuthToken);
          await page
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await page.getByRole("button", { name: "Request access" }).click();

          if (page === owner)
            await owner.getByText("Trusted devices", { exact: true }).waitFor();
          else
            await phone
              .getByRole("button", { name: "Cancel request" })
              .waitFor();
        }

        await owner.reload();
        const allow = owner.getByRole("button", { name: /Allow iPhone/ });
        await allow.waitFor();

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await allow.click({ trial: true });
            expect(
              await allow.evaluate(
                (el: HTMLElement) =>
                  el.getBoundingClientRect().right <= window.innerWidth &&
                  el.scrollWidth <= el.clientWidth + 1,
              ),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await allow.click({ trial: true });
        await allow.press("Enter");
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        const confirmed = phone.getByText("Device confirmed.", { exact: true });
        await confirmed.waitFor();
        await phone.reload();
        await confirmed.waitFor();
        expect(checks).toBeGreaterThanOrEqual(2);
        await owner
          .getByRole("button", { name: /Revoke access for iPhone/ })
          .press("Enter");
        await owner
          .getByRole("button", { name: "Revoke access", exact: true })
          .last()
          .press("Enter");
        await owner
          .getByText("Device access revoked.", { exact: true })
          .waitFor();
        await phone.reload();
        const again = phone.getByRole("button", { name: "Request again" });
        await again.waitFor();
        await again.press("Enter");
        await phone
          .getByRole("button", { name: "Cancel request" })
          .press("Enter");
        await again.waitFor();
        await owner.emulateMedia({ forcedColors: "none" });

        const [inventory] = await Promise.all([
          owner.waitForResponse(
            "**/api/v1/plugins/automations/rpc/bot_profiles_list",
            { timeout: 30000 },
          ),
          owner.goto(server.baseUrl + "/plugins/automations/automations"),
        ]);

        expect(inventory.request().headers()["x-omnyo-app-surface"]).toBe(
          "web",
        );
        expect(inventory.status()).toBe(200);

        const starter = owner.getByRole("button", {
          name: "Review Reviewer",
          exact: true,
        });

        await starter.press("Enter");
        await owner.waitForURL(
          "**/plugins/automations/automations/new-bot/reviewer",
        );
        const save = owner.getByRole("button", { name: "Save inactive" });
        const handle = owner.getByRole("textbox", { name: /^Handle/ });
        await save.waitFor();

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await save.click({ trial: true });
            expect(
              await save.evaluate((element: HTMLElement) => {
                const form = element.closest("form")!;

                return (
                  form.scrollWidth <= form.clientWidth + 1 &&
                  element.getBoundingClientRect().right <= window.innerWidth
                );
              }),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await handle.fill("luna");
        await save.press("Enter");
        await owner
          .getByText(/reserved for the workspace coordinator/)
          .waitFor();
        expect(
          await handle.evaluate(
            (element: HTMLElement) => document.activeElement === element,
          ),
        ).toBe(true);
        const observer = await ownerContext.newPage();
        observer.setDefaultTimeout(10000);
        await observer.goto(
          server.baseUrl + "/plugins/automations/automations",
        );
        await observer
          .getByRole("button", { name: "Open Checklist in Automations" })
          .waitFor();
        await handle.fill("reviewer");
        await owner.getByRole("checkbox", { name: /Confirm/ }).press("Space");
        await save.press("Enter");
        await observer
          .getByRole("button", { name: "Reviewer · @reviewer" })
          .first()
          .waitFor();
        await observer
          .getByRole("button", { name: "Open Checklist in Automations" })
          .press("Enter");

        const scheduler = observer.getByRole("button", {
          name: "Bot schedule",
          exact: true,
        });

        await scheduler.waitFor();
        const jobUrl = observer.url();

        for (const width of [360, 710, 1280]) {
          await observer.setViewportSize({ width, height: 800 });
          await observer.goto(jobUrl);
          await scheduler.press("Enter");
          await observer
            .getByRole("button", { name: "Ask later", exact: true })
            .press("Enter");
          const question = observer.getByLabel("Question", { exact: true });
          await question.fill("What changed?");

          const review = observer.getByRole("button", {
            name: "Review schedule",
            exact: true,
          });

          await review.press("Enter");
          expect(
            await observer
              .getByLabel("Local date and time")
              .evaluate((el: HTMLElement) => el === document.activeElement),
          ).toBe(true);

          for (const colorScheme of ["dark", "light"]) {
            await observer.emulateMedia({ colorScheme });
            await review.click({ trial: true });
            expect(
              await review.evaluate((el: HTMLElement) => {
                const section = el.closest("section")!;

                return (
                  section.scrollWidth <= section.clientWidth + 1 &&
                  el.getBoundingClientRect().right <= window.innerWidth &&
                  (window.innerWidth > 360 ||
                    el.getBoundingClientRect().height >= 40)
                );
              }),
            ).toBe(true);
          }

          await question.press("Escape");
          expect(
            await scheduler.evaluate(
              (el: HTMLElement) => el === document.activeElement,
            ),
          ).toBe(true);
          await scheduler.press("Enter");
          expect(await question.inputValue()).toBe("What changed?");
        }

        await observer.emulateMedia({ forcedColors: "active" });
        await observer.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await observer
          .getByRole("button", { name: "Review schedule", exact: true })
          .click({ trial: true });
        await observer.close();
        await owner.getByText(/Inactive · Private/).waitFor();
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        await owner.setViewportSize({ width: 360, height: 800 });
        await owner.reload();
        await owner.getByText(/Inactive · Private/).waitFor();
        const access = owner.getByText("Access", { exact: true });
        await access.press("Enter");
        const operation = owner.getByLabel("Read operation");
        await operation.selectOption("memory.read");
        await owner
          .getByLabel("Project memory")
          .selectOption({ label: "review-checks" });
        await owner
          .getByLabel("Purpose", { exact: true })
          .fill("A".repeat(256));
        await owner
          .getByRole("button", { name: "Review request" })
          .press("Enter");
        const once = owner.getByRole("button", { name: "Allow once" });
        await once.waitFor();
        await owner
          .getByRole("heading", { name: /Step 3 of 3/ })
          .press("Escape");
        await owner
          .getByRole("button", { name: /Read Memory ·/ })
          .press("Enter");
        await once.waitFor();
        await owner.reload();
        await once.waitFor();

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await once.click({ trial: true });
            expect(
              await once.evaluate((el: HTMLElement) => {
                const section = el.closest("section")!;

                return (
                  section.scrollWidth <= section.clientWidth + 1 &&
                  el.getBoundingClientRect().right <= window.innerWidth &&
                  (window.innerWidth > 360 ||
                    el.getBoundingClientRect().height >= 40)
                );
              }),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await once.press("Enter");
        await owner.getByRole("button", { name: "Test read" }).press("Enter");
        await owner.getByText(/Read test passed/).waitFor();
        await owner
          .getByRole("button", { name: "Revoke", exact: true })
          .press("Enter");
        await owner.getByText(/Access revoked/).waitFor();
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        await owner.emulateMedia({ forcedColors: "none" });
        await owner
          .getByRole("button", { name: "Cancel", exact: true })
          .press("Enter");
        await owner.getByText(/Inactive · Private/).waitFor();
        await owner.setViewportSize({ width: 360, height: 800 });
        await owner.getByText("Attach an existing job").press("Enter");
        await owner
          .getByRole("button", { name: "Attach Checklist" })
          .press("Enter");
        await owner.getByRole("button", { name: "Attach job" }).press("Enter");
        await owner.getByRole("button", { name: "Detach Checklist" }).waitFor();
        await owner
          .getByRole("button", { name: "Manage all projects" })
          .press("Enter");
        await owner
          .getByRole("button", { name: "Enable", exact: true })
          .press("Enter");
        await owner.getByRole("heading", { name: "Enable?" }).press("Escape");
        expect(
          await owner
            .getByRole("button", { name: "Enable", exact: true })
            .evaluate(
              (element: HTMLElement) => document.activeElement === element,
            ),
        ).toBe(true);
        await owner
          .getByRole("button", { name: "Enable", exact: true })
          .press("Enter");
        await owner
          .getByRole("button", { name: "Enable", exact: true })
          .press("Enter");
        await owner.getByText(/Active · Private/).waitFor();
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  180000,
);

it.skipIf(!modulePath || !dist)(
  "reviews a Work summary privately, reloads one change and checks private suggestions in the compiled app",
  async () => {
    const server = await startOwnerServer();

    try {
      const browser = await launchBrowser();

      try {
        const ownerContext = await browser.newContext();
        const owner = await ownerContext.newPage();

        owner.setDefaultTimeout(15000);
        await owner.goto(server.baseUrl + "/settings/bot-access");
        await owner.getByRole("button", { name: "Advanced" }).click();
        await owner
          .getByLabel("Local access token")
          .fill(server.localAuthToken);
        await owner
          .getByRole("button", { name: "Continue", exact: true })
          .press("Enter");
        await owner
          .getByRole("button", { name: "Request access" })
          .press("Enter");
        await owner.getByText("Trusted devices", { exact: true }).waitFor();

        const bots = await server.pluginService.install("builtin:automations", {
          kind: "root",
        });

        expect(bots.status, bots.statusDetail ?? undefined).toBe("running");

        const tasks = await server.pluginService.install("builtin:tasks", {
          kind: "root",
        });

        expect(tasks.status, tasks.statusDetail ?? undefined).toBe("running");

        const project = await server.app.request(
          "/api/v1/plugins/tasks/rpc/createProject",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "Review",
              prefix: "REV",
              color: "blue",
              linkedAppProjectId: "proj_personal",
            }),
          },
        );

        expect(project.status).toBe(200);

        const workUrl = server.baseUrl + "/plugins/tasks/tasks/work/all";
        await owner.setViewportSize({ width: 360, height: 800 });
        await owner.goto(workUrl);
        const open = owner.getByRole("button", { name: "Review a summary" });
        await open.press("Enter");

        const dialog = owner
          .getByRole("dialog")
          .filter({ hasText: "Chats and attachments stay private." });

        const scope = dialog.getByLabel("Omnyo project");
        await scope.waitFor();

        if (await scope.isEnabled()) await scope.selectOption("proj_personal");
        await dialog
          .getByLabel("Work project")
          .selectOption({ label: "Review (REV)" });
        await dialog
          .getByLabel("Title", { exact: true })
          .fill("Review check results");
        await dialog
          .getByLabel("Reference for the team")
          .fill("Lint attempt 2");
        const compare = dialog.getByRole("button", { name: "Review changes" });
        await compare.press("Enter");
        const accept = dialog.getByRole("button", { name: "Create Work item" });
        await accept.waitFor();
        await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
        await dialog.waitFor({ state: "hidden" });
        await open.press("Enter");
        await compare.press("Enter");
        await accept.waitFor();

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await accept.click({ trial: true });
            expect(
              await dialog.evaluate(
                (el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1,
              ),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await accept.press("Enter");
        await dialog
          .getByRole("status")
          .filter({ hasText: /REV-1 · Item created/ })
          .waitFor();
        await dialog.getByRole("button", { name: "View REV-1" }).press("Enter");
        await owner.getByText("Shared changes", { exact: true }).waitFor();
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        await owner.emulateMedia({ forcedColors: "none" });
        await owner.reload();

        await owner.getByText("Shared changes", { exact: true }).press("Enter");
        await owner.getByText(/Reference · Lint attempt 2/).waitFor();
        await owner.goto(server.baseUrl + "/plugins/tasks/tasks/work/backlog");
        await owner
          .getByRole("button", { name: /^REV-1, Review check results/ })
          .first()
          .waitFor();
        expect(
          await owner.getByRole("button", { name: /^REV-2, / }).count(),
        ).toBe(0);

        await owner.goto(server.baseUrl + "/plugins/automations/automations");

        const button = (name: string) =>
          owner.getByRole("button", { name, exact: true });

        await button("Review Reviewer").press("Enter");
        await owner.getByRole("textbox", { name: /^Handle/ }).fill("reviewer");
        await owner.getByRole("checkbox", { name: /Confirm/ }).press("Space");
        await button("Save inactive").press("Enter");
        await button("Manage all projects").press("Enter");
        await button("Enable").press("Enter");
        await owner.getByRole("heading", { name: "Enable?" }).waitFor();
        await button("Enable").press("Enter");
        await owner.getByText(/Active · Private/).waitFor();
        await owner
          .getByRole("link", { name: "Private suggestions" })
          .press("Enter");
        await owner.waitForURL(
          "**/plugins/automations/automations/suggestions",
        );

        const projectPicker = owner.getByRole("combobox", {
          name: "Omnyo project",
        });

        await projectPicker.selectOption("proj_personal");
        await owner.waitForURL(
          "**/plugins/automations/automations/suggestions/proj_personal",
        );

        const empty = owner.getByText(
          "No suggestions from the sources checked.",
        );

        await empty.waitFor();
        await owner.getByText(/incomplete · GitHub\./).waitFor();

        const threadId = seedThread(server.deps, {
          projectId: "proj_personal",
        }).id;

        const prompt = "Check " + "long-path-".repeat(12);
        await executeAttentionCommand(
          server.deps,
          threadId,
          {
            action: "open",
            questions: [
              threadQuestionInputSchema.parse({
                prompt,
                mode: "optional",
                delegable: false,
              }),
            ],
          },
          { kind: "thread", threadId },
          { kind: "native", invokingThreadId: threadId },
        );
        const item = owner.getByRole("link", { name: prompt.trim() });
        await item.waitFor();
        expect(await item.getAttribute("href")).toBe(
          "/projects/proj_personal/threads/" + threadId,
        );

        const dismiss = owner.getByRole("button", {
          name: /^Dismiss this change/,
        });

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await dismiss.click({ trial: true });
            expect(
              await item.evaluate((el: HTMLElement) => {
                const box = el.closest("section")!;

                return (
                  box.scrollWidth <= box.clientWidth + 1 &&
                  el.getBoundingClientRect().right <= innerWidth &&
                  (innerWidth > 360 || el.getBoundingClientRect().height >= 40)
                );
              }),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        const disclosure = owner.getByText("How suggestions are ranked");
        await disclosure.press("Enter");
        await owner.getByText(/Requests come first/).waitFor();
        await disclosure.press("Escape");
        expect(
          await disclosure.evaluate(
            (el: HTMLElement) => document.activeElement === el,
          ),
        ).toBe(true);
        await dismiss.press("Enter");
        await owner.getByText("Change dismissed for 30 days.").waitFor();
        await empty.waitFor();
        await owner.reload();
        await empty.waitFor();
        expect(await item.count()).toBe(0);
        await owner.getByText("How suggestions are ranked").press("Enter");
        await owner.getByText(/1 dismissed/).waitFor();
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  180000,
);

it.skipIf(!modulePath || !dist)(
  "reviews private knowledge in the compiled app and preserves the inverse after reload",
  async () => {
    const server = await startOwnerServer();

    try {
      const bots = await server.pluginService.install("builtin:automations", {
        kind: "root",
      });

      expect(bots.status, bots.statusDetail ?? undefined).toBe("running");
      const browser = await launchBrowser();

      try {
        const owner = await browser.newPage();
        owner.setDefaultTimeout(10000);

        const button = (name: string) =>
          owner.getByRole("button", { name, exact: true });

        await owner.goto(server.baseUrl + "/settings/bot-access");
        await owner.getByRole("button", { name: "Advanced" }).click();
        await owner
          .getByLabel("Local access token")
          .fill(server.localAuthToken);
        await button("Continue").press("Enter");
        await button("Request access").press("Enter");
        await owner.getByText("Trusted devices", { exact: true }).waitFor();
        await owner.goto(server.baseUrl + "/plugins/automations/automations");
        await button("Review Reviewer").press("Enter");
        await owner.getByRole("checkbox", { name: /Confirm/ }).press("Space");
        await button("Save inactive").press("Enter");
        await button("Open private home").press("Enter");

        const open = async () => {
          await owner.getByRole("tab", { name: "Knowledge" }).press("Enter");
          await button("Open knowledge and history").press("Enter");
        };

        await open();
        await owner.getByText(/Memory is not installed/).waitFor();
        await installProjectMemory(server);
        await owner.reload();
        await open();
        await owner.getByText(/No eligible facts/).waitFor();

        const automatic = owner.getByRole("checkbox", {
          name: "Save automatically",
        });

        await automatic.waitFor();
        expect(await automatic.isChecked()).toBe(false);
        await automatic.press("Space");
        await owner.getByText(/Only verified private work/).waitFor();
        await owner.reload();
        await owner.getByText(/Only verified private work/).waitFor();
        expect(await automatic.isChecked()).toBe(true);

        const recall = owner.getByRole("checkbox", {
          name: "Recall relevant knowledge",
        });

        await recall.press("Space");
        await owner
          .getByRole("checkbox", {
            name: "Recall relevant knowledge",
            checked: false,
          })
          .waitFor();
        await owner.reload();
        await recall.waitFor();
        expect(await recall.isChecked()).toBe(false);
        expect(await automatic.isChecked()).toBe(true);
        const remember = button("Remember");

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });
          await owner.reload();
          await owner.getByText(/No eligible facts/).waitFor();
          await button(
            width === 360 ? "Remember a fact" : "Continue draft",
          ).press("Enter");

          for (const [name, text] of Object.entries({
            Subject: "Review",
            Property: "Tests",
            Summary: "Use pnpm",
            Value: "Check " + "long-path/".repeat(36),
            Reason: "Reviewed by owner",
          })) {
            const field = owner.getByRole("textbox", { name, exact: true });

            if (width === 360) await field.fill(text);
            else expect(await field.inputValue()).toBe(text);
          }

          await button("Review change").press("Enter");
          await remember.waitFor();

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await remember.click({ trial: true });

            const sizes = await remember.evaluate((el: HTMLElement) => {
              const section = el.closest("section")!;

              return {
                overflow: section.scrollWidth - section.clientWidth,
                edge: el.getBoundingClientRect().right - window.innerWidth,
                height: el.getBoundingClientRect().height,
              };
            });

            expect(
              sizes.overflow,
              width + " " + colorScheme,
            ).toBeLessThanOrEqual(1);
            expect(sizes.edge).toBeLessThanOrEqual(0);
            expect(sizes.height).toBeGreaterThanOrEqual(
              width === 360 ? 40 : 28,
            );
          }
        }

        await owner.reload();
        await button("Continue draft").press("Enter");
        expect(
          await owner.getByLabel("Subject", { exact: true }).inputValue(),
        ).toBe("Review");
        await button("Review change").press("Enter");
        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await remember.press("Escape");
        expect(
          await owner.getByLabel("Subject", { exact: true }).inputValue(),
        ).toBe("Review");
        await button("Review change").press("Enter");
        await remember.press("Enter");
        await owner.getByText("Learned · v1").waitFor();
        await button("Remember a fact").waitFor();
        await button("Undo").press("Enter");
        await button("Revert change").press("Enter");
        await owner.getByText("Knowledge updated · v2").waitFor();
        await owner.reload();
        await owner.getByText(/No eligible facts/).waitFor();
        await owner.getByRole("tab", { name: "Knowledge" }).press("ArrowRight");
        await button("History for Review · Tests v2").press("Enter");
        await button("Restore Review · Tests v2").press("Enter");
        await button("Restore").press("Enter");
        await owner.getByText("Knowledge updated · v3").waitFor();
        await owner.reload();
        await button("History for Review · Tests v3").waitFor();
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  90000,
);

it.skipIf(!modulePath || !dist)(
  "reviews a disabled profile by keyboard in the compiled app",
  async () => {
    const server = await startOwnerServer();

    try {
      const installed = await server.pluginService.install(
        "builtin:automations",
        { kind: "root" },
      );

      expect(installed.status, installed.statusDetail ?? undefined).toBe(
        "running",
      );
      const browser = await launchBrowser();

      try {
        const owner = await browser.newPage();
        owner.setDefaultTimeout(15000);

        const button = (name: string) =>
          owner.getByRole("button", { name, exact: true });

        await owner.goto(server.baseUrl + "/settings/bot-access");
        await owner.getByRole("button", { name: "Advanced" }).click();
        await owner
          .getByLabel("Local access token")
          .fill(server.localAuthToken);
        await button("Continue").press("Enter");
        await button("Request access").press("Enter");
        await owner.getByText("Trusted devices", { exact: true }).waitFor();
        await owner.goto(
          server.baseUrl + "/plugins/automations/automations/import",
        );
        await button("Import or export a profile").press("Enter");
        await owner
          .getByLabel("Destination project")
          .selectOption("proj_personal");
        await owner
          .getByLabel("Omnyo profile package or Markdown role")
          .setInputFiles({
            name: "role.md",
            mimeType: "text/markdown",
            buffer: Buffer.from("Group reports by symptom."),
          });
        await owner.getByText(/Selected version/).waitFor();
        await owner.getByLabel("Profile name", { exact: true }).fill("Reports");
        await owner
          .getByLabel("Handle without @", { exact: true })
          .fill("reports-web");
        await button("Review profile").press("Enter");

        const review = owner.getByRole("heading", {
          name: "Review disabled draft",
        });

        await review.waitFor();
        expect(
          await review.evaluate(
            (el: HTMLElement) => document.activeElement === el,
          ),
        ).toBe(true);
        const save = button("Save disabled draft");

        const checkReview = async (label: string) => {
          await owner.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );

          const state = {
            label,
            review: await review.count(),
            save: await save.count(),
            initial: await button("Import or export a profile").count(),
            minimized: await button("Resume profile review").count(),
            correctPage: owner.url().endsWith("/automations/import"),
          };

          expect(state, JSON.stringify(state)).toMatchObject({
            review: 1,
            save: 1,
            correctPage: true,
          });
        };

        await checkReview("initial");
        expect(
          await owner.evaluate(() =>
            [sessionStorage, localStorage].some((store) =>
              Object.values(store).some((value: string) =>
                value.includes("Group reports by symptom."),
              ),
            ),
          ),
        ).toBe(false);

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          await checkReview(String(width));

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await checkReview(width + " " + colorScheme);
            await save.click({ trial: true });
            expect(
              await save.evaluate((el: HTMLElement) => {
                const box = el.getBoundingClientRect();

                return (
                  box.left >= 0 &&
                  box.right <= window.innerWidth &&
                  el.scrollWidth <= el.clientWidth + 1
                );
              }),
            ).toBe(true);
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await review.press("Escape");
        await button("Resume profile review").press("Enter");
        await review.waitFor();
        await save.press("Enter");
        await owner
          .getByRole("heading", { name: "@reports-web saved · Disabled" })
          .waitFor();
        await owner
          .getByText(/No permissions, learning or schedules were enabled/)
          .waitFor();
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  180000,
);

it.skipIf(!modulePath || !dist)(
  "tries the starter catalog without project reads and saves one inactive role in the compiled app",
  async () => {
    const server = await startOwnerServer();

    try {
      const browser = await launchBrowser();

      try {
        const ownerContext = await browser.newContext();
        const owner = await ownerContext.newPage();

        owner.setDefaultTimeout(15000);
        await owner.goto(server.baseUrl + "/settings/bot-access");
        await owner.getByRole("button", { name: "Advanced" }).click();
        await owner
          .getByLabel("Local access token")
          .fill(server.localAuthToken);
        await owner
          .getByRole("button", { name: "Continue", exact: true })
          .press("Enter");
        await owner
          .getByRole("button", { name: "Request access" })
          .press("Enter");
        await owner.getByText("Trusted devices", { exact: true }).waitFor();

        const bots = await server.pluginService.install("builtin:automations", {
          kind: "root",
        });

        expect(bots.status, bots.statusDetail ?? undefined).toBe("running");

        const reads: string[] = [];
        owner.on("request", (request: { url(): string }) => {
          const path = new URL(request.url()).pathname;

          if (path.includes("/rpc/bot_recipe_")) reads.push(path);
        });

        await owner.goto(
          server.baseUrl + "/plugins/automations/automations/browse",
        );
        const catalog = owner.getByRole("region", { name: "Starter recipes" });
        const select = catalog.getByRole("combobox", { name: /^Starter\b/ });

        const button = (name: string) =>
          catalog.getByRole("button", { name, exact: true });

        const search = catalog.getByRole("searchbox");
        await catalog.waitFor();
        await select.waitFor();
        expect(await select.locator("option").count()).toBe(24);

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });

            for (let id = 116; id <= 139; id++) {
              await select.selectOption(String(id));

              if (id === 126 || id === 127) {
                await catalog.getByText(/source is unavailable/).waitFor();
                expect(await button("Try example").count()).toBe(0);
                expect(
                  await catalog
                    .getByRole("button", {
                      name: /Create bot|Use once|Use project data/,
                    })
                    .count(),
                ).toBe(0);
              } else {
                const example = button("Try example");

                const context =
                  "starter " + id + " @ " + width + " " + colorScheme;

                await example.click({ trial: true });
                expect(await select.inputValue(), context).toBe(String(id));
                await example.press("Enter");
                await catalog
                  .getByRole("heading", { name: "Example · local data" })
                  .waitFor()
                  .catch(async (error: unknown) => {
                    throw new Error(
                      context +
                        " " +
                        JSON.stringify(
                          await owner.evaluate(() => {
                            const el = document.querySelector(
                              '[aria-label="Starter recipes"]',
                            );

                            return {
                              catalog: !!el,
                              selected: el?.querySelector("select")?.value,
                              expanded: el
                                ?.querySelector("[aria-expanded]")
                                ?.getAttribute("aria-expanded"),
                              focus: document.activeElement?.tagName,
                              example: el?.textContent?.includes(
                                "Example · local data",
                              ),
                            };
                          }),
                        ),
                      { cause: error },
                    );
                  });
              }

              expect(
                await catalog.evaluate(
                  (el: HTMLElement) =>
                    el.scrollWidth <= el.clientWidth + 1 &&
                    el.getBoundingClientRect().right <= innerWidth + 1,
                ),
                "starter " + id + " @ " + width,
              ).toBe(true);
            }
          }
        }

        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await search.fill("missing sample");
        await catalog.getByText(/No matching starters/).waitFor();
        await search.press("Escape");
        expect(
          await search.evaluate(
            (el: HTMLElement) => el === document.activeElement,
          ),
        ).toBe(true);
        await button("Project brief").press("Enter");
        expect(await select.inputValue()).toBe("128");
        expect(reads).toEqual([]);
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        await owner
          .getByLabel("Project for starter")
          .selectOption("proj_personal");
        await button("Use project data").press("Enter");
        await catalog.getByText(/Enable an assignment/).waitFor();
        expect(reads).toEqual([
          "/api/v1/plugins/automations/rpc/bot_recipe_assignments",
        ]);

        await button("Create bot · Review disabled draft").press("Enter");
        await owner.getByText(/Starter 128 · Version 1/).waitFor();
        const save = owner.getByRole("button", { name: "Save inactive" });
        await save.press("Enter");
        await owner
          .getByText(/Confirm the project for this private assignment/)
          .waitFor();
        await owner.getByRole("checkbox", { name: /Confirm/ }).check();
        await save.press("Enter");
        await owner.getByText(/Created from starter 128/).waitFor();
        await owner.reload();
        await owner.getByText(/Created from starter 128/).waitFor();
        await owner.getByText(/Inactive · Private/).waitFor();
        expect(reads).toHaveLength(1);
      } finally {
        await browser.close();
      }
    } finally {
      await server.close();
    }
  },
  180000,
);

it.skipIf(!modulePath || !dist)(
  "reviews setup and recovers one uncertain reply with the SQLite connector fixture in the compiled app",
  async () => {
    const { createFakePluginHost } = await import("@omnyo/plugin-sdk/testing");

    const fixture = (name: string) =>
      new URL(
        "../../../../plugins/automations/src/" + name + ".ts",
        import.meta.url,
      ).pathname;

    type Host = ReturnType<typeof createFakePluginHost>;

    const { reviewedInbox } = await vi.importActual<{
      reviewedInbox(host: Host): Promise<{
        now: number;
        call(method: string, input: unknown): Promise<unknown>;
        live: { list(operation: string): unknown[] };
      }>;
    }>(fixture("connector-owner-fixture"));

    const { connectorFixture } = await vi.importActual<{
      connectorFixture(): {
        attach(api: Host["api"]): {
          seed(): string;
          read(id: string): Promise<unknown>;
          change(input: unknown): Promise<unknown>;
        };
        calls: unknown[];
        outcomes: unknown[];
        evidence(index: number, status: "delivered"): unknown;
      };
    }>(fixture("bot-connector-fixture"));

    const setupHost = createFakePluginHost({ pluginId: "automations" });
    const replyHost = createFakePluginHost({ pluginId: "automations" });
    const server = await startOwnerServer();

    try {
      const installed = await server.pluginService.install(
        "builtin:automations",
        { kind: "root" },
      );

      expect(installed.status, installed.statusDetail ?? undefined).toBe(
        "running",
      );
      const browser = await launchBrowser();

      try {
        const owner = await browser.newPage();
        owner.setDefaultTimeout(15000);

        const button = (name: string) =>
          owner.getByRole("button", { name, exact: true });

        const heading = (name: string) =>
          owner.getByRole("heading", { name, exact: true });

        await owner.goto(server.baseUrl + "/settings/bot-access");
        await owner.getByRole("button", { name: "Advanced" }).click();
        await owner
          .getByLabel("Local access token")
          .fill(server.localAuthToken);
        await button("Continue").press("Enter");
        await button("Request access").press("Enter");
        await owner.getByText("Trusted devices", { exact: true }).waitFor();
        const app = server.baseUrl + "/plugins/automations/automations/";
        const setup = await reviewedInbox(setupHost);
        const replies = connectorFixture();

        const service = replies.attach({
          ...replyHost.api,
          experimental_connectorReady: () => true,
        });

        const id = service.seed();

        type RequestRoute = {
          request(): { url(): string; postDataJSON(): { replyId?: string } };
          fulfill(response: { json: unknown }): Promise<void>;
        };

        await owner.route(
          /\/rpc\/(bot_access_(review|allow)|bot_connector_setup|bot_reply_(read|change))$/,
          async (route: RequestRoute) => {
            const request = route.request();
            const method = request.url().split("/").at(-1)!;
            const input = request.postDataJSON();

            const result =
              method === "bot_reply_read"
                ? await service.read(input.replyId!)
                : method === "bot_reply_change"
                  ? await service.change(input)
                  : await setup.call(method, input);

            await route.fulfill({ json: { ok: true, result } });
          },
        );
        await owner.goto(app + "access/web/install-a/1");
        await owner
          .getByText("Change source or resource", { exact: true })
          .press("Enter");
        expect(await owner.getByLabel(/Allowed sender IDs/).inputValue()).toBe(
          "U2",
        );
        await owner
          .getByText("Change source or resource", { exact: true })
          .press("Enter");
        const expiration = new Date(setup.now + 3600000);
        await owner
          .getByLabel("Access expires")
          .fill(
            new Date(
              expiration.valueOf() - expiration.getTimezoneOffset() * 60000,
            )
              .toISOString()
              .slice(0, 16),
          );
        await button("Allow for this rule").press("Enter");
        await button("Try local example").press("Enter");
        await owner.getByText(/No work started/).waitFor();
        expect(setup.live.list("slack.events.receive")).toHaveLength(0);
        await button("Enable new events").press("Enter");
        await button("Pause new events").press("Enter");
        await button("Enable new events").waitFor();
        expect(setup.live.list("slack.events.receive")).toHaveLength(0);
        await owner.goto(app + "replies/" + id);

        for (const width of [360, 710, 1280]) {
          await owner.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await owner.emulateMedia({ colorScheme });
            await button("Review draft").press("Enter");
            const title = heading("Approve this exact reply?");
            await title.waitFor();
            await owner.getByText(/Everyone in #releases/).waitFor();
            expect(
              await button("Approve for #releases").evaluate(
                (el: HTMLElement) => {
                  const box = el.getBoundingClientRect();

                  return (
                    box.left >= 0 &&
                    box.right <= innerWidth + 1 &&
                    el.scrollWidth <= el.clientWidth + 1
                  );
                },
              ),
            ).toBe(true);
            await title.press("Escape");
            await button("Review draft").waitFor();
          }
        }

        expect(replies.calls).toHaveLength(0);
        await owner.emulateMedia({ forcedColors: "active" });
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await button("Review draft").press("Enter");
        await button("Approve for #releases").press("Enter");
        await button("Send to #releases").waitFor();
        expect(replies.calls).toHaveLength(0);
        await button("Send to #releases").press("Enter");
        await button("Leave on hold").press("Enter");
        await heading("Delivery still on hold").waitFor();
        await owner.reload();
        await heading("Delivery unconfirmed").waitFor();
        expect(await button("Send to #releases").count()).toBe(0);
        expect(replies.calls).toHaveLength(1);
        replies.outcomes.push(replies.evidence(0, "delivered"));
        await button("Check receipt").press("Enter");
        await heading("Delivered once").waitFor();
        expect(replies.calls).toHaveLength(1);
      } finally {
        await browser.close();
      }
    } finally {
      await Promise.all([
        setupHost.harness.dispose(),
        replyHost.harness.dispose(),
        server.close(),
      ]);
    }
  },
  180000,
);
