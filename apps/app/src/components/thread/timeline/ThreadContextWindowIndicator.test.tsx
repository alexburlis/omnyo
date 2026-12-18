// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { ThreadContextWindowUsage } from "@omnyo/server-contract";
import {
  ThreadContextWindowCard,
  ThreadContextWindowIndicator,
} from "./ThreadContextWindowIndicator";

afterEach(cleanup);

it.each([
  [75, "text-warning-text"],
  [90, "text-destructive-text"],
] as const)(
  "keeps %i%% context visible even in narrow windows",
  (percent, tone) => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <ThreadContextWindowIndicator
          usage={{
            usedTokens: percent,
            modelContextWindow: 100,
            estimated: false,
          }}
        />
      </CompactViewportOverrideProvider>,
    );

    const button = screen.getByRole("button", {
      name: `Context window ${percent}% used`,
    });

    expect(button.textContent).toBe(`Context ${percent}%`);
    expect(button.querySelector("span")?.classList.contains(tone)).toBe(true);
  },
);

it("shows details when a snapshot arrives and removes them when only aggregate usage remains", () => {
  const usage: ThreadContextWindowUsage = {
    usedTokens: 1000,
    modelContextWindow: 10000,
    estimated: true,
    snapshot: {
      capturedAt: "2026-09-11T00:00:00.000Z",
      providerSessionId: "session",
      providerTurnId: null,
      model: "model",
      usedTokens: 1000,
      contextWindowTokens: 10000,
      autoCompactAtTokens: null,
      estimated: true,
      categories: [
        {
          id: "messages",
          label: "Messages",
          kind: "used",
          tokens: 1000,
          entries: [],
        },
      ],
    },
  };

  const aggregateUsage = {
    usedTokens: usage.usedTokens,
    modelContextWindow: usage.modelContextWindow,
    estimated: usage.estimated,
  };

  const { rerender } = render(
    <ThreadContextWindowCard usage={aggregateUsage} />,
    {
      wrapper: ({ children }) => (
        <CompactViewportOverrideProvider isCompactViewport>
          {children}
        </CompactViewportOverrideProvider>
      ),
    },
  );

  expect(screen.getByText("10% used")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
  rerender(<ThreadContextWindowCard usage={usage} />);
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByText("Messages")).toBeTruthy();
  rerender(<ThreadContextWindowCard usage={aggregateUsage} />);
  expect(screen.queryByText("Messages")).toBeNull();
  expect(screen.queryByRole("button", { name: "Hide details" })).toBeNull();
  expect(screen.getByText("10% used")).toBeTruthy();
});

it("shows the session cost only when the provider reports one", () => {
  const usage: ThreadContextWindowUsage = {
    usedTokens: 1000,
    modelContextWindow: 10000,
    estimated: false,
  };

  const { rerender } = render(<ThreadContextWindowCard usage={usage} />);
  expect(screen.queryByText("Session cost")).toBeNull();
  rerender(
    <ThreadContextWindowCard
      usage={{ ...usage, cost: { amount: 1.5, currency: "USD" } }}
    />,
  );
  expect(screen.getByText("Session cost")).toBeTruthy();
  expect(screen.getByText(/1\.50/)).toBeTruthy();
});

it("shows the percentage and token counts on the desktop trigger and retains the compact icon", () => {
  const usage: ThreadContextWindowUsage = {
    usedTokens: 4200,
    modelContextWindow: 10000,
    estimated: false,
  };

  const { rerender } = render(
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <ThreadContextWindowIndicator usage={usage} />
    </CompactViewportOverrideProvider>,
  );

  const trigger = screen.getByRole("button", {
    name: "Context window 42% used",
  });

  expect(trigger.textContent).toContain("42%");
  expect(trigger.textContent).toContain("4k/10k");
  expect(trigger.querySelector("svg")).toBeNull();
  rerender(
    <CompactViewportOverrideProvider isCompactViewport>
      <ThreadContextWindowIndicator usage={usage} />
    </CompactViewportOverrideProvider>,
  );

  const compactTrigger = screen.getByRole("button", {
    name: "Context window 42% used",
  });

  expect(compactTrigger.textContent).toBe("");
  expect(compactTrigger.querySelector("svg")).not.toBeNull();
});

it("shows native category details immediately on desktop and discloses aggregate-only usage", () => {
  const usage: ThreadContextWindowUsage = {
    usedTokens: 1000,
    modelContextWindow: 10000,
    estimated: true,
    snapshot: {
      capturedAt: "2026-09-11T00:00:00.000Z",
      providerSessionId: "session",
      providerTurnId: null,
      model: "model",
      usedTokens: 1000,
      contextWindowTokens: 10000,
      autoCompactAtTokens: null,
      estimated: true,
      categories: [
        {
          id: "memory",
          label: "Memory files",
          kind: "used",
          tokens: 1000,
          entries: [],
        },
      ],
    },
  };

  const { rerender } = render(<ThreadContextWindowCard usage={usage} />, {
    wrapper: ({ children }) => (
      <CompactViewportOverrideProvider isCompactViewport={false}>
        {children}
      </CompactViewportOverrideProvider>
    ),
  });

  expect(
    screen
      .getByText("Memory files")
      .closest("[aria-hidden]")
      ?.getAttribute("aria-hidden"),
  ).toBe("false");
  expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
  expect(screen.getByText("10.0%")).toBeTruthy();
  rerender(
    <ThreadContextWindowCard
      usage={{ usedTokens: 1000, modelContextWindow: 10000, estimated: false }}
    />,
  );
  expect(screen.queryByText("Memory files")).toBeNull();
  expect(
    screen.getByText("Category breakdown not reported by this provider."),
  ).toBeTruthy();
});

it.each(["focus", "hover"])(
  "opens the desktop context card on %s",
  (interaction) => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadContextWindowIndicator
          usage={{
            usedTokens: 4200,
            modelContextWindow: 10000,
            estimated: false,
          }}
        />
      </CompactViewportOverrideProvider>,
    );

    const trigger = screen.getByRole("button", {
      name: "Context window 42% used",
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    if (interaction === "focus") fireEvent.focus(trigger);
    else fireEvent.pointerEnter(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("42% used")).toBeTruthy();
  },
);
