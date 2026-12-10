// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { buildNativeReadDocument } from "@omnyo/client-core/native-read-document";

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each([false, true])(
  "keeps the latest viewport and reveals deduplicated saved historical rows with their image (legacy=%s)",
  async (legacy) => {
    const now = Date.now(),
      origin = location.origin;

    const grant = {
      serverOrigin: origin,
      serverIdentity: "server",
      memberId: "member",
      runtimeId: "runtime",
      projectIds: ["p"],
      threadIds: ["thr_t"],
      issuedAt: now,
      expiresAt: now + 60000,
    };

    const old = {
      id: "old",
      threadId: "thr_t",
      kind: "conversation",
      role: "assistant",
      text: "Historical screenshot",
      sourceSeqStart: 1,
    };

    const recent = Array.from({ length: 8 }, (_, i) => ({
      ...old,
      id: `recent-${i}`,
      text: `Recent ${i}`,
      sourceSeqStart: 100 + i,
    }));

    const record = {
      schema: 3,
      scope: JSON.stringify([
        JSON.stringify([origin, "server"]),
        "member",
        "runtime",
      ]),
      origin,
      threadId: "thr_t",
      runtimeId: "runtime",
      savedAt: now,
      coverage: "first-screen",
      bootstrap: {
        id: "thr_t",
        projectId: "p",
        title: "Saved chat",
        archivedAt: null,
        deletedAt: null,
        visibility: "visible",
      },
      timeline: { runtimeId: "runtime", rows: recent },
      ...(!legacy
        ? {
            encounteredRows: [old, old, recent[0]],
            thumbnails: [
              {
                src: "/api/v1/projects/p/attachments/content?path=old.png&thumbnailWidth=640&thumbnailMode=fast",
                blob: new Blob(["image"], { type: "image/png" }),
                capturedAt: now,
                expiresAt: now + 60000,
                rowIds: ["old"],
              },
            ],
          }
        : {}),
    };

    vi.stubGlobal("indexedDB", {
      open: () => {
        const open: any = {
          result: {
            objectStoreNames: { contains: () => true },
            close() {},
            transaction: () => ({
              objectStore: () => ({
                get: () => {
                  const request: any = { result: record };
                  setTimeout(() => request.onsuccess?.(), 0);

                  return request;
                },
              }),
            }),
          },
        };

        setTimeout(() => open.onsuccess?.(), 0);

        return open;
      },
    });
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:historical";
        static revokeObjectURL = vi.fn();
      },
    );
    const html = buildNativeReadDocument(grant, "/projects/p/threads/thr_t");
    const code = html.match(/<script>([\s\S]*?)<\/script>/u)![1]!;
    expect(html).toContain(
      "sha256-" + createHash("sha256").update(code).digest("base64"),
    );
    document.documentElement.innerHTML = html
      .replace(/<!doctype html>/iu, "")
      .replace(/<\/?html>/gu, "");
    new Function(code)();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("article")).toHaveLength(8),
    );
    expect(document.body.textContent).not.toContain("Historical screenshot");

    const earlier = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Earlier messages",
    );

    if (legacy) expect(earlier).toBeUndefined();
    else {
      earlier!.click();
      expect(document.querySelectorAll("article")).toHaveLength(9);
      const row = document.querySelector('[data-timeline-row-id="old"]');
      expect(row?.textContent).toBe("Historical screenshot");
      expect(row?.querySelector("img")?.src).toBe("blob:historical");
    }
  },
);
