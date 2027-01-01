import type { PendingInteraction, ThreadQuestion } from "@omnyo/domain";
import { createRoot } from "react-dom/client";
import { sampleMessages } from "./sample-messages";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import "@omnyo/shared-ui/icon-extended";
import { installStoryApiResponses } from "../story-shell-stubs";
import { initializePreferredTheme } from "@/hooks/useTheme";
import { AppRoutes } from "@/App";
import { SplitWorkspaceRoute } from "@/views/SplitWorkspaceRouteSplit";
import { LazyThreadDetailView } from "@/views/thread-detail/LazyThreadDetailView";
import { AppToaster } from "@/components/AppToaster";
import {
  AppCommandProvider,
  useAppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { QuickCreateProjectProvider } from "@/hooks/useQuickCreateProject";
import { getThreadRoutePath } from "@/lib/route-paths";

import {
  threadPendingInteractionsQueryKey,
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { INBOX_SIDEBAR_SCOPE } from "@/components/sidebar/sidebarScope";
import { ShellStoryFixtures } from "../shell-story-provider";
import { SettingsStoryFixtures } from "../settings-story-fixtures";
import {
  SHELL_STORY_HOSTS,
  SHELL_STORY_NAVIGATION,
  SHELL_STORY_OPEN_THREAD_ID,
  SHELL_STORY_SCOPED_PROJECT_ID,
} from "../sidebar-shell-fixtures";
import "./standalone.css";
import "@/platform-behavior.css";

initializePreferredTheme();

function afterFirstMessage(root: HTMLElement) {
  return new Promise<void>((resolve) => {
    // INVARIANT: Reveal live messages or split errors before requesting sidebar plugins.
    const observer = new MutationObserver(() => {
      if (
        !root.querySelector('[data-message-column], [role="alert"]:not(:empty)')
      )
        return;
      observer.disconnect();
      document.getElementById("sample-transcript")?.remove();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    observer.observe(root, { subtree: true, childList: true });
  });
}

// INVARIANT: The sample uses a memory router, so the browser URL cannot trigger App's initial thread route preload.
// INVARIANT: Both routes are in the startup preload list. Mount the sample once they settle so it can render the conversation in its first commit.
await Promise.all([
  SplitWorkspaceRoute.preload(),
  LazyThreadDetailView.preload(),
]);

const entry = getThreadRoutePath({
  projectId: SHELL_STORY_SCOPED_PROJECT_ID,
  threadId: SHELL_STORY_OPEN_THREAD_ID,
});

function PreviewCommands() {
  const commands = useAppCommandRunner();
  useLayoutEffect(() => {
    const toggle = (event: MessageEvent) => {
      if (event.source === window.parent && event.data === "playground-sidebar")
        commands.dispatch("sidebar.toggle", document.body);
    };

    window.addEventListener("message", toggle);

    return () => window.removeEventListener("message", toggle);
  }, [commands]);

  return null;
}

function SampleThreads({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const now = Date.now();
    const responses: Record<string, unknown> = {};
    const decision = new URLSearchParams(location.search).get("decision");

    const questions: ThreadQuestion[] =
      decision === "question" || decision === "long"
        ? [
            {
              id: "sample-layout",
              threadId: SHELL_STORY_OPEN_THREAD_ID,
              revision: 1,
              state: "open",
              answer: null,
              queuedMessageId: null,
              answeredBy: null,
              createdAt: now,
              updatedAt: now,
              question: {
                key: null,
                prompt: "Which layout should the settings page use?",
                context:
                  decision === "long"
                    ? "Keep the most recent section visible. ".repeat(18)
                    : null,
                shortLabel: "Layout",
                mode: "required",
                multiSelect: false,
                allowFreeText: true,
                additiveNotes: true,
                delegable: false,
                options: ["Tabs", "Sidebar"].map((label) => ({
                  label,
                  value: label.toLowerCase(),
                  preview: null,
                  description: null,
                  recommended: false,
                })),
              },
            },
          ]
        : [];

    client.setQueryData(threadAttentionQueryKey, {
      questions,
      callbacks: [],
    });

    for (const project of [
      ...SHELL_STORY_NAVIGATION.projects,
      SHELL_STORY_NAVIGATION.personalProject,
    ]) {
      for (const item of project.threads) {
        const { id, title } = item;

        const thread = makeThreadResponse({
          id,
          title,
          projectId: project.id,
          environmentId: null,
          canSpawnChild: false,
        });

        const base = "/api/v1/threads/" + id;
        responses[base] = thread;
        responses[base + "/tabs"] = {
          revision: 1,
          tabs: [{ id: "thread-info:thread-info:none", kind: "thread-info" }],
        };
        responses[base + "/waits"] = { waitingChatIds: [], waits: [] };
        responses[base + "/default-execution-options"] = null;

        for (const field of [
          "interactions",
          "queued-messages",
          "prompt-history",
        ])
          responses[base + "/" + field] = [];

        if (id === SHELL_STORY_OPEN_THREAD_ID && decision === "permission") {
          const pending: PendingInteraction[] = [
            {
              id: "sample-approval",
              threadId: id,
              turnId: "sample-turn",
              providerId: "codex",
              providerThreadId: "sample-thread",
              providerRequestId: "sample-permission",
              status: "pending",
              statusReason: null,
              createdAt: now,
              resolvedAt: null,
              resolution: null,
              payload: {
                kind: "approval",
                subject: {
                  kind: "command",
                  itemId: "sample-tests",
                  command: "pnpm test captions.test.ts",
                  cwd: "/project",
                  actions: [],
                  sessionGrant: null,
                },
                reason: "Verify the caption export before continuing.",
                availableDecisions: ["allow_once", "deny"],
              },
            },
          ];

          responses[base + "/interactions"] = pending;
          client.setQueryData(threadPendingInteractionsQueryKey(id), pending);
        }

        client.setQueryData(threadQueryKey(id), thread);
        client.setQueryData(threadDetailBootstrapQueryKey(id), thread);

        const messages =
          id === SHELL_STORY_OPEN_THREAD_ID
            ? sampleMessages
            : [
                title ?? "Review the project",
                "This is a sample conversation. Open another chat to explore the layout.",
              ];

        client.setQueryData(
          threadTimelineQueryKey(id),
          makeThreadTimelineResponse({
            rows: messages.map((text, i) =>
              conversationRow({
                id: id + ":" + i,
                threadId: id,
                createdAt: now - (messages.length - i) * 60000,
                startedAt: now - (messages.length - i) * 60000,
                role: i % 2 ? "assistant" : "user",
                sourceSeqStart: i + 1,
                text,
                turnId: id + ":turn:" + Math.floor(i / 2),
              }),
            ),
            maxSeq: messages.length,
            timelinePage: { returnedSegmentCount: messages.length / 2 },
          }),
        );
      }
    }

    const restore = installStoryApiResponses(responses);
    setReady(true);

    return restore;
  }, [client]);

  return ready ? children : null;
}

export function SampleApp({
  route = entry,
  afterMessage,
  children,
}: {
  route?: string;
  afterMessage?: Promise<void>;
  children?: ReactNode;
}) {
  return (
    <MemoryRouter initialEntries={[route]} useTransitions={false}>
      <Provider>
        <SettingsStoryFixtures hosts={SHELL_STORY_HOSTS}>
          <ShellStoryFixtures
            loadPluginsAfter={afterMessage}
            scope={INBOX_SIDEBAR_SCOPE}
            routePath={route}
          >
            <SampleThreads>
              <QuickCreateProjectProvider>
                <TooltipProvider>
                  <AppCommandProvider>
                    <RouteNavigationProvider>
                      <PreviewCommands />
                      {children ?? <AppRoutes />}
                      <AppToaster />
                    </RouteNavigationProvider>
                  </AppCommandProvider>
                </TooltipProvider>
              </QuickCreateProjectProvider>
            </SampleThreads>
          </ShellStoryFixtures>
        </SettingsStoryFixtures>
      </Provider>
    </MemoryRouter>
  );
}

export function mountCurrentApp() {
  const root = document.getElementById("root")!;
  createRoot(root).render(<SampleApp afterMessage={afterFirstMessage(root)} />);
}
