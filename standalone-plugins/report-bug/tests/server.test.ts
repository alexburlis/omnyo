import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  makeEnvironmentResponse,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { createReportBugPlugin } from "../server.ts";
import {
  reportReceiptSchema,
  statusOutputSchema,
  type BugContextSnapshot,
} from "../src/contract.ts";

const serverAddressSchema = z.object({ port: z.number() });

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((fn) => fn()));
});

function makeClientContext(threadId: string | null = "thr_secret_1"): BugContextSnapshot {
  return {
    capturedAt: "2026-12-04T15:05:00.000Z",
    routePath: threadId ? `/threads/${threadId}` : "/settings",
    routePattern: threadId ? "/threads/:threadId" : "/settings",
    queryKeys: [],
    view: threadId ? "thread" : "settings",
    projectId: "proj_1",
    threadId,
    panel: { kind: "diff", hasResource: true },
    surface: "desktop",
    viewport: { width: 1280, height: 800, dpr: 2, isCompact: false },
    appearance: { colorScheme: "dark", themeClass: null },
    layout: { splitPaneCount: 1, openDialogCount: 1, sidebarVisible: true },
    clientRelease: {
      webRelease: "web-123",
      sourceRevision: "rev-123",
      userAgentSummary: "Electron/44",
    },
    recentErrors: [],
  };
}

function setupHost(
  overrides: {
    pluginSettingDsn?: string;
    serverDsn?: string;
  } = {},
): FakePluginHost {
  const host = createFakePluginHost({
    pluginId: "omnyo--report-bug",
    settings:
      overrides.pluginSettingDsn !== undefined
        ? { sentryDsn: overrides.pluginSettingDsn }
        : undefined,
    sdk: {
      system: {
        config: async () => ({
          appVersion: "1.0.251",
          primaryHostPlatform: "darwin",
          diagnostics:
            overrides.serverDsn !== undefined
              ? { release: "1.0.251", sentryDsn: overrides.serverDsn }
              : { release: "1.0.251" },
        }),
      },
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({
            id: threadId,
            title: "SECRET_THREAD_TITLE_DO_NOT_LEAK",
            titleFallback: "SECRET_FALLBACK_DO_NOT_LEAK",
            providerId: "claude-code",
            environmentId: "env_1",
            status: "active",
          }),
      },
      environments: {
        get: async ({ environmentId }) =>
          makeEnvironmentResponse({
            id: environmentId,
            name: "SECRET_ENV_NAME",
            path: "/Users/secretuser/code/private-repo",
            workspaceProvisionType: "managed-worktree",
          }),
      },
      plugins: {
        list: async () => ({
          plugins: [],
        }),
      },
    },
  });

  const plugin = createReportBugPlugin({ homeDir: "/Users/secretuser" });
  plugin(host.api);

  return host;
}

describe("report-bug server RPC and CLI", () => {
  it("submits envelope to Sentry without leaking thread title or environment path", async () => {
    const receivedBodies: string[] = [];

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        receivedBodies.push(Buffer.concat(chunks).toString("utf8"));
        res.statusCode = 200;
        res.end("{}");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = serverAddressSchema.parse(server.address());

    const host = setupHost({
      pluginSettingDsn: `http://testkey@127.0.0.1:${port}/99`,
    });

    const statusBefore = await host.harness.callRpc("status", null);
    expect(statusBefore).toMatchObject({
      configured: true,
      disabledBySetting: false,
      source: "plugin-setting",
      includeAutoScreenshotByDefault: true,
      recentReports: [],
    });

    const submitted = await host.harness.callRpc("submit", {
      eventId: "abcdef0123456789abcdef0123456789",
      message: "Panel jumps on scroll in /Users/secretuser/code",
      email: "reporter@example.com",
      context: makeClientContext("thr_secret_1"),
      attachments: [
        {
          kind: "viewport-redacted",
          filename: "view.png",
          mimeType: "image/png",
          width: 100,
          height: 80,
          base64: Buffer.from("pngdata").toString("base64"),
          redacted: true,
          redactedRegionCount: 3,
          redactedTextCount: 12,
        },
      ],
    });

    expect(submitted).toMatchObject({
      status: "sent",
      reportId: "abcdef0123456789abcdef0123456789",
      attachmentCount: 1,
    });

    expect(receivedBodies).toHaveLength(1);
    const bodyText = receivedBodies[0]!;
    expect(bodyText).not.toContain("SECRET_THREAD_TITLE_DO_NOT_LEAK");
    expect(bodyText).not.toContain("SECRET_FALLBACK_DO_NOT_LEAK");
    expect(bodyText).not.toContain("SECRET_ENV_NAME");
    expect(bodyText).not.toContain("/Users/secretuser");
    expect(bodyText).toContain("managed-worktree");
    expect(bodyText).toContain("claude-code");
    expect(bodyText).toContain("omnyo-context.json");

    const statusAfter = statusOutputSchema.parse(await host.harness.callRpc("status", null));

    expect(statusAfter).toMatchObject({
      defaultEmail: "reporter@example.com",
    });

    const receipts = statusAfter.recentReports;

    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.id).toBe("abcdef0123456789abcdef0123456789");

    await host.harness.callRpc("clearHistory", null);

    const cleared = statusOutputSchema.parse(await host.harness.callRpc("status", null));

    expect(cleared.recentReports).toEqual([]);
  });

  it("respects sentryDsn=off without making any network requests", async () => {
    const host = setupHost({ pluginSettingDsn: "off" });

    const status = await host.harness.callRpc("status", null);
    expect(status).toMatchObject({
      configured: false,
      disabledBySetting: true,
      source: "disabled",
    });

    const result = await host.harness.callRpc("submit", {
      message: "Should not send",
      context: makeClientContext(null),
      attachments: [],
    });

    expect(result).toEqual({
      status: "disabled",
      reason: "disabled-by-setting",
    });
  });

  it("supports CLI status, send, and history", async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.statusCode = 200;
        res.end("{}");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = serverAddressSchema.parse(server.address());

    const host = setupHost({
      serverDsn: `http://srvkey@127.0.0.1:${port}/55`,
    });

    const statusRes = await host.harness.runCli(["status", "--json"]);

    expect(statusRes.exitCode).toBe(0);
    expect(JSON.parse(statusRes.stdout)).toMatchObject({
      configured: true,
      source: "server-config",
    });

    const sendRes = await host.harness.runCli([
      "send",
      "CLI bug report test",
      "--email",
      "cli@example.com",
      "--json",
    ]);

    expect(sendRes.exitCode).toBe(0);
    expect(JSON.parse(sendRes.stdout)).toMatchObject({
      status: "sent",
    });

    const historyRes = await host.harness.runCli(["history", "--json"]);

    expect(historyRes.exitCode).toBe(0);

    const parsedHistory = z
      .object({ receipts: z.array(reportReceiptSchema) })
      .parse(JSON.parse(historyRes.stdout));

    expect(parsedHistory.receipts).toHaveLength(1);
  });
});
