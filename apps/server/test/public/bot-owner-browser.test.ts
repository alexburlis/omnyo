import { getAppSettings, setAppSettings } from "@omnyo/db";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { installProjectMemory } from "../helpers/bot-memory.js";
import { startTestServer } from "../helpers/test-app.js";

const modulePath = process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE;

const dist = process.env.OMNYO_FRONTEND_APP_DIST;

it.skipIf(!modulePath || !dist)(
  "signs in, approves a second client, reloads and revokes in the compiled app",
  async () => {
    if (!modulePath || !dist) throw new Error("Missing browser or app build");
    const { chromium } = await import(modulePath);

    const server = await startTestServer({
      staticDir: resolve(dist),
      botOwnerDialog: async () => true,
    });

    try {
      setAppSettings(server.db, {
        ...getAppSettings(server.db),
        onboardingCompletedAt: "2026-12-13T00:00:00.000Z",
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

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

      const browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        executablePath:
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      });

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
        await observer.close();
        await owner.getByText(/Inactive · Private/).waitFor();
        await owner.evaluate(() => {
          document.documentElement.style.zoom = "";
        });
        await owner.reload();
        await owner.getByText(/Inactive · Private/).waitFor();
        await owner.setViewportSize({ width: 360, height: 800 });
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
