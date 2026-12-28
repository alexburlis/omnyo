// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { createAppQueryClient } from "@/lib/query-client";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { ManagedPreviewLink } from "./managed-preview-link.js";
import { PreviewAnnouncementsProvider } from "./preview-announcements.js";

vi.mock("@/lib/mutation-errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mutation-errors")>()),
  showMutationErrorToast: vi.fn(),
}));

let viewerHostId: string | null = null;

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ localDaemonHostId: viewerHostId }),
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onConnected: () => () => {},
    onChanged: () => () => {},
  },
}));

const clients: QueryClient[] = [];

const original = "http://localhost:4399/compare/superwhisper?fixture=1#ready";

const binding = {
  id: "prv_fixture_1234",
  projectId: "proj_fixture",
  threadId: "thr_fixture",
  environmentId: "env_fixture",
  hostId: "host_mac",
  hostName: "Mac Pro",
  url: original,
  remoteUrl: "/preview/prv_fixture_1234/compare/superwhisper?fixture=1#ready",
  createdAt: 0,
};

let state = "stopped";

let registered = true;

let complete: ((response: Response) => void) | null = null;

beforeEach(() => {
  viewerHostId = null;
  state = "stopped";
  registered = true;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.callback(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      ).pathname;

      if (path.endsWith("/restart"))
        return new Promise<Response>((resolve) => {
          complete = resolve;
        });

      if (path.endsWith("/status"))
        return Response.json({
          state,
          checkedAt: Date.now(),
          detail: null,
          runId: state === "online" ? "run_fixture" : null,
        });

      return Response.json({
        previews: registered ? [binding] : [],
        sourceHost: { id: "host_mac", name: "Mac Pro" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();

  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  complete = null;
});

function show(href = original) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PreviewAnnouncementsProvider>
          <p>
            Open{" "}
            <ManagedPreviewLink href={href} threadId="thr_fixture" enabled>
              comparison preview
            </ManagedPreviewLink>
            .
          </p>
        </PreviewAnnouncementsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("inline managed preview", () => {
  it.each([
    "http://localhost:4399/compare/superwhisper?fixture=1#ready",
    "http://127.0.0.1:4399/compare/superwhisper?fixture=1#ready",
    "http://[::1]:4399/compare/superwhisper?fixture=1#ready",
  ])(
    "normalizes owner URL %s to localhost and routes unproven viewers through Omnyo",
    async (inputHref) => {
      viewerHostId = "host_mac";
      state = "online";
      const isIpv6 = inputHref.includes("[::1]");

      if (isIpv6) registered = false;
      show(inputHref);
      await waitFor(() =>
        expect(screen.getByRole("link").getAttribute("href")).toBe(original),
      );
      expect(screen.queryByRole("button")).toBeNull();
      cleanup();
      registered = true;
      viewerHostId = null;
      show(inputHref);

      if (isIpv6) {
        await screen.findAllByText(/Only on Mac Pro/);
        expect(screen.queryByRole("link")).toBeNull();
      } else {
        await waitFor(() =>
          expect(screen.getByRole("link").getAttribute("href")).toBe(
            binding.remoteUrl,
          ),
        );
      }

      cleanup();
      viewerHostId = "host_phone";

      if (!isIpv6) {
        show(inputHref);
        await waitFor(() =>
          expect(screen.getByRole("link").getAttribute("href")).toBe(
            binding.remoteUrl,
          ),
        );
      }
    },
  );
  it("recovers in place by one tap and returns keyboard focus to the original link", async () => {
    show();

    const button = await screen.findByRole("button", {
      name: "Restart server on Mac Pro",
    });

    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.textContent).toBe("");
    expect(button.parentElement?.textContent).toContain("Starting on Mac Pro");
    fireEvent.click(button);
    const fetchMock = vi.mocked(fetch);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).endsWith("/restart"),
      ),
    ).toHaveLength(1);
    state = "online";
    await act(async () => {
      complete?.(
        Response.json({
          state,
          checkedAt: Date.now(),
          detail: null,
          runId: "run_fixture",
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("link"));
    expect(screen.getByRole("status").textContent).toBe("Server running");
  });
  it("withholds remote unmanaged links and never offers restart for a foreign port or offline host", async () => {
    registered = false;
    show();
    await screen.findAllByText(/Only on Mac Pro/);
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    registered = true;
    state = "conflict";
    show();
    await screen.findAllByText(/Port 4399 in use/);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    state = "host-offline";
    show();
    await screen.findAllByText(/Mac Pro offline/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("rolls back optimistic starting state and shows a single error toast when restart fails", async () => {
    vi.mocked(showMutationErrorToast).mockClear();

    const client = createAppQueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <PreviewAnnouncementsProvider>
            <p>
              Open{" "}
              <ManagedPreviewLink
                href={original}
                threadId="thr_fixture"
                enabled
              >
                comparison preview
              </ManagedPreviewLink>
              .
            </p>
          </PreviewAnnouncementsProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const button = await screen.findByRole("button", {
      name: "Restart server on Mac Pro",
    });

    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));

    await act(async () => {
      complete?.(new Response(null, { status: 500 }));
    });

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe(
        "Didn't start: Could not reach the preview's computer",
      );
    });
    expect(
      screen.getByText(/Stopped on Mac Pro/).classList.contains("sr-only"),
    ).toBe(true);
    expect(showMutationErrorToast).toHaveBeenCalledTimes(1);
  });
});
