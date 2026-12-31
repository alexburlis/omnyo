import { Profiler } from "react";
import { act, within } from "@testing-library/react";
import {
  assertStableTransition,
  loadPluginApp,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { TooltipProvider } from "@/components/ui/tooltip";
import tasksApp from "../app.js";
import { makeWorkSession } from "../test-fixtures.js";
import { querySnapshotStorageKey } from "../shell/query-snapshot.js";

export const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";

const FOLDER_ID = "01HZZZZZZZZZZZZZZZZZZZZZF1";

export const project = {
  id: PROJECT_ID,
  name: "Tasks Plugin",
  prefix: "TSK",
  nextTaskNumber: 5,
  color: "blue",
  folderId: FOLDER_ID,
  linkedAppProjectId: null,
  createdAt: "2026-07-15T00:00:00.000Z",
};

export const folder = {
  id: FOLDER_ID,
  name: "omnyo",
  parentFolderId: null,
  createdAt: "2026-07-15T00:00:00.000Z",
};

export function seededRpc(overrides: Record<string, unknown> = {}) {
  return {
    workSession: () => makeWorkSession(),
    listProjects: () => ({ projects: [project] }),
    listFolders: () => ({ folders: [folder] }),
    listPresets: () => ({ presets: [] }),
    sidebarSummary: () => ({
      projects: [{ projectId: PROJECT_ID, taskCount: 3, activeAgentCount: 1 }],
    }),
    listTasks: () => ({ tasks: [] }),
    getTaskByKey: () => ({ task: null }),
    ...overrides,
  };
}

/** Observe the two registered views independently across the same refresh. */
export async function checkProjectRefresh(browser = false) {
  const app = await loadPluginApp(tasksApp);
  const Page = app.navPanels[0]!.component;
  const Navigation = app.navPanels[0]!.fixedTabs![0]!.component;
  const fresh = { ...project, name: "Renamed Project" };
  let release!: (response: { projects: (typeof project)[] }) => void;

  const pending = new Promise<{ projects: (typeof project)[] }>((resolve) => {
    release = resolve;
  });

  const rpc = seededRpc({
    listProjects: () => pending,
    listLabels: () => ({ labels: [] }),
  });

  localStorage.setItem(
    querySnapshotStorageKey("projects"),
    JSON.stringify([project]),
  );
  localStorage.setItem(
    querySnapshotStorageKey("folders"),
    JSON.stringify([folder]),
  );
  localStorage.setItem(
    querySnapshotStorageKey("sidebar-summary"),
    JSON.stringify(rpc.sidebarSummary().projects),
  );

  const label = `[data-task-project-id="${PROJECT_ID}"]`;

  const target = (name: string, scope: string) => ({
    name,
    from: project.name,
    to: fresh.name,
    elements: () => document.querySelectorAll<HTMLElement>(`${scope} ${label}`),
  });

  await assertStableTransition({
    targets: [
      target("Tasks sidebar", "nav"),
      target("Tasks heading", "main header"),
    ],
    forbiddenStates: {
      "lost selection": () =>
        !document.querySelector(`nav button[aria-current="page"] ${label}`),
      "No projects yet": () =>
        within(document.body).queryAllByText("No projects yet").length > 0,
      "project loader": () =>
        !!document.querySelector("nav [data-tasks-loading]"),
    },
    mount(onCommit) {
      function Shell() {
        return (
          <Profiler id="tasks" onRender={onCommit}>
            <TooltipProvider>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "280px minmax(0, 1fr)",
                  height: "100vh",
                }}
              >
                <Navigation subPath={PROJECT_ID} />
                <Page subPath={PROJECT_ID} />
              </div>
            </TooltipProvider>
          </Profiler>
        );
      }

      return renderSlot({ component: Shell }, {}, { rpc }).unmount;
    },
    async during() {
      await act(async () => {
        release({ projects: [fresh] });
        await pending;
      });
    },
    browser: browser
      ? {
          // INVARIANT: Cross the delayed skeleton threshold and observe the completed update.
          holdMs: 250,
          settleMs: 350,
          focus: () => {
            const button = document.querySelector<HTMLButtonElement>(
              'nav button[aria-current="page"]',
            );

            if (button && getComputedStyle(button).display !== "flex")
              throw new Error("Missing Tasks row styles");

            return button;
          },
        }
      : undefined,
  });
}
