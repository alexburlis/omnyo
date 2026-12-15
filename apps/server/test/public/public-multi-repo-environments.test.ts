import { resolve } from "node:path";
import {
  createPrivatePlacement,
  type PlacementIntent,
} from "../../src/services/environments/bot-placement.js";
import { describe, expect, it } from "vitest";
import {
  getEnvironment,
  getAppSettings,
  setAppSettings,
  environmentRepoMembers,
  environments,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import type {
  RepositoryAction,
  RepositoryDraft,
  RepositoryReport,
} from "@omnyo/server-contract";
import type {
  RepositoryRequest,
  RepositoryResult,
} from "@omnyo/plugin-sdk/environment-provider";
import { getEnvironmentProvider } from "../../src/services/plugins/plugin-extension-bridge.js";
import {
  resolveProjectWorkspaceTarget,
  resolveProjectCommandWorkspace,
} from "../../src/services/projects/project-workspace.js";
import { resolveThreadEnvironmentPlacement } from "../../src/services/threads/thread-environment-placement.js";
import {
  registerHostRpcResponder,
  registerProviderHostRpcResponder,
} from "../helpers/host-rpc.js";
import { installFakeGitWorktreeProvider } from "../helpers/environment-provider.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";

function fixture(h: TestAppHarness) {
  const { host, session } = seedHostSession(h.deps, { id: "host-three-repos" });
  const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

  const env = seedEnvironment(h.deps, {
    hostId: host.id,
    projectId: project.id,
  });

  const members: RepositoryDraft[] = ["API", "Client", "Docs"].map((label) => ({
    label,
    source: "/src/" + label,
    remote: "local",
    base: "main",
    branch: label === "Docs" ? "main" : "feature",
    ownership: label === "Docs" ? "adopt" : "create",
  }));

  const calls: RepositoryRequest[] = [];
  let clientFailed = false;
  const state = { pin: "1".repeat(40), loseReceipt: false, dirty: false };
  installFakeGitWorktreeProvider();
  getEnvironmentProvider("git-worktree")!.provider.experimental_repository =
    async ({ hostId, request: q }): Promise<RepositoryResult> => {
      expect(hostId).toBe(host.id);
      calls.push(q);

      if (q.kind === "preview")
        return {
          kind: "preview",
          members: q.members.map((m) => ({
            ...m,
            pin: state.pin,
            path: m.ownership === "adopt" ? m.source : "/work/" + m.label,
            sourceIdentity: "a".repeat(64),
          })),
        };

      if (q.kind === "prepare") {
        if (q.member.label === "Client" && !clientFailed) {
          clientFailed = true;

          return { kind: "failed", message: "Source unavailable" };
        }

        return { kind: "ready", receipt: "c".repeat(64) };
      }

      if (state.loseReceipt)
        return { kind: "uncertain", message: "Missing proof" };

      if (q.kind === "remove") return { kind: "removed" };

      return {
        kind: "inspected",
        dirty: state.dirty,
        head: state.pin,
        branch: q.member.branch,
        ahead: 1,
        behind: 0,
      };
    };

  const request = (action: RepositoryAction) =>
    h.app.request("/api/v1/environments/" + env.id + "/repositories", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(action),
    });

  const send = async (a: RepositoryAction) => {
    const response = await request(a);
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);

    return body as RepositoryReport;
  };

  async function reserve() {
    const review = await send({ action: "preview", members });
    expect(review.token).toBeTruthy();

    return send({ action: "reserve", members, token: review.token! });
  }

  return {
    members,
    state,
    request,
    send,
    reserve,
    env,
    project,
    calls,
    session,
  };
}

describe("repository groups", () => {
  it("keeps a private bot workspace out of member selection before contacting the host", async () => {
    await withTestHarness(async (h) => {
      const { request, calls, members, env, project, session } = fixture(h);
      let removed = false;

      const placement = createPrivatePlacement(h.db, {
        verify: () => true,
        protectedEmpty: async () => ({
          path: "/src/API",
          identity: "dev-inode",
        }),
        retireProtectedEmpty: async () => ({ removed }),
      });

      const intent: PlacementIntent = {
        threadId: null,
        ownerId: project.ownerUserId,
        need: "empty",
        revision: "r1",
        key: {
          projectId: project.id,
          hostId: env.hostId,
          generation: 1,
          workspaceId: "workspace",
          assignmentId: "assignment",
          audience: "owner",
          operationId: crypto.randomUUID(),
        },
      };

      const privateRoot = await placement.place(intent);

      if (privateRoot.kind !== "empty")
        throw new Error("Missing private workspace");
      const id = privateRoot.environmentId;

      const denied = await h.app.request(
        "/api/v1/environments/" + id + "/repositories",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "list" }),
        },
      );

      expect(denied.status).toBe(404);

      for (const source of [
        "/src/API",
        "/src/API/nested",
        "/src",
        "/src/api",
        "/private" + session.dataDir + "/private-empty/retained",
      ]) {
        const response = await request({
          action: "preview",
          members: members.map((m) =>
            m.label === "API" ? { ...m, source } : m,
          ),
        });

        expect({ status: response.status, calls: calls.length }).toEqual({
          status: 409,
          calls: 0,
        });
      }

      await expect(placement.retire(intent)).rejects.toThrow("retained");
      expect((await request({ action: "preview", members })).status).toBe(409);
      expect(calls).toHaveLength(0);

      removed = true;
      await placement.retire(intent);
      expect((await request({ action: "preview", members })).status).toBe(200);
      expect(calls).toHaveLength(1);
    });
  });

  it("rejects a repository managed by a different project before contacting the host", async () => {
    await withTestHarness(async (h) => {
      const { request, calls, members, env } = fixture(h);

      const other = seedProjectWithSource(h.deps, {
        hostId: env.hostId,
        path: "/tmp/other-project",
      });

      seedEnvironment(h.deps, {
        projectId: other.project.id,
        hostId: env.hostId,
        path: "/src/API",
        providerOwnsPath: true,
        environmentProviderId: "git-worktree",
      });
      expect((await request({ action: "preview", members })).status).toBe(409);
      expect(calls).toEqual([]);
    });
  });
  it("keeps a repository group available for management and requires a member for workspace access", async () => {
    await withTestHarness(async (h) => {
      const { reserve, send, project, env, session } = fixture(h);

      const thread = seedThread(h.deps, {
        projectId: project.id,
        environmentId: env.id,
      });

      const rpc = registerHostRpcResponder(h, {
        hostId: env.hostId,
        sessionId: session.id,
        handle({ command }) {
          if (command.type !== "host.list_paths")
            throw new Error(`Unexpected workspace request ${command.type}`);

          return { ok: true, result: { paths: [], truncated: false } };
        },
      });

      const root = `/api/v1/environments/${env.id}`;
      const paths = "/paths?includeFiles=true&includeDirectories=true";

      expect((await h.app.request(root + paths)).status).toBe(200);
      expect(rpc.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({ type: "host.list_paths", path: env.path }),
      ]);
      rpc.requests.length = 0;

      const initial = await reserve();

      for (const member of initial.members)
        await send({
          action: "prepare",
          id: member.id,
          revision: member.revision,
        });
      const report = await send({ action: "list" });
      expect(report.ready).toBe(false);
      expect(
        report.members.find((member) => member.label === "Client")?.state,
      ).toBe("failed");
      const api = report.members.find((member) => member.label === "API")!;
      const wrongRoot = { projectId: project.id, environmentId: env.id };

      await expect(
        resolveThreadEnvironmentPlacement(h.deps, {
          projectId: project.id,
          requestedEnvironment: { type: "reuse", environmentId: env.id },
        }),
      ).rejects.toThrow(/select an individual repository/iu);
      expect(() => resolveProjectWorkspaceTarget(h.deps, wrongRoot)).toThrow(
        /select an individual repository/iu,
      );
      expect(() => resolveProjectCommandWorkspace(h.deps, wrongRoot)).toThrow(
        /select an individual repository/iu,
      );

      const denied = await Promise.all([
        ...[
          paths,
          "/files/example.txt",
          "/diff/file?path=example.txt&target=uncommitted&side=new",
        ].map((suffix) => h.app.request(root + suffix)),
        h.app.request(`/api/v1/threads/${thread.id}/send`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "start",
            input: [{ type: "text", text: "Check changes", mentions: [] }],
          }),
        }),
      ]);

      for (const response of denied) {
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          code: "invalid_request",
          message:
            "Select an individual repository before using this workspace.",
        });
      }

      expect(rpc.requests).toEqual([]);

      expect(
        (await h.app.request(`/api/v1/environments/${api.checkoutId}` + paths))
          .status,
      ).toBe(200);
      expect(rpc.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({ type: "host.list_paths", path: api.path }),
      ]);
    });
  });

  it("holds the set while Client fails, inspects two roots and retries only Client", async () => {
    await withTestHarness(async (h) => {
      const { reserve, send, request, project, calls, env, state } = fixture(h);
      const initial = await reserve();
      expect(initial.ready).toBe(false);

      for (const m of initial.members)
        await send({ action: "prepare", id: m.id, revision: m.revision });
      const report = await send({ action: "list" });
      expect(report.ready).toBe(false);

      const lookup = (label: string) =>
        report.members.find((m) => m.label === label)!;

      const client = lookup("Client"),
        api = lookup("API"),
        docs = lookup("Docs");

      expect(client.state).toBe("failed");

      const loc = {
        projectId: project.id,
        requestedEnvironment: {
          type: "reuse" as const,
          environmentId: api.checkoutId!,
        },
      };

      await expect(
        resolveThreadEnvironmentPlacement(h.deps, loc),
      ).rejects.toThrow(/inspection/iu);

      for (const m of [api, docs]) {
        const args = { projectId: project.id, environmentId: m.checkoutId! };
        expect(resolveProjectWorkspaceTarget(h.deps, args).path).toBe(m.path);
        expect(resolveProjectCommandWorkspace(h.deps, args).cwd).toBe(m.path);
      }

      expect(api.path).not.toBe(docs.path);

      const attempt = {
        action: "retry" as const,
        id: client.id,
        revision: client.revision,
      };

      const result = await Promise.all([request(attempt), request(attempt)]);
      expect(result.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await send({ action: "list" })).ready).toBe(true);
      expect(
        calls
          .flatMap((q) => (q.kind === "prepare" ? [q.member.label] : []))
          .sort(),
      ).toEqual(["API", "Client", "Client", "Docs"]);
      expect(
        (await resolveThreadEnvironmentPlacement(h.deps, loc)).environmentId,
      ).toBe(api.checkoutId);

      const moveDocs = (path: string) =>
        h.db
          .update(environments)
          .set({ path })
          .where(eq(environments.id, docs.checkoutId!))
          .run();

      moveDocs("/src/moved");
      expect((await send({ action: "list" })).ready).toBe(false);
      await expect(
        resolveThreadEnvironmentPlacement(h.deps, loc),
      ).rejects.toThrow(/inspection/iu);
      expect(() =>
        resolveProjectWorkspaceTarget(h.deps, {
          projectId: project.id,
          environmentId: docs.checkoutId!,
        }),
      ).toThrow(/reconciliation/iu);
      moveDocs(docs.path);

      const review = (m: typeof api) =>
        send({ action: "reviewRemoval", id: m.id, revision: m.revision });

      expect((await review(docs)).token).toBeUndefined();
      const token = (await review(api)).token!;
      expect(token).toBeTruthy();
      state.dirty = true;
      expect(
        (
          await request({
            action: "remove",
            id: api.id,
            revision: api.revision,
            token,
          })
        ).status,
      ).toBe(409);
      state.dirty = false;
      await send({
        action: "remove",
        id: api.id,
        revision: api.revision,
        token,
      });
      expect(getEnvironment(h.db, api.checkoutId!)?.status).toBe("destroyed");
      expect(getEnvironment(h.db, docs.checkoutId!)?.path).toBe(docs.path);
      expect(getEnvironment(h.db, env.id)?.status).toBe("ready");
      expect(calls.filter((q) => q.kind === "remove")).toHaveLength(1);
    });
  });
  it("rechecks the selected host receipt before reuse and holds the set if it disappeared", async () => {
    await withTestHarness(async (h) => {
      const { reserve, send, project, state, calls } = fixture(h);
      const review = await reserve();

      for (const m of review.members) {
        const first = await send({
          action: "prepare",
          id: m.id,
          revision: m.revision,
        });

        const failed = first.members.find(
          (row) => row.id === m.id && row.state === "failed",
        );

        if (failed)
          await send({ action: "retry", id: m.id, revision: failed.revision });
      }

      const ready = await send({ action: "list" });
      expect(ready.ready).toBe(true);
      const api = ready.members.find((m) => m.label === "API")!;
      const before = calls.length;
      state.loseReceipt = true;
      await expect(
        resolveThreadEnvironmentPlacement(h.deps, {
          projectId: project.id,
          requestedEnvironment: {
            type: "reuse",
            environmentId: api.checkoutId!,
          },
        }),
      ).rejects.toThrow(/Reconcile/u);
      expect(calls.slice(before)).toEqual([
        expect.objectContaining({
          kind: "inspect",
          member: expect.objectContaining({ id: api.id }),
        }),
      ]);
      expect((await send({ action: "list" })).ready).toBe(false);
    });
  });
  it("refuses a moved base, unconfirmed creation and a different machine", async () => {
    await withTestHarness(async (h) => {
      const { members, send, request, reserve, env, calls, state } = fixture(h);
      const preview = await send({ action: "preview", members });
      state.pin = "2".repeat(40);
      expect(
        (await request({ action: "reserve", members, token: preview.token! }))
          .status,
      ).toBe(409);
      expect(h.db.select().from(environmentRepoMembers).all()).toHaveLength(0);
      const report = await reserve();
      const docs = report.members.find((m) => m.label === "Docs")!;

      const prepared = await send({
        action: "prepare",
        id: docs.id,
        revision: 1,
      });

      state.loseReceipt = true;
      await send({
        action: "inspect",
        id: docs.id,
        revision: prepared.members.find((m) => m.id === docs.id)!.revision,
      });
      const api = report.members.find((m) => m.label === "API")!;
      h.db
        .update(environmentRepoMembers)
        .set({ state: "creating" })
        .where(eq(environmentRepoMembers.id, api.id))
        .run();
      const lost = await send({ action: "list" });
      expect(lost.members.filter((m) => m.state === "uncertain")).toHaveLength(
        2,
      );
      const { host } = seedHostSession(h.deps, { id: "host-replacement" });
      h.db
        .update(environments)
        .set({ hostId: host.id })
        .where(eq(environments.id, env.id))
        .run();
      const before = calls.length;
      expect(() =>
        resolveProjectWorkspaceTarget(h.deps, {
          projectId: env.projectId,
          environmentId: prepared.members.find((m) => m.id === docs.id)!
            .checkoutId!,
        }),
      ).toThrow(/reconciliation/iu);
      const next = report.members.find((m) => m.label === "Client")!;
      expect(
        (await request({ action: "prepare", id: next.id, revision: 1 })).status,
      ).toBe(409);
      expect(
        (await send({ action: "list" })).members.every(
          (m) => m.state === "uncertain",
        ),
      ).toBe(true);
      expect(calls).toHaveLength(before);
    });
  });
});

const playwrightModule = process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE;

const appDist = process.env.OMNYO_FRONTEND_APP_DIST;

it.skipIf(!playwrightModule || !appDist)(
  "recovers a partial set in the compiled settings screen with the keyboard",
  async () => {
    if (!playwrightModule || !appDist)
      throw new Error("Missing browser or app build");
    const { chromium } = await import(playwrightModule);
    const h = await startTestServer({ staticDir: resolve(appDist) });

    try {
      setAppSettings(h.db, {
        ...getAppSettings(h.db),
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      });

      const { env, project, calls, reserve, send, members, session } =
        fixture(h);

      const responder = registerProviderHostRpcResponder(h, {
        hostId: env.hostId,
        sessionId: session.id,
      });

      h.pluginService.bindSdk({ baseUrl: h.baseUrl });
      seedPrimaryHost(h.deps, env.hostId);
      members[1]!.source =
        "/src/" + "long-component-name/".repeat(12) + "Client";
      const initial = await reserve();

      for (const m of initial.members)
        await send({ action: "prepare", id: m.id, revision: m.revision });

      const browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        executablePath: process.env.OMNYO_TEST_CHROMIUM_PATH,
      });

      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(25000);
        const url = h.baseUrl + "/settings/projects/" + project.id;

        const enter = async (label: string) =>
          page.getByRole("button", { name: label, exact: true }).press("Enter");

        const open = async () => {
          await page
            .getByText("Coordinate repositories", { exact: true })
            .press("Enter");
          await page.getByLabel("Parent environment").selectOption(env.id);
        };

        const login = await page.request.post(
          h.baseUrl + "/_omnyo/auth/local",
          {
            data: { token: h.localAuthToken },
            headers: { origin: h.baseUrl },
          },
        );

        expect(login.status()).toBe(200);
        const errors: string[] = [];
        page.on("pageerror", (e: Error) => errors.push(e.name));
        const requests: string[] = [];
        page.on("response", (response: { url(): string; status(): number }) => {
          const { origin, pathname } = new URL(response.url());

          if (
            origin === h.baseUrl &&
            (response.status() >= 400 ||
              /(?:boot|sidebar-bootstrap|config|hosts|team\/me)$/u.test(
                pathname,
              ))
          )
            requests.push(pathname + " " + response.status());
        });

        const navigation = await page.goto(url, {
          waitUntil: "domcontentloaded",
        });

        expect(navigation?.status()).toBe(200);

        const summary = page.getByText("Coordinate repositories", {
          exact: true,
        });

        try {
          await summary.waitFor();
        } catch {
          const state = await page.evaluate(() => ({
            route: location.pathname,
            heading: Array.from(document.querySelectorAll("h1,h2"))
              .map((el) => el.textContent?.slice(0, 60))
              .slice(-6),
            message: [
              "This project no longer exists",
              "Couldn't load this project",
              "Sign in to local Omnyo",
              "Opening Omnyo",
              "Loading",
              "unexpected",
              "Get started",
              "Retry",
              "Error",
              "Checkouts",
            ].filter((label) => document.body.innerText.includes(label)),
            textLength: document.body.innerText.length,
          }));

          throw new Error(
            JSON.stringify({
              state,
              errors,
              requests: requests.slice(-12),
              host: responder.requests.map((r) => r.command.type).slice(-12),
            }),
          );
        }

        expect(new URL(page.url()).pathname).toBe(
          "/settings/projects/" + project.id,
        );
        expect(await page.locator("h1").allTextContents()).toContain(
          project.name,
        );
        await open();
        const group = page.getByRole("region", { name: "Repository group" });
        await group.getByText(/Full task on hold/).waitFor();
        expect(await group.getByRole("status").count()).toBe(1);

        const checkWidth = async () => {
          expect(
            await group.evaluate(
              (node: HTMLElement) => node.scrollWidth - node.clientWidth,
            ),
          ).toBeLessThanOrEqual(1);
        };

        for (const width of [360, 710, 1280]) {
          await page.setViewportSize({ width, height: 800 });

          for (const colorScheme of ["dark", "light"]) {
            await page.emulateMedia({ colorScheme });
            await checkWidth();
          }
        }

        await page.emulateMedia({ forcedColors: "active" });
        await page.evaluate(() => {
          document.documentElement.style.zoom = "200%";
        });
        await checkWidth();

        for (const name of ["API", "Docs"]) {
          await enter("Inspect " + name);
          await group
            .getByText("Inspecting " + name, { exact: false })
            .waitFor();
          await checkWidth();
        }

        await enter("Review cleanup for API");
        await page.getByText("Cancel cleanup", { exact: true }).waitFor();
        expect(
          await group.getByLabel("Retained repositories").innerText(),
        ).toContain("Adopted checkout");
        await enter("Cancel cleanup");
        await enter("Retry Client");
        await group.getByText(/All repositories ready/).waitFor();
        expect(
          await group
            .getByRole("status")
            .evaluate((node: HTMLElement) => document.activeElement === node),
        ).toBe(true);
        await page.reload();
        await open();
        await group.getByText(/All repositories ready/).waitFor();
        expect((await send({ action: "list" })).ready).toBe(true);
        expect(
          calls
            .flatMap((q) => (q.kind === "prepare" ? [q.member.label] : []))
            .sort(),
        ).toEqual(["API", "Client", "Client", "Docs"]);
        expect(calls.filter((q) => q.kind === "remove")).toHaveLength(0);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    } finally {
      await h.close();
    }
  },
  90000,
);
