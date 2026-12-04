// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  captureCurrentContext,
  extractQueryKeys,
  installClientErrorBuffer,
  normalizeRoutePath,
  summarizeContextChips,
} from "../src/context-snapshot.ts";

describe("context snapshot collector", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    window.history.replaceState(null, "", "/");
  });

  it("normalizes thread and project IDs and omits query values", () => {
    expect(normalizeRoutePath("/projects/proj_abc123/threads/thr_xyz999/files")).toEqual({
      routePath: "/projects/proj_abc123/threads/thr_xyz999/files",
      routePattern: "/projects/:projectId/threads/:threadId/files",
    });

    expect(extractQueryKeys("?tab=terminal&secret=hunter2&tab=diff")).toEqual(["tab", "secret"]);
  });

  it("captures structural context while dropping panel labels and capturing recent errors", () => {
    window.history.replaceState(null, "", "/threads/thr_alpha1?pane=right&token=secret123");

    const releaseMeta = document.createElement("meta");
    releaseMeta.setAttribute("name", "omnyo-web-release");
    releaseMeta.setAttribute("content", "web-001122");
    document.head.appendChild(releaseMeta);

    document.documentElement.classList.add("dark");
    document.body.innerHTML = `
      <div data-thread-window=""></div>
      <div data-thread-window=""></div>
    `;

    const errors = installClientErrorBuffer(window);
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("Cannot read property Bearer tok_1234567890"),
        message: "TypeError",
      }),
    );

    const snapshot = captureCurrentContext({
      visibleContext: {
        view: "thread",
        projectId: "proj_one",
        threadId: "thr_alpha1",
        panel: {
          kind: "file",
          label: "SECRET_FILE_TITLE_DO_NOT_INCLUDE.md",
          resourceId: "res_1",
        },
      },
      appContext: { projectId: "proj_one", threadId: "thr_alpha1" },
      recentErrors: errors.read(),
      doc: document,
      win: window,
    });

    errors.dispose();

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("SECRET_FILE_TITLE_DO_NOT_INCLUDE");
    expect(serialized).not.toContain("secret123");
    expect(serialized).not.toContain("tok_1234567890");
    expect(snapshot.routePattern).toBe("/threads/:threadId");
    expect(snapshot.queryKeys).toEqual(["pane", "token"]);
    expect(snapshot.panel).toEqual({ kind: "file", hasResource: true });
    expect(snapshot.layout.splitPaneCount).toBe(2);
    expect(snapshot.clientRelease.webRelease).toBe("web-001122");
    expect(snapshot.recentErrors).toHaveLength(1);

    const chips = summarizeContextChips(snapshot);
    expect(chips.map((c) => c.label)).toContain("View");
    expect(chips.map((c) => c.label)).toContain("Splits");
    expect(chips.map((c) => c.label)).toContain("Errors");
  });
});
