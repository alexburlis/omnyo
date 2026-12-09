// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { setThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import {
  readCachedSidebarBootstrap,
  writeCachedSidebarBootstrap,
  resetSidebarBootstrapCacheForTest,
} from "./sidebar-bootstrap-cache";

vi.mock("./enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => "coverage",
}));

afterEach(() => {
  setThreadOpenReadAuthority(null);
  localStorage.clear();
  resetSidebarBootstrapCacheForTest();
});

it("saves all54 authorized titles across23 projects and more than30 in one project", () => {
  for (const counts of [
    [45, ...Array(9).fill(1), ...Array(13).fill(0)],
    [54],
  ]) {
    if (counts.length === 23)
      expect(counts.reduce((sum, count) => sum + Math.min(30, count), 0)).toBe(
        39,
      );

    const projects = counts.map((count, index) =>
      makeProjectWithThreadsResponse({
        id: `p${index}`,
        threads: Array.from({ length: count }, (_, n) =>
          makeThreadListEntry({
            id: `p${index}-t${n}`,
            projectId: `p${index}`,
          }),
        ),
      }),
    );

    const catalog = makeSidebarBootstrapResponse({ projects });
    setThreadOpenReadAuthority({
      source: "live",
      enrollment: "coverage",
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set([
        ...projects.map((project) => project.id),
        catalog.personalProject.id,
      ]),
      threadIds: new Set(
        projects.flatMap((project) =>
          project.threads.map((thread) => thread.id),
        ),
      ),
    });
    writeCachedSidebarBootstrap(catalog);
    expect(
      readCachedSidebarBootstrap()?.projects.flatMap(
        (project) => project.threads,
      ),
    ).toHaveLength(54);
  }
});
