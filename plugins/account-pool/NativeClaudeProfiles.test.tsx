// @vitest-environment jsdom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTestPluginRuntime } from "@omnyo/plugin-sdk/testing/app";
import { formatQuotaLeft } from "./AccountListRow.js";
import {
  NativeClaudeProfiles,
  resetNativeClaudeProfileCacheForTests,
  type ClaudeSetup,
} from "./NativeClaudeProfiles.js";

const client = vi.hoisted(() => ({
  hosts: { list: vi.fn() },
  system: { config: vi.fn() },
  providers: {
    claudeProfiles: {
      list: vi.fn(),
      add: vi.fn(),
      remove: vi.fn(),
      disable: vi.fn(),
      status: vi.fn(),
      usage: vi.fn(),
      loginStart: vi.fn(),
      loginGet: vi.fn(),
      defaultsSet: vi.fn(),
    },
  },
}));

vi.mock("@omnyo/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/plugin-sdk/app")>()),
  useSdk: () => client,
}));

const profile = {
  id: "11111111-1111-4111-8111-111111111111",
  label: "Personal Claude",
  status: "ready",
  loginExpiresAt: null,
};

beforeEach(() => {
  installTestPluginRuntime();
  vi.resetAllMocks();
  resetNativeClaudeProfileCacheForTests();
  client.system.config.mockResolvedValue({ primaryHostId: "host-mac" });
  client.hosts.list.mockResolvedValue([
    { id: "host-mac", name: "Mac", status: "connected" },
  ]);
  client.providers.claudeProfiles.list.mockResolvedValue({
    action: "list",
    supported: true,
    profiles: [profile],
    defaultSelection: { kind: "unprofiled" },
  });
  client.providers.claudeProfiles.usage.mockResolvedValue({
    action: "usage",
    usage: { status: "error", accountEmail: null, planLabel: null },
  });
});

afterEach(cleanup);

function renderProfiles(setup: ClaudeSetup | null = null) {
  const onCloseSetup = vi.fn();
  render(
    <NativeClaudeProfiles
      setup={setup}
      onCloseSetup={onCloseSetup}
      showEmpty
      threshold={0.98}
    />,
  );

  return onCloseSetup;
}

async function submitSetup(name: string) {
  const button = () => screen.getByRole("button", { name });
  await waitFor(() => expect(button().hasAttribute("disabled")).toBe(false));
  fireEvent.click(button());
}

it.each([
  [0, "100% left"],
  [0.02, ">99.9% left"],
  [73, "27% left"],
  [81.32, "18.7% left"],
  [99.9, "0.1% left"],
  [99.98, "<0.1% left"],
  [100, "0% left"],
  [120, "0% left"],
  [Number.NaN, "—"],
] as const)("formats remaining quota at %s percent used", (used, expected) => {
  expect(formatQuotaLeft(used)).toBe(expected);
});

describe("Native Claude accounts", () => {
  it("lists saved accounts from the server machine without a machine picker", async () => {
    client.hosts.list.mockResolvedValue([
      { id: "host-worker", name: "Worker", status: "connected" },
      { id: "host-mac", name: "Mac", status: "connected" },
    ]);
    client.providers.claudeProfiles.list.mockImplementation(
      async ({ hostId }) => ({
        action: "list",
        supported: hostId === "host-mac",
        profiles: hostId === "host-mac" ? [profile] : [],
        defaultSelection: { kind: "unprofiled" },
      }),
    );
    renderProfiles();

    expect(await screen.findByText("Personal Claude")).toBeTruthy();
    expect(screen.getByText("Mac")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "View usage in Claude" }),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("targets a Linux worker for local sign-in and keeps the Mac inventory separate", async () => {
    client.hosts.list.mockResolvedValue([
      { id: "host-linux", name: "Fedora", status: "connected" },
      { id: "host-mac", name: "Mac", status: "connected" },
    ]);

    const worker = {
      ...profile,
      label: "Worker account",
      status: "sign-in-required",
    };

    let ready = false;
    client.providers.claudeProfiles.list.mockImplementation(
      async ({ hostId }) => ({
        action: "list",
        supported: true,
        defaultSelection: { kind: "unprofiled" },
        profiles:
          hostId === "host-mac"
            ? [profile]
            : [{ ...worker, status: ready ? "ready" : worker.status }],
      }),
    );
    client.providers.claudeProfiles.add.mockResolvedValue({
      action: "add",
      profile: worker,
    });
    client.providers.claudeProfiles.loginStart.mockResolvedValue({
      action: "loginStart",
      profile: worker,
      loginState: "idle",
      localSignInCommand:
        "CLAUDE_CONFIG_DIR=/private/profile claude auth login --claudeai",
    });
    client.providers.claudeProfiles.status.mockImplementation(async () => {
      ready = true;

      return { action: "status", profile: { ...worker, status: "ready" } };
    });

    function TestSetup() {
      const [setup, setSetup] = useState<ClaudeSetup | null>("sign-in");

      return (
        <NativeClaudeProfiles
          setup={setup}
          onCloseSetup={() => setSetup(null)}
          showEmpty
          threshold={0.98}
        />
      );
    }

    render(<TestSetup />);

    const select = await screen.findByRole("combobox", {
      name: "Claude machine",
    });

    fireEvent.change(select, { target: { value: "host-linux" } });
    await submitSetup("Sign in");
    await screen.findByText("Sign in on Fedora");
    expect(
      client.providers.claudeProfiles.loginStart,
    ).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-linux",
      profileId: profile.id,
    });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/claude auth login/u)).toBeTruthy();
    const check = screen.getByRole("button", { name: "Check sign-in" });
    await waitFor(() => expect(check.hasAttribute("disabled")).toBe(false));
    fireEvent.click(check);
    await waitFor(() =>
      expect(client.providers.claudeProfiles.usage).toHaveBeenCalledWith({
        hostId: "host-linux",
        profileId: profile.id,
      }),
    );
    expect(client.providers.claudeProfiles.usage).toHaveBeenCalledWith({
      hostId: "host-mac",
      profileId: profile.id,
    });
    expect(screen.getByText("Worker account")).toBeTruthy();
    expect(screen.getByText("Personal Claude")).toBeTruthy();
  });
  it("shows the verified email, plan and only the usage windows Claude reports", async () => {
    client.providers.claudeProfiles.usage.mockResolvedValue({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "claude@example.com",
        planLabel: "Max",
        windows: [{ label: "7D", usedPercent: 30, resetsAt: null }],
      },
    });
    renderProfiles();

    expect(await screen.findByText("claude@example.com")).toBeTruthy();
    expect(screen.getByText("Personal Claude")).toBeTruthy();
    expect(screen.getByText("Max")).toBeTruthy();
    expect(screen.getByText("70% left")).toBeTruthy();
    expect(screen.queryByText("5H")).toBeNull();
    expect(
      client.providers.claudeProfiles.usage,
    ).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-mac",
      profileId: profile.id,
    });
  });
  it("keeps retirement available without the CLI and reports an unconfirmed removal", async () => {
    const api = client.providers.claudeProfiles;

    const unsupported = {
      action: "list",
      supported: false,
      defaultSelection: { kind: "unprofiled" },
    };

    api.list
      .mockResolvedValueOnce({
        ...unsupported,
        profiles: [{ ...profile, status: "unavailable" }],
      })
      .mockResolvedValue({
        ...unsupported,
        profiles: [],
        unavailableReason: "host-disconnected",
      });
    api.remove.mockRejectedValueOnce(new Error("Connection lost"));
    renderProfiles();
    await screen.findByText("Unavailable");
    expect(api.usage).not.toHaveBeenCalled();
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Personal Claude actions" }),
    );

    const retire = await screen.findByRole("menuitem", {
      name: "Retire from new chats…",
    });

    expect(
      screen.queryByRole("menuitem", { name: "Check sign-in status" }),
    ).toBeNull();
    fireEvent.click(retire);
    await screen.findByText(/Existing chats and their history are preserved/);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retire from new chats" }),
    );
    await screen.findByText(/Connection lost/);
    expect(screen.getByText("Personal Claude")).toBeTruthy();
    expect(api.remove).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-mac",
      profileId: profile.id,
    });
    expect(api.disable).not.toHaveBeenCalled();

    api.remove.mockResolvedValueOnce({
      action: "remove",
      profileId: profile.id,
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No accounts yet.");
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Personal Claude")).toBeNull();
  });

  it("disables setup on an unsupported server", async () => {
    client.providers.claudeProfiles.list.mockResolvedValue({
      action: "list",
      supported: false,
      profiles: [],
      defaultSelection: { kind: "unprofiled" },
    });
    renderProfiles("sign-in");
    await screen.findByText(
      "Claude account setup is unavailable on this machine.",
    );
    expect(
      screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("adds a profile then starts native browser sign-in without an auth-code form", async () => {
    client.providers.claudeProfiles.add.mockResolvedValue({
      action: "add",
      profile,
    });
    client.providers.claudeProfiles.loginStart.mockResolvedValue({
      action: "loginStart",
      profile,
      loginState: "running",
    });
    const close = renderProfiles("sign-in");
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Sign in" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText("Finish sign-in in the browser on Mac.");
    expect(client.providers.claudeProfiles.add).toHaveBeenCalledExactlyOnceWith(
      { hostId: "host-mac", label: "Claude account 2" },
    );
    expect(
      client.providers.claudeProfiles.loginStart,
    ).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-mac",
      profileId: profile.id,
    });
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(
      screen.getByRole("textbox", { name: "Claude account name" }),
    ).toBeTruthy();
    expect(close).toHaveBeenCalledOnce();
  });

  it("shows the new account details after browser sign-in finishes", async () => {
    const unsignedProfile = {
      ...profile,
      label: "Claude account 2",
      status: "sign-in-required",
    };

    client.providers.claudeProfiles.list.mockResolvedValue({
      action: "list",
      supported: true,
      profiles: [unsignedProfile],
      defaultSelection: { kind: "unprofiled" },
    });
    client.providers.claudeProfiles.add.mockResolvedValue({
      action: "add",
      profile: unsignedProfile,
    });
    client.providers.claudeProfiles.loginStart.mockResolvedValue({
      action: "loginStart",
      profile: unsignedProfile,
      loginState: "running",
    });
    client.providers.claudeProfiles.loginGet
      .mockResolvedValueOnce({
        action: "loginGet",
        profile: unsignedProfile,
        loginState: "running",
      })
      .mockResolvedValue({
        action: "loginGet",
        profile: { ...profile, label: unsignedProfile.label },
        loginState: "finished",
      });
    client.providers.claudeProfiles.usage.mockResolvedValue({
      action: "usage",
      usage: {
        status: "ok",
        accountEmail: "new@example.com",
        planLabel: "Max",
        windows: [{ label: "7D", usedPercent: 30, resetsAt: null }],
      },
    });

    renderProfiles("sign-in");
    await submitSetup("Sign in");

    await screen.findByText("Finish sign-in in the browser on Mac.");
    expect(client.providers.claudeProfiles.usage).not.toHaveBeenCalled();
    expect(
      await screen.findByText("new@example.com", {}, { timeout: 4_000 }),
    ).toBeTruthy();
    expect(screen.getByText("Max")).toBeTruthy();
    expect(screen.getByText("70% left")).toBeTruthy();
    expect(screen.queryByText(unsignedProfile.label)).toBeNull();
    expect(
      screen.queryByText("Finish sign-in in the browser on Mac."),
    ).toBeNull();
  });

  it("changes the default only on the explicit action", async () => {
    renderProfiles();
    await screen.findByText("Personal Claude");
    expect(client.providers.claudeProfiles.defaultsSet).not.toHaveBeenCalled();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Personal Claude actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Make default" }),
    );
    await waitFor(() =>
      expect(
        client.providers.claudeProfiles.defaultsSet,
      ).toHaveBeenCalledExactlyOnceWith({
        hostId: "host-mac",
        selection: { kind: "profile", profileId: profile.id },
      }),
    );
  });

  it("explains a duplicate account without enabling it or fetching usage", async () => {
    client.providers.claudeProfiles.list.mockResolvedValue({
      action: "list",
      supported: true,
      profiles: [{ ...profile, status: "duplicate-account" }],
      defaultSelection: { kind: "unprofiled" },
    });
    renderProfiles();

    expect(await screen.findByText("Account already added")).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Personal Claude actions" }),
    );
    expect(
      await screen.findByRole("menuitem", {
        name: "Sign in with a different account…",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Make default" })).toBeNull();
    expect(client.providers.claudeProfiles.usage).not.toHaveBeenCalled();
  });

  it("adopts the sign-in on the selected machine", async () => {
    client.providers.claudeProfiles.add.mockResolvedValue({
      action: "add",
      profile,
    });
    const close = renderProfiles("adopt");
    await submitSetup("Use existing sign-in");

    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(client.providers.claudeProfiles.add).toHaveBeenCalledExactlyOnceWith(
      {
        hostId: "host-mac",
        label: "Existing Claude sign-in",
        adoptExisting: true,
      },
    );
    expect(client.providers.claudeProfiles.loginStart).not.toHaveBeenCalled();
  });

  it("removes only the confirmed account and refreshes the list", async () => {
    const other = {
      ...profile,
      id: "22222222-2222-4222-8222-222222222222",
      label: "Keep this account",
    };

    const list = {
      action: "list",
      supported: true,
      defaultSelection: { kind: "unprofiled" },
    };

    client.providers.claudeProfiles.list.mockResolvedValue({
      ...list,
      profiles: [profile, other],
    });
    client.providers.claudeProfiles.remove.mockImplementation(async () => {
      client.providers.claudeProfiles.list.mockResolvedValue({
        ...list,
        profiles: [other],
      });

      return { action: "remove", profileId: profile.id };
    });
    renderProfiles();

    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Personal Claude actions" }),
    );
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual([
      "Make default",
      "Refresh usage",
      "Sign in again…",
      "Check sign-in status",
      "Retire from new chats…",
      "Disable & revoke now…",
    ]);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Retire from new chats…" }),
    );
    await screen.findByRole("dialog", {
      name: "Retire Personal Claude from new chats?",
    });
    expect(client.providers.claudeProfiles.remove).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Retire from new chats" }),
    );

    await waitFor(() =>
      expect(screen.queryByText("Personal Claude")).toBeNull(),
    );
    expect(screen.getByText("Keep this account")).toBeTruthy();
    expect(
      client.providers.claudeProfiles.remove,
    ).toHaveBeenCalledExactlyOnceWith({
      hostId: "host-mac",
      profileId: profile.id,
    });
  });

  it("disables and revokes a native Claude profile immediately when confirmed", async () => {
    client.providers.claudeProfiles.disable.mockResolvedValue({
      action: "disable",
      profileId: profile.id,
      disabledAt: 1_796_500_000_000,
    });
    renderProfiles();

    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Personal Claude actions" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Disable & revoke now…" }),
    );
    await screen.findByRole("dialog", {
      name: "Disable Personal Claude and revoke it now?",
    });
    expect(client.providers.claudeProfiles.disable).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Disable & revoke now" }),
    );

    await waitFor(() =>
      expect(
        client.providers.claudeProfiles.disable,
      ).toHaveBeenCalledExactlyOnceWith({
        hostId: "host-mac",
        profileId: profile.id,
      }),
    );
  });
});
