import { installTestPluginResourceRuntime } from "@omnyo/plugin-sdk/testing/app";
import type { PluginRpcClient } from "@omnyo/plugin-sdk/app";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { rpcContract } from "../contract";
import { InboxClient } from "../src/ui/client";
import { SentryView } from "../src/ui/view";
import { incident, route } from "./fixtures";

afterEach(cleanup);

beforeEach(() => {
  const runtime = installTestPluginResourceRuntime();

  return () => {
    cleanup();
    runtime.dispose();
  };
});

describe("Sentry fresh chats, enriched inbox, and State Machine hierarchy UI", () => {
  it("opens a brand-new chat on every Solve and Solve all click and surfaces State Machine controls", async () => {
    let chatSeq = 0;
    const openedThreads: string[] = [];
    const openedPanels: Array<[string, string | undefined]> = [];
    const checkedInstances: string[] = [];

    const mapping = {
      ...route(),
      enabled: true,
      delivery: "pr" as const,
      githubRepository: "acme/app",
    };

    const issues = [
      {
        ...incident("101"),
        culprit: "src/low.ts in handler",
        count: 5,
        userCount: 2,
        lastSeen: "2026-10-18T11:00:00Z",
      },
      {
        ...incident("102"),
        culprit: "src/hot.ts in checkout",
        count: 420,
        userCount: 64,
        lastSeen: "2026-10-18T10:00:00Z",
      },
    ];

    const baseStatus = {
      connected: true,
      apiOrigin: "https://de.sentry.io",
      lastError: null,
      routes: [mapping],
      incidents: issues,
      runs: [],
      syncs: [],
      batches: [],
      recentChats: [],
      projectIssueCounts: [{ projectId: mapping.projectId, count: 2 }],
      badge: {
        count: 2,
        watchedRoutes: 1,
        freshness: "live" as const,
        lastSyncedAt: "2026-10-18T11:05:00Z",
      },
      projectPolicies: [
        {
          projectId: mapping.projectId,
          autoSolve: false,
          dailyLimit: 10,
          day: "2026-10-18",
          started: 0,
          remaining: 10,
        },
      ],
      notificationLimit: "Uses Omnyo notification preferences",
      webhookPath: "/plugins/sentry/webhook",
      webhookConfigured: true,
    };

    // SAFETY: test double handles each RPC invoked by InboxClient and SentryView.
    const call = (async (method: string, input?: { instanceId?: string }) => {
      if (method === "targets") {
        return {
          projects: [{ id: mapping.projectId, name: "App" }],
          hosts: [{ id: mapping.hostId, name: "Mac" }],
        };
      }

      if (method === "status") return baseStatus;

      if (method === "autoSolve.machines") {
        return {
          available: true,
          machines: [
            {
              machineId: "mch_sentry_1",
              projectId: mapping.projectId,
              name: "Sentry Auto-Solve",
              publishedVersionId: "ver_1",
              config: {
                deliveryMode: "pr-auto-merge" as const,
                targetBranch: "main",
                mergeMethod: "squash" as const,
                requireReproduction: true,
                requireReview: true,
                sentryTriage: "resolve-next-release" as const,
                severityFilter: "error" as const,
                onFailure: "skip-and-continue" as const,
                dailyLimit: 5,
                routeId: "",
              },
              instance: {
                instanceId: "ins_sentry_1",
                status: "running" as const,
                stateId: "watch",
                stateTitle: "Watch Sentry",
                updatedAt: Date.now(),
                lastOutcome: "merged",
                shortId: "CLIENT-99",
                prUrl: "https://github.com/acme/app/pull/9",
              },
            },
          ],
        };
      }

      if (method === "autoSolve.checkNow") {
        checkedInstances.push(String(input?.instanceId ?? ""));

        return { signaled: true, reason: null };
      }

      if (method === "chat.solveIssue") {
        const id = `thr_issue_${++chatSeq}`;

        return {
          id: `fchat_${chatSeq}`,
          kind: "issue" as const,
          projectId: mapping.projectId,
          routeId: mapping.id,
          issueKey: "acme:101",
          shortId: "CLIENT-101",
          title: "Solve CLIENT-101",
          threadId: id,
          createdAt: new Date().toISOString(),
        };
      }

      if (method === "chat.solveProject") {
        const id = `thr_proj_${++chatSeq}`;

        return {
          id: `fchat_${chatSeq}`,
          kind: "project" as const,
          projectId: mapping.projectId,
          routeId: null,
          issueKey: null,
          shortId: null,
          title: "Solve Sentry issues (2)",
          threadId: id,
          issueCount: 2,
          createdAt: new Date().toISOString(),
        };
      }

      throw new Error(`Unexpected RPC ${method}`);
    }) as PluginRpcClient<typeof rpcContract>["call"];

    const client = new InboxClient({ call });
    await client.refresh();

    render(
      <SentryView
        client={client}
        snapshot={client.getSnapshot()}
        onOpenThread={(id) => openedThreads.push(id)}
        onOpenPluginPanel={(pluginId, subPath) => openedPanels.push([pluginId, subPath])}
        ModelPicker={() => <span>solver</span>}
      />,
    );

    // Enriched culprit, event count & user count are displayed
    expect(screen.getByText("src/hot.ts in checkout")).toBeTruthy();
    expect(screen.getByText("420 events")).toBeTruthy();
    expect(screen.getByText("64 users")).toBeTruthy();

    // Sort by most events places CLIENT-102 first
    fireEvent.change(screen.getByLabelText("Sort issues"), { target: { value: "events" } });
    expect(screen.getAllByRole("article")[0]?.textContent).toContain("CLIENT-102");

    // Clicking Solve twice creates two distinct fresh chats immediately
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start solver for CLIENT-101" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start solver for CLIENT-101" }));
    });
    expect(openedThreads).toEqual(["thr_issue_1", "thr_issue_2"]);

    // Solve all also opens a fresh chat
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Solve all for App" }));
    });
    expect(openedThreads).toEqual(["thr_issue_1", "thr_issue_2", "thr_proj_3"]);

    // Projects tab shows linked State Machine, webhook card, and Check now
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(
      await screen.findByText("PR + Auto-merge · Replicate first · Resolve in next release"),
    ).toBeTruthy();
    expect(screen.getByText("Configured")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    });
    expect(checkedInstances).toEqual(["ins_sentry_1"]);

    fireEvent.click(screen.getByRole("button", { name: "Open run ↗" }));
    expect(openedPanels).toContainEqual([
      "state-machines",
      "machines/m/mch_sentry_1/i/ins_sentry_1",
    ]);
  });

  it("shows Needs attention health, hides Check now, and flags version drift", async () => {
    const mapping = {
      ...route(),
      enabled: true,
      delivery: "pr" as const,
      githubRepository: "acme/app",
    };

    const baseStatus = {
      connected: true,
      apiOrigin: "https://de.sentry.io",
      lastError: null,
      routes: [mapping],
      incidents: [],
      runs: [],
      syncs: [],
      batches: [],
      recentChats: [],
      projectIssueCounts: [],
      badge: {
        count: 0,
        watchedRoutes: 1,
        freshness: "live" as const,
        lastSyncedAt: "2026-10-18T11:05:00Z",
      },
      projectPolicies: [
        {
          projectId: mapping.projectId,
          autoSolve: false,
          dailyLimit: 10,
          day: "2026-10-18",
          started: 0,
          remaining: 10,
        },
      ],
      notificationLimit: "Uses Omnyo notification preferences",
      webhookPath: "/plugins/sentry/webhook",
      webhookConfigured: true,
    };

    // SAFETY: test double handles each RPC invoked by InboxClient and SentryView.
    const call = (async (method: string) => {
      if (method === "targets") {
        return {
          projects: [{ id: mapping.projectId, name: "App" }],
          hosts: [{ id: mapping.hostId, name: "Mac" }],
        };
      }

      if (method === "status") return baseStatus;

      if (method === "autoSolve.machines") {
        return {
          available: true,
          machines: [
            {
              machineId: "mch_sentry_drift",
              projectId: mapping.projectId,
              name: "Sentry Auto-Solve",
              publishedVersionId: "ver_3",
              latestVersionNumber: 3,
              openAttentionCount: 1,
              config: {
                deliveryMode: "draft-pr" as const,
                targetBranch: "main",
                mergeMethod: "squash" as const,
                requireReproduction: true,
                requireReview: true,
                sentryTriage: "comment" as const,
                severityFilter: "error" as const,
                onFailure: "skip-and-continue" as const,
                dailyLimit: 5,
                routeId: "",
              },
              instance: {
                instanceId: "ins_sentry_drift",
                status: "running" as const,
                phase: "uncertain" as const,
                versionNumber: 2,
                stateId: "watch",
                stateTitle: "Watch Sentry",
                updatedAt: Date.now(),
                lastOutcome: "",
                shortId: null,
                prUrl: null,
              },
            },
          ],
        };
      }

      throw new Error(`Unexpected RPC ${method}`);
    }) as PluginRpcClient<typeof rpcContract>["call"];

    const client = new InboxClient({ call });
    await client.refresh();

    render(
      <SentryView
        client={client}
        snapshot={client.getSnapshot()}
        onOpenThread={() => {}}
        onOpenPluginPanel={() => {}}
        ModelPicker={() => <span>solver</span>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Projects" }));

    const health = await screen.findByText("Needs attention · Watch Sentry");
    expect(health.className).toContain("sentry-health-stale");
    expect(screen.getByText("Running v2 · v3 published")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });
});
