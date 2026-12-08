// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  PluginPageBreadcrumbsContext,
  type PluginPageBreadcrumbs,
  usePluginPageBreadcrumbs,
  useResolvedPluginPageBreadcrumbs,
} from "./plugin-page-breadcrumbs";

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: {
      projects: [{ id: "proj_omnyo", name: "omnyo" }],
      personalProject: { id: "personal", name: "Personal" },
    },
  }),
}));

afterEach(cleanup);

function Page({ breadcrumbs }: { breadcrumbs: PluginPageBreadcrumbs | null }) {
  usePluginPageBreadcrumbs(breadcrumbs);

  return null;
}

function Header({ showPage }: { showPage: boolean }) {
  const [breadcrumbs, setBreadcrumbs] = useState<PluginPageBreadcrumbs | null>(
    null,
  );

  const resolved = useResolvedPluginPageBreadcrumbs(breadcrumbs);

  return (
    <PluginPageBreadcrumbsContext.Provider value={setBreadcrumbs}>
      <output>
        {resolved === null
          ? "panel title"
          : resolved
              .map((crumb) => `${crumb.label}${crumb.to ? `→${crumb.to}` : ""}`)
              .join(" › ")}
      </output>
      {showPage ? (
        <Page
          breadcrumbs={[
            { projectId: "proj_omnyo" },
            {
              label: "GitHub events watcher",
              href: "/plugins/state-machines/machines/m/watcher",
            },
            { label: "Run abc" },
          ]}
        />
      ) : null}
    </PluginPageBreadcrumbsContext.Provider>
  );
}

it("shows the page's path with the project's sidebar name and clears it on unmount", () => {
  const { rerender } = render(<Header showPage />);

  expect(screen.getByRole("status").textContent).toBe(
    "omnyo→/projects/proj_omnyo › GitHub events watcher→/plugins/state-machines/machines/m/watcher › Run abc",
  );

  rerender(<Header showPage={false} />);
  expect(screen.getByRole("status").textContent).toBe("panel title");
});

it("rejects links that leave the app", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  expect(() =>
    render(
      <Page breadcrumbs={[{ label: "Elsewhere", href: "//evil.example" }]} />,
    ),
  ).toThrow();
});
