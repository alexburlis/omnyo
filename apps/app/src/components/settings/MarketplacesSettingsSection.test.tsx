// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getNotifications,
  resetNotificationStore,
} from "@/lib/notifications/notification-store";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { MarketplacesSettingsSection } from "./MarketplacesSettingsSection";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const OFFICIAL = {
  name: "omnyo-official",
  displayName: "Omnyo Official",
  description: null,
  official: true,
  sourceKind: "path",
  source: "/app/builtin-plugins",
  resolvedCommit: null,
  entryCount: 3,
  lastRefreshAt: 1_700_000_000_000,
  lastAttemptAt: 1_700_000_000_000,
  lastError: null,
};

const ACME = {
  ...OFFICIAL,
  name: "acme-plugins",
  displayName: "Acme Plugins",
  official: false,
  source: "https://acme.test/marketplace.json",
  entryCount: 2,
};

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(
  marketplaces: unknown[],
  addResponse = jsonResponse({ ok: true, marketplace: ACME }),
): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });

      if (url === "/api/v1/marketplaces" && init?.method !== "POST") {
        return jsonResponse({ marketplaces });
      }

      if (url === "/api/v1/marketplaces") {
        return addResponse;
      }

      if (
        url.startsWith("/api/v1/marketplaces/") &&
        init?.method === "DELETE"
      ) {
        return jsonResponse({ ok: true, convertedPluginIds: ["notes"] });
      }

      return jsonResponse({ error: "not found" }, 404);
    }),
  );

  return requests;
}

afterEach(() => {
  cleanup();
  resetNotificationStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MarketplacesSettingsSection", () => {
  it("shows a refresh only on the affected marketplace and blocks repeat requests", async () => {
    let finish!: (response: Response) => void;

    const request = new Promise<Response>((resolve) => {
      finish = resolve;
    });

    const refresh = vi.fn(() => request);
    vi.stubGlobal("fetch", (url: string) =>
      url.endsWith("/refresh")
        ? refresh()
        : Promise.resolve(jsonResponse({ marketplaces: [OFFICIAL, ACME] })),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    const button = await screen.findByRole("button", {
      name: "Refresh Acme Plugins",
    });

    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.textContent).toMatch(/Refreshing/);
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      screen
        .getByRole("button", { name: "Refresh Omnyo Official" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await act(async () => finish(jsonResponse({ error: "offline" }, 503)));
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(button.textContent).toBe("Refresh");
  });

  it("adds a marketplace through the server route", async () => {
    const requests = stubFetch([OFFICIAL]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: " https://acme.test/marketplace.json " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      const post = requests.find(
        (request) =>
          request.url === "/api/v1/marketplaces" &&
          request.init?.method === "POST",
      );

      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source: "https://acme.test/marketplace.json",
      });
    });
  });

  it("offers a subdirectory for a git source and sends it with the source", async () => {
    const requests = stubFetch([OFFICIAL]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    expect(screen.queryByLabelText("Marketplace subdirectory")).toBe(null);
    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "git:https://github.com/acme/agent-plugins.git@main" },
    });
    fireEvent.change(screen.getByLabelText("Marketplace subdirectory"), {
      target: { value: " omnyo " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      const post = requests.find(
        (request) =>
          request.url === "/api/v1/marketplaces" &&
          request.init?.method === "POST",
      );

      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source: "git:https://github.com/acme/agent-plugins.git@main",
        subdirectory: "omnyo",
      });
    });
  });

  it("drops a typed subdirectory when the source is no longer a git source", async () => {
    const requests = stubFetch([OFFICIAL]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "git:https://github.com/acme/agent-plugins.git" },
    });
    fireEvent.change(screen.getByLabelText("Marketplace subdirectory"), {
      target: { value: "omnyo" },
    });
    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "https://acme.test/marketplace.json" },
    });
    expect(screen.queryByLabelText("Marketplace subdirectory")).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      const post = requests.find(
        (request) =>
          request.url === "/api/v1/marketplaces" &&
          request.init?.method === "POST",
      );

      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source: "https://acme.test/marketplace.json",
      });
    });
  });

  it("shows the subdirectory a git marketplace is read from", async () => {
    stubFetch([
      OFFICIAL,
      {
        ...ACME,
        sourceKind: "git",
        source: "git:https://acme.test/repo.git@main",
        subdirectory: "omnyo",
      },
    ]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    expect(
      await screen.findByText(
        "git:https://acme.test/repo.git@main · subdirectory omnyo",
      ),
    ).toBeTruthy();
  });

  it("retains one alert when adding a marketplace fails", async () => {
    stubFetch(
      [OFFICIAL],
      jsonResponse({ error: "marketplace directory does not exist" }, 400),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "path:/missing-marketplace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      expect(getNotifications()).toEqual([
        expect.objectContaining({
          title: "Adding the marketplace failed",
          description: "marketplace directory does not exist",
        }),
      ]);
    });
  });

  it("offers Remove only for marketplaces other than omnyo-official", async () => {
    stubFetch([OFFICIAL, ACME]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    await screen.findByText("Acme Plugins");
    expect(
      screen.queryByRole("button", { name: `Remove ${OFFICIAL.displayName}` }),
    ).toBe(null);
    expect(
      screen.getByRole("button", { name: "Remove Acme Plugins" }),
    ).toBeTruthy();
  });

  it("says removal keeps installed plugins running before confirming", async () => {
    const requests = stubFetch([OFFICIAL, ACME]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove Acme Plugins" }),
    );
    expect(screen.getByText(/keep running as direct installs/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await vi.waitFor(() => {
      expect(
        requests.some(
          (request) =>
            request.url === "/api/v1/marketplaces/acme-plugins" &&
            request.init?.method === "DELETE",
        ),
      ).toBe(true);
    });
  });

  it("applies optimistic add and remove without locking buttons and rolls back on failure", async () => {
    let resolveAdd!: (response: Response) => void;
    let resolveRemove!: (response: Response) => void;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/marketplaces" && init?.method !== "POST") {
          return jsonResponse({ marketplaces: [OFFICIAL, ACME] });
        }

        if (url === "/api/v1/marketplaces" && init?.method === "POST") {
          return new Promise<Response>((resolve) => {
            resolveAdd = resolve;
          });
        }

        if (
          url === "/api/v1/marketplaces/acme-plugins" &&
          init?.method === "DELETE"
        ) {
          return new Promise<Response>((resolve) => {
            resolveRemove = resolve;
          });
        }

        return jsonResponse({ error: "not found" }, 404);
      }),
    );

    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    await screen.findByText("Acme Plugins");

    const sourceInput = screen.getByLabelText(
      "Marketplace source",
    ) as HTMLInputElement;

    fireEvent.change(sourceInput, {
      target: { value: "https://beta.test/marketplace.json" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Adding…" })).toBeNull();
    expect(screen.getByText("Checking catalog…").getAttribute("role")).toBe(
      "status",
    );
    expect(sourceInput.value).toBe("");
    expect(screen.getByText("https://beta.test/marketplace.json")).toBeTruthy();

    await vi.waitFor(() => expect(resolveAdd).toBeDefined());
    resolveAdd(jsonResponse({ error: "add failed" }, 400));

    await vi.waitFor(() => {
      expect(
        screen.queryByText("https://beta.test/marketplace.json"),
      ).toBeNull();
    });
    expect(sourceInput.value).toBe("https://beta.test/marketplace.json");

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Acme Plugins" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    expect(screen.queryByText("Acme Plugins")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    await vi.waitFor(() => expect(resolveRemove).toBeDefined());
    resolveRemove(jsonResponse({ error: "remove failed" }, 500));

    expect(await screen.findByText("Acme Plugins")).toBeTruthy();
  });
});
