// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeGreeting } from "./HomeOrientation";
import { homeGreetingText, ownerFirstName } from "./home-orientation";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  callRpc: vi.fn(),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_inbox: { snapshot: mocks.snapshot },
    plugins: { callRpc: mocks.callRpc },
  },
}));

function renderWithClient(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(children, {
    wrapper: ({ children: tree }) => (
      <QueryClientProvider client={client}>{tree}</QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  mocks.callRpc.mockResolvedValue({ account: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("homeGreetingText", () => {
  it.each([
    [5, "Good morning"],
    [11, "Good morning"],
    [12, "Good afternoon"],
    [17, "Good afternoon"],
    [18, "Good evening"],
    [23, "Good evening"],
    [3, "Good evening"],
  ])("greets by the hour %i without a name", (hour, expected) => {
    expect(homeGreetingText(hour, null)).toBe(expected);
  });

  it("adds the first name when the owner is known", () => {
    expect(homeGreetingText(9, "Sawyer")).toBe("Good morning, Sawyer");
  });
});

describe("ownerFirstName", () => {
  const account = (
    name: string,
    githubLogin: string | null = null,
    handle: string | null = null,
  ) => ({ name, githubLogin, handle });

  it("takes the first word of a full name", () => {
    expect(ownerFirstName(account("Sawyer Hood", "sawyerhood"))).toBe("Sawyer");
  });

  it("returns null for an empty name", () => {
    expect(ownerFirstName(account("   "))).toBeNull();
  });

  it("returns null when the name is only the GitHub login", () => {
    expect(ownerFirstName(account("sawyerhood", "SawyerHood"))).toBeNull();
  });

  it("returns null when the name is only the handle", () => {
    expect(ownerFirstName(account("@sawyer", null, "sawyer"))).toBeNull();
  });

  it("returns null when the name is an email address", () => {
    expect(ownerFirstName(account("sawyer@example.com"))).toBeNull();
  });
});

async function settledGreeting(): Promise<string | null> {
  const heading = screen.getByRole("heading", { level: 1 });
  await waitFor(() => expect(heading.className).not.toContain("invisible"));

  return heading.textContent;
}

describe("HomeGreeting", () => {
  it("greets the owner by first name when the account is known", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 9));
    mocks.callRpc.mockResolvedValue({
      account: { name: "Sawyer Hood", githubLogin: "sawyerhood", handle: null },
    });

    renderWithClient(<HomeGreeting layout="compact" />);

    expect(await screen.findByText("Good morning, Sawyer")).toBeTruthy();
  });

  it("greets without a name when the account name is only the GitHub login", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 9));
    mocks.callRpc.mockResolvedValue({
      account: { name: "sawyerhood", githubLogin: "sawyerhood", handle: null },
    });

    renderWithClient(<HomeGreeting layout="compact" />);

    expect(await settledGreeting()).toBe("Good morning");
  });

  it("greets without a name when the account plugin is unavailable", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 9));
    mocks.callRpc.mockRejectedValue(new Error("plugin not installed"));

    renderWithClient(<HomeGreeting layout="compact" />);

    expect(await settledGreeting()).toBe("Good morning");
  });

  it("greets without a name when no account is known", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 15));

    renderWithClient(<HomeGreeting layout="compact" />);

    expect(await screen.findByText("Good afternoon")).toBeTruthy();
  });

  it.each(["stage", "compact"] as const)(
    "renders just the greeting without requesting Inbox activity on %s",
    async (layout) => {
      const { container } = renderWithClient(<HomeGreeting layout={layout} />);

      const greeting = await settledGreeting();
      expect(container.textContent).toBe(greeting);
      expect(mocks.snapshot).not.toHaveBeenCalled();
    },
  );
});
