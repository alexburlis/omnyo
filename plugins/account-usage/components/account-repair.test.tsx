// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/react";
import {
  createFakePluginHost,
  makeThreadResponse,
  makeTurnFailedEvent,
} from "@omnyo/plugin-sdk/testing";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type { RenderedSlot } from "@omnyo/plugin-sdk/testing/app";
import plugin from "../server.ts";
import { UsagePanel } from "./usage-panel.tsx";
import type { AccountSummary } from "../lib/pool-contracts.ts";
import { accountProblem } from "../lib/account-problem.ts";
import { invalidateResetCredits } from "./reset-credits-cache.ts";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";

const VERIFICATION_URL = "https://auth.openai.com/codex/device";

const mounts: RenderedSlot[] = [];

const account = (
  provider: "claude" | "codex",
  kind: string,
  error: string | null,
): AccountSummary => ({
  id: ACCOUNT_ID,
  provider,
  kind,
  enabled: true,
  label: null,
  email: "work@example.com",
  subscriptionType: null,
  priority: 1,
  lastUsedAt: null,
  fiveHourUtilization: null,
  fiveHourResetAt: null,
  fiveHourStatus: null,
  sevenDayUtilization: null,
  sevenDayResetAt: null,
  sevenDayStatus: null,
  familyWeekly: {},
  limitWindows: [],
  observedAt: Date.now(),
  heldUntil: null,
  error,
  inFlight: 0,
  status: error === null ? "ready" : "error",
});

type PoolHandler = (input: unknown) => unknown;

async function mountPanel(
  pooled: AccountSummary,
  handlers: Record<string, PoolHandler>,
) {
  let current = pooled;
  const poolCalls: Array<{ method: string; input: unknown }> = [];

  const { api, harness } = createFakePluginHost({
    pluginId: "omnyo--account-usage",
    sdk: {
      plugins: {
        callRpc: (request) => {
          poolCalls.push({ method: request.method, input: request.input });

          switch (request.method) {
            case "status.get":
              return {
                accepting: true,
                inFlight: 0,
                enabledAccountCount: 1,
                routing: { claude: true, codex: true },
                accounts: [current],
              };
            case "config.get":
              return { switchThreshold: 0.98 };
            case "experimental_codex-resets.v1.credits":
              return {
                accountId: ACCOUNT_ID,
                availableCount: 0,
                credits: [],
                fetchedAt: Date.now(),
              };
            case "account.refreshUsage":
              current = { ...current, error: null, status: "ready" };

              return { account: current };
            default: {
              const handler = handlers[request.method];

              if (handler === undefined)
                throw new Error(`Unexpected owner method: ${request.method}`);

              return handler(request.input);
            }
          }
        },
      },
    },
  });

  plugin(api);

  const mounted = renderSlot(
    { component: UsagePanel },
    { layout: "footer" },
    {
      openUrl: () => true,
      experimental_copyToClipboard: async () => true,
      rpc: {
        snapshot: () => harness.callRpc("snapshot", null),
        refresh: () => harness.callRpc("refresh", null),
        codexResetCredits: (input) =>
          harness.callRpc("codexResetCredits", input),
        codexRedeemReset: (input) => harness.callRpc("codexRedeemReset", input),
        refreshAccount: (input) => harness.callRpc("refreshAccount", input),
        signInStart: (input) => harness.callRpc("signInStart", input),
        signInPoll: (input) => harness.callRpc("signInPoll", input),
        signInCancel: (input) => harness.callRpc("signInCancel", input),
      },
    },
  );

  mounts.push(mounted);
  fireEvent.click(
    await mounted.findByRole("button", { name: /show usage details/i }),
  );

  const details = await mounted.findByRole("dialog", {
    name: /account usage details/i,
  });

  fireEvent.click(
    await within(details).findByRole("button", { name: /needs attention/i }),
  );

  return { mounted, details, harness, poolCalls };
}

afterEach(() => {
  for (const mount of mounts.splice(0)) mount.lifecycle.unmount();
  document.body.replaceChildren();
  sessionStorage.clear();
  invalidateResetCredits();
});

describe("account problems", () => {
  it.each([
    [
      "OAuth refresh failed with HTTP 400. invalid_grant.",
      "login expired or was revoked",
    ],
    [
      "OAuth refresh failed with HTTP 401. refresh_token_expired.",
      "login expired",
    ],
    ["OAuth refresh failed with HTTP 400.", "HTTP 400"],
  ])("reads %s as signed out", (error, detail) => {
    expect(accountProblem(error, true)).toMatchObject({
      kind: "signed-out",
      title: "Signed out",
      detail,
    });
  });

  it("keeps API-key and unrelated failures out of the sign-in path", () => {
    expect(
      accountProblem(
        "OAuth refresh failed with HTTP 400. invalid_grant.",
        false,
      ).kind,
    ).toBe("failed");
    expect(accountProblem("Upstream returned HTTP 500.", true)).toMatchObject({
      kind: "failed",
      title: "Unavailable",
      detail: "Upstream returned HTTP 500",
    });
  });
});

describe("repairing an account from the usage details", () => {
  it.each([
    "expired",
    "unavailable",
    "blocked",
    "cancel",
    "linux",
    "wrong-account",
  ])("repairs only the selected native profile when %s", async (failure) => {
    const target = { hostId: "mac", profileId: ACCOUNT_ID };

    const profile = {
      id: ACCOUNT_ID,
      label: "Work",
      status: "ready" as const,
      loginExpiresAt: null,
    };

    const { api, harness } = createFakePluginHost({
      pluginId: "omnyo--account-usage",
    });

    harness.sdk.stub("system.config", () => ({
      primaryHostId: "mac",
      primaryHostPlatform: "darwin",
    }));
    harness.sdk.stub("hosts.list", () => []);
    harness.sdk.stub("experimental_inbox.snapshot", () => ({ inbox: [] }));
    harness.sdk.stub("providers.claudeProfiles.list", () => ({
      action: "list",
      supported: true,
      profiles: [profile],
    }));
    let signedIn = false;
    harness.sdk.stub("providers.claudeProfiles.usage", () => {
      if (!signedIn && failure === "unavailable")
        throw new Error("private diagnostic");

      if (!signedIn && failure === "expired")
        return { action: "usage", usage: { status: "expired" } };

      return {
        action: "usage",
        usage: {
          status: "ok",
          accountEmail: null,
          planLabel: "Max",
          windows: [{ label: "7D", usedPercent: 48, resetsAt: null }],
        },
      };
    });
    harness.sdk.stub("plugins.callRpc", ({ method }) =>
      method === "status.get"
        ? {
            accepting: true,
            inFlight: 0,
            enabledAccountCount: 0,
            routing: { claude: true, codex: true },
            accounts: [],
          }
        : { switchThreshold: 0.98 },
    );
    plugin(api);

    if (failure === "blocked") {
      harness.sdk.stub("threads.get", () =>
        makeThreadResponse({
          providerId: "claude-code",
          claudeProfileBinding: target,
        }),
      );
      await harness.behavior.emitThreadEvent(
        "turn.failed",
        makeTurnFailedEvent({
          errorInfo: {
            category: "policy",
            providerCode: "oauth_not_allowed_for_organization",
            httpStatusCode: 403,
          },
        }),
      );
    }

    const loginStart = vi.fn(async () => ({
      action: "loginStart" as const,
      profile,
      ...(failure === "linux"
        ? {
            localSignInCommand: "test-claude auth login",
            loginState: "idle" as const,
          }
        : { loginState: "running" as const }),
    }));

    const loginCancel = vi.fn(async () => ({
      action: "loginCancel" as const,
      profile,
      loginState: "idle" as const,
    }));

    const status = vi.fn(async () => ({ action: "status" as const, profile }));

    const loginGet = vi.fn(async () => {
      signedIn = true;

      return {
        action: "loginGet" as const,
        profile:
          failure === "wrong-account"
            ? { ...profile, status: "wrong-account" as const }
            : profile,
        loginState: "finished" as const,
      };
    });

    const mounted = renderSlot(
      { component: UsagePanel },
      { layout: "footer" },
      {
        sdk: {
          providers: {
            claudeProfiles: { loginStart, loginGet, loginCancel, status },
          },
        },
        rpc: {
          refreshClaude: () => harness.callRpc("refreshClaude", null),
          snapshot: () => harness.callRpc("snapshot", null),
          refresh: () => harness.callRpc("refresh", null),
        },
      },
    );

    mounts.push(mounted);
    fireEvent.click(
      await mounted.findByRole("button", { name: /show usage details/i }),
    );

    const details = within(
      await mounted.findByRole("dialog", { name: /account usage details/i }),
    );

    if (["expired", "unavailable", "blocked"].includes(failure))
      fireEvent.click(
        await details.findByRole("button", { name: /needs attention/i }),
      );
    expect(details.queryByText(/private diagnostic/)).toBeNull();

    if (failure === "expired")
      expect(
        await details.findByText("Signed out", { ignore: ".sr-only" }),
      ).toBeDefined();

    if (failure === "blocked")
      expect(await details.findByText("Subscription blocked")).toBeDefined();
    fireEvent.click(
      await details.findByRole("button", { name: /^Sign in again/ }),
    );

    if (failure === "linux") {
      await details.findByText("test-claude auth login");
      fireEvent.click(details.getByRole("button", { name: "Check sign-in" }));
      await waitFor(() => expect(status).toHaveBeenCalledWith(target));
      await details.findByRole("button", { name: /Sign in again to Work/ });
      expect(loginGet).not.toHaveBeenCalled();
      await harness.lifecycle.dispose();

      return;
    }

    await details.findByText(/Finish signing in/);

    if (failure === "cancel") {
      fireEvent.click(details.getByRole("button", { name: "Cancel" }));
      expect(loginCancel).toHaveBeenCalledWith(target);
      expect(loginGet).not.toHaveBeenCalled();
      await harness.lifecycle.dispose();

      return;
    }

    expect(loginStart).toHaveBeenCalledWith(target);
    await waitFor(() => expect(loginGet).toHaveBeenCalledWith(target), {
      timeout: 2500,
    });
    await waitFor(() =>
      expect(details.queryByText(/Finish signing in/)).toBeNull(),
    );

    if (failure === "blocked")
      expect(await details.findByText("Subscription blocked")).toBeDefined();
    else if (failure === "wrong-account")
      expect((await details.findByRole("alert")).textContent).toContain(
        "original Claude account",
      );
    else await details.findByText("52%");
    await harness.lifecycle.dispose();
  });

  it.each([
    [
      "Wait for this Claude account's chats to finish before signing in again.",
      "Sign-in failed · Wait for chats using this Claude account to finish, then try again.",
    ],
    [
      "Wait for the device's chats to finish before signing in again.",
      "Sign-in failed · Wait for chats on this machine to finish, then try again.",
    ],
  ])(
    "explains active-chat sign-in refusal for %s",
    async (serverError, expectedText) => {
      const target = { hostId: "mac", profileId: ACCOUNT_ID };

      const profile = {
        id: ACCOUNT_ID,
        label: "Work",
        status: "sign-in-required" as const,
        loginExpiresAt: null,
      };

      const { api, harness } = createFakePluginHost({
        pluginId: "omnyo--account-usage",
      });

      harness.sdk.stub("system.config", () => ({
        primaryHostId: "mac",
        primaryHostPlatform: "darwin",
      }));
      harness.sdk.stub("hosts.list", () => []);
      harness.sdk.stub("experimental_inbox.snapshot", () => ({ inbox: [] }));
      harness.sdk.stub("providers.claudeProfiles.list", () => ({
        action: "list",
        supported: true,
        profiles: [profile],
      }));
      harness.sdk.stub("plugins.callRpc", ({ method }) =>
        method === "status.get"
          ? {
              accepting: true,
              inFlight: 0,
              enabledAccountCount: 0,
              routing: { claude: true, codex: true },
              accounts: [],
            }
          : { switchThreshold: 0.98 },
      );
      plugin(api);

      const loginStart = vi.fn(async () => {
        throw new Error(serverError);
      });

      const mounted = renderSlot(
        { component: UsagePanel },
        { layout: "footer" },
        {
          sdk: {
            providers: {
              claudeProfiles: {
                loginStart,
                loginGet: vi.fn(),
                loginCancel: vi.fn(),
                status: vi.fn(),
              },
            },
          },
          rpc: {
            refreshClaude: () => harness.callRpc("refreshClaude", null),
            snapshot: () => harness.callRpc("snapshot", null),
            refresh: () => harness.callRpc("refresh", null),
          },
        },
      );

      mounts.push(mounted);
      fireEvent.click(
        await mounted.findByRole("button", { name: /show usage details/i }),
      );

      const details = within(
        await mounted.findByRole("dialog", { name: /account usage details/i }),
      );

      fireEvent.click(
        await details.findByRole("button", { name: /needs attention/i }),
      );
      fireEvent.click(
        await details.findByRole("button", { name: /^Sign in again/ }),
      );

      const failure = await details.findByRole("alert");

      expect(loginStart).toHaveBeenCalledWith(target);
      expect(failure.textContent).toBe(expectedText);
      await harness.lifecycle.dispose();
    },
  );

  it("does not offer or forward subscription sign-in for a legacy Claude account", async () => {
    const { details, harness, poolCalls } = await mountPanel(
      account(
        "claude",
        "oauth",
        "OAuth refresh failed with HTTP 400. invalid_grant.",
      ),
      {},
    );

    expect(
      within(details).queryByRole("button", { name: "Sign in again" }),
    ).toBeNull();
    await expect(
      harness.callRpc("signInStart", { accountId: ACCOUNT_ID }),
    ).rejects.toThrow("sign in directly in Claude Code");
    await expect(
      harness.callRpc("refreshAccount", { accountId: ACCOUNT_ID }),
    ).rejects.toThrow("Run /usage in Claude Code");
    await harness.callRpc("refresh", null);
    expect(
      poolCalls.filter(
        ({ method }) =>
          method.startsWith("login.") || method === "account.refreshUsage",
      ),
    ).toEqual([]);
  });

  it("walks a Codex account through the device code until it completes", async () => {
    let polls = 0;

    const { mounted, details, poolCalls } = await mountPanel(
      account(
        "codex",
        "oauth",
        "OAuth refresh failed with HTTP 401. refresh_token_expired.",
      ),
      {
        "codexLogin.start": () => ({
          sessionId: SESSION_ID,
          verificationUri: VERIFICATION_URL,
          userCode: "ABCD-1234",
          expiresAt: Date.now() + 900_000,
          intervalMs: 20,
        }),
        "codexLogin.poll": () =>
          ++polls < 2
            ? { status: "pending" }
            : { status: "complete", account: { id: ACCOUNT_ID } },
      },
    );

    expect(
      within(details).queryByRole("group", { name: /reset credits/i }),
    ).toBeNull();

    fireEvent.click(
      within(details).getByRole("button", { name: "Sign in again" }),
    );
    await within(details).findByText("ABCD-1234");

    fireEvent.click(
      within(details).getByRole("button", { name: "Copy & open" }),
    );
    expect(mounted.inspection.experimental_clipboardWrites).toEqual([
      { text: "ABCD-1234" },
    ]);
    expect(mounted.inspection.navigateCalls).toContainEqual({
      method: "openUrl",
      url: VERIFICATION_URL,
    });

    await within(details).findByText("Signed in again.");
    expect(polls).toBe(2);
    expect(poolCalls.map((call) => call.method)).toContain(
      "account.refreshUsage",
    );
  });

  it("shows a sign-in failure plainly and offers to start over", async () => {
    const { details } = await mountPanel(
      account(
        "codex",
        "oauth",
        "OAuth refresh failed with HTTP 400. invalid_grant.",
      ),
      {
        "codexLogin.start": () => {
          throw new Error("Account Pooler is busy");
        },
      },
    );

    fireEvent.click(
      within(details).getByRole("button", { name: "Sign in again" }),
    );

    const failure = await within(details).findByRole("alert");

    expect(failure.textContent).toBe("Sign-in failed · Account Pooler is busy");
    expect(
      within(details).getByRole("button", { name: "Try again" }),
    ).toBeDefined();
  });

  it("retries an account whose failure is not a sign-in problem", async () => {
    const { details, poolCalls } = await mountPanel(
      account("claude", "api-key", "Upstream returned HTTP 500."),
      {},
    );

    expect(within(details).getByText("Unavailable")).toBeDefined();
    expect(
      within(details).queryByRole("button", { name: "Sign in again" }),
    ).toBeNull();

    fireEvent.click(within(details).getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(within(details).queryByText("Unavailable")).toBeNull(),
    );
    expect(
      within(details).queryByRole("button", { name: /needs attention/i }),
    ).toBeNull();
    expect(poolCalls).toContainEqual({
      method: "account.refreshUsage",
      input: { accountId: ACCOUNT_ID },
    });
  });

  it("refuses sign-in requests from other plugins", async () => {
    const { harness } = await mountPanel(
      account(
        "claude",
        "oauth",
        "OAuth refresh failed with HTTP 400. invalid_grant.",
      ),
      {},
    );

    await expect(
      harness.callRpc(
        "signInStart",
        { accountId: ACCOUNT_ID },
        { experimental_caller: { kind: "plugin", pluginId: "other" } },
      ),
    ).rejects.toThrow(/not authorized/);
  });
});
