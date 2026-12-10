// @vitest-environment jsdom
import { ActionHistoryProvider } from "@/components/layout/ActionHistoryProvider";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Provider as JotaiProvider } from "jotai";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

import { makeProject } from "../../../.ladle/story-fixtures";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { QuickCreateProjectProvider } from "@/hooks/useQuickCreateProject";
import { ProjectActionsProvider } from "@/components/project/ProjectActionsProvider";
import { ThreadActionsProvider } from "@/components/thread/ThreadActionsProvider";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import { MobileBottomRail } from "@/components/sidebar/MobileBottomRail";
import { PluginSidebarFooterItems } from "@/components/plugin/PluginSidebarFooterItems";
import { SidebarFooterStateProvider } from "@/components/sidebar/SidebarFooterState";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar";
import { MessageActionBar } from "@/components/thread/timeline/MessageActionBar";
import { buildMessageActions } from "@/components/thread/timeline/message-actions";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

const manifest = JSON.parse(
  readFileSync(
    resolve(REPO_ROOT, "plugins/plugin-api-docs/src/anatomy-manifest.json"),
    "utf8",
  ),
) as {
  appSidebar: string[];
  sidebarFooter: string[];
  messageActionBar: string[];
  surfaceFixtures: Record<
    string,
    {
      responsiveStrategy: "scale-together";
      sources: Array<{ path: string; anchors: string[] }>;
    }
  >;
};

const TEST_PLUGIN_ID = "docs-anatomy-test";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  removePluginSlotRegistrations(TEST_PLUGIN_ID);
  cleanup();
});

function expectDocumentOrder(labeled: Array<[string, Element]>): void {
  for (let index = 0; index < labeled.length - 1; index += 1) {
    const [beforeName, before] = labeled[index];
    const [afterName, after] = labeled[index + 1];
    const position = before.compareDocumentPosition(after);
    expect(
      (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      `expected "${beforeName}" to render before "${afterName}"`,
    ).toBe(true);
  }
}

function registerTestPlugin() {
  setPluginSlotRegistrations(
    TEST_PLUGIN_ID,
    makePluginRegistrationSet({
      navPanels: [
        {
          id: "anatomy-panel",
          title: "Anatomy test panel",
          icon: "Zap",
          path: "anatomy",
          component: () => null,
        },
      ],
      threadPanelActions: [],
      sidebarFooterActions: [
        {
          id: "anatomy-footer",
          title: "Anatomy footer action",
          icon: "Zap",
          run: () => {},
        },
      ],
    }),
  );
}

function renderAppSidebar() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  queryClient.setQueryData(sidebarNavigationQueryKey(), {
    sections: [],
    personalProject: {
      ...makeProject({
        id: PERSONAL_PROJECT_ID,
        kind: "personal",
        name: "Personal",
      }),
      defaultExecutionOptions: null,
      threads: [],
    },
    projects: [],
    orderedProjectIds: [],
  });

  return render(
    <MemoryRouter initialEntries={["/"]}>
      <JotaiProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <AppCommandProvider>
              <QuickCreateProjectProvider>
                <ProjectActionsProvider>
                  <ActionHistoryProvider>
                    <ThreadActionsProvider>
                      <SidebarProvider>
                        <SidebarFooterStateProvider>
                          <AppSidebar
                            onResizeMouseDown={() => {}}
                            isResizing={false}
                            isBodyHidden={false}
                            renderRail={() => null}
                            railFooter={null}
                            alternateBody={null}
                          />
                        </SidebarFooterStateProvider>
                      </SidebarProvider>
                    </ThreadActionsProvider>
                  </ActionHistoryProvider>
                </ProjectActionsProvider>
              </QuickCreateProjectProvider>
            </AppCommandProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </JotaiProvider>
    </MemoryRouter>,
  );
}

describe("docs anatomy manifest", () => {
  it("keeps every surface fixture anchored to current product source", () => {
    for (const [fixtureId, fixture] of Object.entries(
      manifest.surfaceFixtures,
    )) {
      for (const source of fixture.sources) {
        const sourceText = readFileSync(
          resolve(REPO_ROOT, source.path),
          "utf8",
        );

        for (const anchor of source.anchors) {
          expect(
            sourceText,
            `${fixtureId}: missing ${JSON.stringify(anchor)} in ${source.path}`,
          ).toContain(anchor);
        }
      }
    }
  });

  it("keeps the Info tab before the Diff tab, as the Plugin Guide's right-panel fixture draws them", () => {
    const source = readFileSync(
      resolve(
        import.meta.dirname,
        "../../views/thread-detail/ThreadDetailView.tsx",
      ),
      "utf8",
    );

    const info = source.indexOf("createThreadInfoFixedPanelTab()");
    const diff = source.indexOf("createGitDiffFixedPanelTab()");

    expect(info).toBeGreaterThan(-1);
    expect(diff).toBeGreaterThan(-1);
    expect(info).toBeLessThan(diff);
  });

  it("matches the desktop shell's sidebar section order without an app footer", () => {
    registerTestPlugin();
    const { container } = renderAppSidebar();

    const sectionSelectors: Record<string, string> = {
      "top-reserve": '[data-testid="app-sidebar-top-reserve-row"]',
      "thread-list": '[data-sidebar="content"]',
    };

    expect(container.querySelector('[data-sidebar="footer"]')).toBeNull();
    expect(container.querySelector("[data-app-footer]")).toBeNull();

    expect(
      manifest.appSidebar.filter((key: string) => key !== "footer"),
    ).toEqual(["top-reserve", "thread-list"]);

    const sections = ["top-reserve", "thread-list"].map(
      (key): [string, Element] => {
        const element = container.querySelector(sectionSelectors[key]);
        expect(element, `missing sidebar section "${key}"`).not.toBeNull();

        return [key, element as Element];
      },
    );

    expectDocumentOrder(sections);
  });

  it("matches the mobile rail footer item order", () => {
    registerTestPlugin();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <JotaiProvider>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider delayDuration={0}>
              <AppCommandProvider>
                <SidebarProvider>
                  <SidebarFooterStateProvider>
                    <MobileBottomRail settings={null}>
                      <SidebarMenu aria-label="Footer actions">
                        <PluginSidebarFooterItems
                          placement="footer"
                          onCustomize={() => {}}
                          activeDisclosureKey={null}
                          onDisclosureCommand={() => {}}
                          onNavigate={() => {}}
                        />
                      </SidebarMenu>
                    </MobileBottomRail>
                  </SidebarFooterStateProvider>
                </SidebarProvider>
              </AppCommandProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </JotaiProvider>
      </MemoryRouter>,
    );

    const footer = container.querySelector(
      '[data-testid="sidebar-bottom-rail"]',
    );

    expect(footer).not.toBeNull();

    const footerSelectors: Record<string, () => Element | null> = {
      "plugin-footer-items": () =>
        footer!.querySelector('button[aria-label="Anatomy footer action"]'),
    };

    expect(Object.keys(footerSelectors).sort()).toEqual(
      [...manifest.sidebarFooter].sort(),
    );

    const items = manifest.sidebarFooter.map((key): [string, Element] => {
      const element = footerSelectors[key]();
      expect(element, `missing footer item "${key}"`).not.toBeNull();

      return [key, element as Element];
    });

    expectDocumentOrder(items);
  });

  it("matches the message action bar's order", () => {
    render(
      <TooltipProvider delayDuration={0}>
        <MessageActionBar
          timestamp={0}
          alignment="start"
          actions={buildMessageActions({
            messageText: "hello",
            onAddToChat: () => {},
            onEdit: () => {},
            onFork: () => {},
            pluginActions: [
              {
                key: "anatomy-plugin-action",
                pluginId: null,
                icon: null,
                label: "Anatomy message action",
                onSelect: () => {},
              },
            ],
          })}
        />
      </TooltipProvider>,
    );

    const actionLabels: Record<string, string> = {
      copy: "Copy message",
      edit: "Edit message",
      "plugin-actions": "Anatomy message action",
    };

    expect(Object.keys(actionLabels).sort()).toEqual(
      [...manifest.messageActionBar].sort(),
    );

    const buttons = manifest.messageActionBar.map((key): [string, Element] => {
      const element = screen.getByLabelText(actionLabels[key]);

      return [key, element];
    });

    expectDocumentOrder(buttons);
  });
});
