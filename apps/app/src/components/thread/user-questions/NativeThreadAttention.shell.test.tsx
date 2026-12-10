// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ThreadQuestion } from "@omnyo/domain";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import { modifierSubmitShortcutLabel } from "@/components/promptbox/modifier-submit-shortcut";
import { NativeThreadAttention } from "./NativeThreadAttention";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_attention: {
      command: vi.fn(),
      snapshot: () => new Promise(() => {}),
    },
    threads: { get: vi.fn() },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onChanged: () => () => {},
    onConnected: () => () => {},
    onResumed: () => () => {},
  },
}));

afterEach(cleanup);

const question: ThreadQuestion = {
  id: "native-question",
  threadId: "thr_main",
  revision: 1,
  state: "open",
  answer: null,
  queuedMessageId: null,
  answeredBy: null,
  createdAt: 1,
  updatedAt: 1,
  question: {
    key: null,
    prompt: "Choose a direction",
    context: null,
    shortLabel: "Direction",
    mode: "required",
    multiSelect: false,
    allowFreeText: true,
    additiveNotes: true,
    delegable: false,
    options: [
      {
        value: "compact",
        label: "Compact",
        description: null,
        preview: null,
        recommended: false,
      },
    ],
  },
};

it("renders the real native question shell with its shortcut and the waiting status once, in its header", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(threadAttentionQueryKey, {
    questions: [question],
    callbacks: [],
  });

  const { container } = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CompactViewportOverrideProvider isCompactViewport={false}>
          <NativeThreadAttention threadId="thr_main" providerName="Codex" />
        </CompactViewportOverrideProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  const banner = screen.getByTestId("native-question-banner");
  expect(banner.querySelector("[data-question-submit-hint]")?.textContent).toBe(
    modifierSubmitShortcutLabel(),
  );
  expect(banner.querySelectorAll("[data-question-form-prompt]")).toHaveLength(
    1,
  );
  expect(banner.className).toContain("rounded-2xl");
  expect(banner.className).not.toContain("bg-surface-recessed");
  expect(banner.querySelector("button button")).toBeNull();

  const statuses = container.querySelectorAll("[data-thread-waiting-status]");
  expect(statuses).toHaveLength(1);
  expect(banner.contains(statuses[0] ?? null)).toBe(true);
  expect(statuses[0]?.textContent).toMatch(/^Codex is waiting·/u);
  expect(statuses[0]?.querySelector("time")?.dateTime).toBe(
    new Date(question.createdAt).toISOString(),
  );
  expect(container.textContent).not.toContain("is waiting for you");
});

it("leaves the waiting status out of optional question sets", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(threadAttentionQueryKey, {
    questions: [
      { ...question, question: { ...question.question, mode: "optional" } },
    ],
    callbacks: [],
  });

  const { container } = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CompactViewportOverrideProvider isCompactViewport={false}>
          <NativeThreadAttention threadId="thr_main" providerName="Codex" />
        </CompactViewportOverrideProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(screen.getByTestId("native-question-banner")).toBeTruthy();
  expect(container.querySelector("[data-thread-waiting-status]")).toBeNull();
});
