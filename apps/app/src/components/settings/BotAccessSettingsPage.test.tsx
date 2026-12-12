// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { buildBridgeEventScript } from "@omnyo/client-core/mobile-bridge";
import {
  botAccessCommandSchema,
  type BotAccessEntry,
  type BotAccessState,
} from "@omnyo/server-contract";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { BotAccessGate, BotAccessSettingsPage } from "./BotAccessSettingsPage";

const phone: BotAccessEntry = {
  id: "13b2e3a9-9b12-4202-9dec-0f0095c09c15",
  device: "iPhone (direct)",
  tier: "review",
  expiresAt: Date.now() + 300_000,
};

const owner: BotAccessEntry = {
  ...phone,
  id: "834fdc1d-d177-478f-9fbe-a9b55b40e966",
  device: "Omnyo desktop",
  tier: "admin",
};

const idle: BotAccessState = {
  status: "idle",
  account: "Alex",
  installation: "Design studio",
  adminRoute: null,
  current: null,
  requests: [],
  sessions: [],
};

const admin: BotAccessState = {
  ...idle,
  status: "confirmed",
  current: owner,
  requests: [phone],
  sessions: [owner],
};

function show(
  initial: BotAccessState,
  content: ReactNode = <BotAccessSettingsPage />,
) {
  const client = new QueryClient();
  let state = initial;

  const calls = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(state),
  );

  vi.stubGlobal("fetch", calls);

  const view = render(
    <QueryClientProvider client={client}>{content}</QueryClientProvider>,
  );

  return {
    ...view,
    calls,
    commands: () =>
      calls.mock.calls.map(([, init]) =>
        botAccessCommandSchema.parse(JSON.parse(String(init?.body))),
      ),
    respond(next: BotAccessState) {
      state = next;
    },
    async refresh(next: BotAccessState) {
      state = next;
      await act(async () => {
        await client.invalidateQueries({ queryKey: ["bot-access"] });
      });
    },
  };
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
  vi.unstubAllGlobals();
});

it("requires a deliberate administrator request and uses only the app session", async () => {
  const view = show({ ...idle, adminRoute: "relay" });

  const confirm = await screen.findByRole("button", {
    name: "Confirm administrator access",
  });

  expect(view.commands()).toEqual([{ action: "status" }]);
  view.respond(admin);
  fireEvent.click(confirm);
  await screen.findByText("Trusted devices");
  expect(view.commands().at(-1)).toEqual({
    action: "request",
    tier: "admin",
    device: "Web browser",
  });
  const [url, init] = view.calls.mock.calls[1];
  expect(url).toBe("/api/v1/system/bot-access");
  expect(init).toMatchObject({
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
  });
  const headers = new Headers(init?.headers);
  expect(headers.get("x-omnyo-app-surface")).toBe("web");
  expect(headers.has("authorization")).toBe(false);
});

it("keeps local requests in the desktop dialog, supports cancellation and never confirms itself", async () => {
  vi.stubGlobal("omnyoDesktop", {});
  const local: BotAccessState = { ...idle, adminRoute: "desktop" };
  const view = show(local);
  const request = await screen.findByRole("button", { name: "Request access" });
  view.respond({
    ...local,
    status: "pending",
    current: owner,
    requests: [owner],
  });
  fireEvent.click(request);
  await screen.findByText(owner.id.slice(0, 8));
  expect(screen.queryByRole("button", { name: /^Allow/ })).toBeNull();
  expect(view.commands().at(-1)).toEqual({
    action: "request",
    tier: "admin",
    device: "Omnyo desktop",
  });
  const headers = new Headers(view.calls.mock.calls[1][1]?.headers);
  expect(headers.get("x-omnyo-app-surface")).toBe("desktop");
  view.respond({ ...local, status: "cancelled" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
  await screen.findByText("Request cancelled.");
  expect(view.commands().at(-1)).toEqual({ action: "cancel" });
  expect(screen.getByRole("button", { name: "Request again" })).toBe(
    document.activeElement,
  );
});

it("matches an administrator's decision to the exact device, then previews and revokes access", async () => {
  const view = show(admin);

  const region = await screen.findByRole("region", {
    name: "Device request " + phone.id.slice(0, 8),
  });

  expect(region.textContent).toContain("Design studio");
  expect(region.textContent).toContain("Alex");
  expect(region.textContent).toContain("seven days");
  expect(region.textContent).toContain("can’t edit profiles");
  fireEvent.keyDown(region, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  view.respond({ ...admin, requests: [], sessions: [owner, phone] });
  fireEvent.click(
    screen.getByRole("button", { name: "Allow iPhone (direct)" }),
  );

  const revoke = await screen.findByRole("button", {
    name: /Revoke access for iPhone/,
  });

  expect(view.commands().at(-1)).toEqual({ action: "confirm", id: phone.id });
  expect(revoke.tabIndex).toBe(0);
  fireEvent.click(revoke);
  const preview = await screen.findByRole("dialog");
  expect(preview.textContent).toContain("Work already started continues");
  fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(view.commands()).toHaveLength(2);
  fireEvent.click(revoke);
  view.respond({ ...admin, requests: [] });
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Revoke access",
    }),
  );
  await screen.findByText("Device access revoked.");
  expect(view.commands().at(-1)).toEqual({ action: "revoke", id: phone.id });
  expect(
    screen.queryByRole("button", { name: /Revoke access for iPhone/ }),
  ).toBeNull();
});

it("declines the named device without granting a session", async () => {
  const view = show(admin);
  const decline = await screen.findByRole("button", { name: "Decline" });
  view.respond({ ...admin, requests: [] });
  fireEvent.click(decline);
  await screen.findByText("Device declined.");
  expect(view.commands().at(-1)).toEqual({ action: "decline", id: phone.id });
  expect(screen.queryByText(phone.device)).toBeNull();
});

it("keeps the unsent draft through expiry, reconfirmation and revocation without replay", async () => {
  const send = vi.fn();

  const view = show(
    { ...idle, status: "pending", current: phone },
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea aria-label="Draft" />
      <BotAccessGate required="review">
        <button type="submit">Publish summary</button>
      </BotAccessGate>
    </form>,
  );

  const draft = screen.getByRole("textbox");
  fireEvent.change(draft, { target: { value: "Private report" } });
  await screen.findByText("Waiting for confirmation.");
  await view.refresh({ ...idle, status: "expired", current: phone });
  const again = await screen.findByRole("button", { name: "Request again" });
  expect(document.activeElement).toBe(again);
  expect(screen.getAllByRole("status")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/Confirmation expired/)).toBeNull();
  expect(draft).toHaveProperty("value", "Private report");
  expect(send).not.toHaveBeenCalled();
  view.respond({ ...idle, status: "pending", current: phone });
  fireEvent.click(again);
  await screen.findByText("Waiting for confirmation.");
  await view.refresh({ ...idle, status: "confirmed", current: phone });
  await screen.findByRole("button", { name: "Publish summary" });
  expect(send).not.toHaveBeenCalled();
  await view.refresh({ ...idle, status: "revoked", current: phone });
  await screen.findByText("Bot access revoked.");
  expect(screen.queryByRole("button", { name: "Publish summary" })).toBeNull();
  expect(draft).toHaveProperty("value", "Private report");
  expect(send).not.toHaveBeenCalled();
});

it("holds an admin action on a confirmed reviewer and on account change", async () => {
  const view = show(
    { ...idle, status: "confirmed", current: phone },
    <BotAccessGate required="admin">
      <button type="button">Save permissions</button>
    </BotAccessGate>,
  );

  await screen.findByText(/Only an administrator/);
  expect(screen.queryByRole("button", { name: "Save permissions" })).toBeNull();
  await view.refresh({ ...idle, account: "Another owner" });
  await screen.findByText(/Open Omnyo on the owner/);
  expect(screen.queryByRole("button", { name: "Save permissions" })).toBeNull();
  expect(view.commands().every((input) => input.action === "status")).toBe(
    true,
  );
});

it.each(["direct", "connect"] as const)(
  "checks the %s phone's native session on every WebView mount",
  async (profileMode) => {
    const shell = installNativeShellForTest({
      profileMode,
      capabilities: ["bot-access"],
    });

    const initial: BotAccessState = {
      ...idle,
      status: "confirmed",
      current: phone,
    };

    for (const verified of [true, false]) {
      const view = show(initial);
      await waitFor(() =>
        expect(shell.messages()).toHaveLength(verified ? 1 : 2),
      );
      const message = shell.messages().at(-1);
      expect(message).toMatchObject({
        type: "request",
        request: { kind: "bot-access", payload: { id: phone.id } },
      });

      if (message?.type !== "request") throw new Error("Missing session check");
      expect(
        new Headers(view.calls.mock.calls[0][1]?.headers).get(
          "x-omnyo-app-surface",
        ),
      ).toBe("mobile");
      expect(screen.queryByText("Device confirmed.")).toBeNull();
      act(() => {
        new Function(
          "window",
          buildBridgeEventScript({
            type: "response",
            id: message.id,
            response: { ok: true, result: { verified } },
          }),
        )(window);
      });

      if (verified) await screen.findByText("Device confirmed.");
      else await screen.findByRole("alert");
      expect(
        screen.queryByRole("button", { name: /Allow|Decline/ }),
      ).toBeNull();
      view.unmount();
    }
  },
);

it("holds when the mobile build cannot verify the server session", async () => {
  installNativeShellForTest({ capabilities: [] });
  const view = show(admin);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Update the Omnyo app",
  );
  expect(view.calls).not.toHaveBeenCalled();
});

it("limits a fresh phone to a review request and never confirms its own request", async () => {
  installNativeShellForTest({
    profileMode: "direct",
    capabilities: ["bot-access"],
  });
  const view = show({ ...idle, adminRoute: "relay" });
  const request = await screen.findByRole("button", { name: "Request access" });
  expect(screen.getByText(/Review only. Ask bots/).textContent).toContain(
    "can’t edit profiles",
  );
  view.respond({
    ...idle,
    status: "pending",
    current: phone,
    requests: [phone],
  });
  fireEvent.click(request);
  await screen.findByText(phone.id.slice(0, 8));
  expect(view.commands().at(-1)).toEqual({
    action: "request",
    tier: "review",
    device: phone.device,
  });
  expect(screen.queryByRole("button", { name: /Allow|Decline/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel request" })).toBeTruthy();
});

it("rechecks a stale decision without replaying it on recovery", async () => {
  const view = show(admin);

  const allow = await screen.findByRole("button", {
    name: "Allow iPhone (direct)",
  });

  view.calls.mockResolvedValueOnce(new Response(null, { status: 409 }));
  fireEvent.click(allow);
  await screen.findByRole("alert");
  view.respond({ ...admin, requests: [] });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await screen.findByText("Trusted devices");
  expect(view.commands().map((input) => input.action)).toEqual([
    "status",
    "confirm",
    "status",
  ]);
  expect(screen.queryByRole("button", { name: /Allow|Decline/ })).toBeNull();
});
