import { createRoot } from "react-dom/client";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { WorkerPoolContextProvider } from "@pierre/diffs/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import "@omnyo/shared-ui/icon-extended";
import { installStoryApiResponses } from "../story-shell-stubs";
import { initializePreferredTheme } from "@/hooks/useTheme";
import { AppRoutes } from "@/App";
import { AppToaster } from "@/components/AppToaster";
import {
  AppCommandProvider,
  useAppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { QuickCreateProjectProvider } from "@/hooks/useQuickCreateProject";
import { getThreadRoutePath } from "@/lib/route-paths";
import {
  createDiffWorker,
  getDiffWorkerPoolSize,
} from "@/lib/diff-worker-pool";
import {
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
import "@/app-entry.css";
import "@/platform-behavior.css";

initializePreferredTheme();

const entry = getThreadRoutePath({
  projectId: SHELL_STORY_SCOPED_PROJECT_ID,
  threadId: SHELL_STORY_OPEN_THREAD_ID,
});

function PreviewCommands() {
  const commands = useAppCommandRunner();
  useLayoutEffect(() => {
    const toggle = () => commands.dispatch("sidebar.toggle", document.body);
    window.addEventListener("playground-sidebar", toggle);

    return () => window.removeEventListener("playground-sidebar", toggle);
  }, [commands]);

  return null;
}

function SampleThreads({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const now = Date.now();
    const responses: Record<string, unknown> = {};
    client.setQueryData(threadAttentionQueryKey, {
      questions: [],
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
        client.setQueryData(threadQueryKey(id), thread);
        client.setQueryData(threadDetailBootstrapQueryKey(id), thread);

        const messages =
          id === SHELL_STORY_OPEN_THREAD_ID
            ? [
                "Can we split the sidebar work so the team can review it in parallel?",
                "I split it into three tasks. Each one can be reviewed independently.\n\n- **Navigation** — Check the icon order and selected state.\n- **Footer** — Verify account usage and machine status.\n- **Documentation** — Capture keyboard and touch behavior.",
                "What should we check on a smaller screen?",
                "Start with the drawer closed. Open a chat, then bring the sidebar back. The same chat should still be selected and the composer should keep its draft.",
              ]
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

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={[entry]}>
    <Provider>
      <SettingsStoryFixtures hosts={SHELL_STORY_HOSTS}>
        <ShellStoryFixtures scope={INBOX_SIDEBAR_SCOPE} routePath={entry}>
          <SampleThreads>
            <WorkerPoolContextProvider
              poolOptions={{
                workerFactory: createDiffWorker,
                poolSize: getDiffWorkerPoolSize(),
              }}
              highlighterOptions={{}}
            >
              <QuickCreateProjectProvider>
                <TooltipProvider>
                  <AppCommandProvider>
                    <RouteNavigationProvider>
                      <PreviewCommands />
                      <AppRoutes />
                      <AppToaster />
                    </RouteNavigationProvider>
                  </AppCommandProvider>
                </TooltipProvider>
              </QuickCreateProjectProvider>
            </WorkerPoolContextProvider>
          </SampleThreads>
        </ShellStoryFixtures>
      </SettingsStoryFixtures>
    </Provider>
  </MemoryRouter>,
);
