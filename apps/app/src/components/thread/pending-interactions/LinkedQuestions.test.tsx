// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import {
  threadQuestionSchema,
  type LinkedQuestion,
  type PendingInteraction,
  type ThreadAttentionSnapshot,
} from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { LinkedAnswerResult } from "@omnyo/server-contract";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { QuestionNoteEditorProps } from "@omnyo/shared-ui/question-form-host";
import { sdk } from "@/lib/sdk";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import { threadPendingInteractionsQueryKey } from "@/hooks/queries/query-keys";
import {
  commandApprovalInteraction,
  pendingInteraction,
} from "@/test/fixtures/pending-interactions";
import { NativeThreadAttention } from "../user-questions/NativeThreadAttention";
import { resetDecisionViewStoreForTests } from "../decision-view/decision-view-store";
import { ThreadPendingInteractionBanners } from "./ThreadPendingInteractionBanner";
import { LinkedQuestions } from "./LinkedQuestions";

vi.mock("@/hooks/useServerConnectionState", () => ({
  useServerConnectionState: vi.fn(() => "connected"),
}));

vi.mock("@/lib/sdk", async () => ({
  OmnyoHttpError: (await import("@omnyo/sdk/browser")).OmnyoHttpError,
  sdk: {
    experimental_attention: {
      snapshot: vi.fn(() => new Promise(() => {})),
      answerLinked: vi.fn(),
      history: vi.fn(),
      command: vi.fn(),
    },
    threads: { interactions: { resolve: vi.fn(), get: vi.fn() } },
  },
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThread: () => ({ data: undefined }),
  useThreadPendingInteractions: (id: string) =>
    useQuery<PendingInteraction[]>({
      queryKey: threadPendingInteractionsQueryKey(id),
      enabled: false,
    }),
}));

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({ data: undefined }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({ data: [] }),
}));

vi.mock("@/components/ui/app-toast", () => ({ appToast: { error: vi.fn() } }));

vi.mock("../decision-view/LazyReplyComposer", () => ({
  NoteEditor: ({
    value,
    disabled,
    label,
    onChange,
  }: QuestionNoteEditorProps) => (
    <textarea
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

const provider = pendingInteraction({ threadId: "destination" });

const link: LinkedQuestion = {
  sourceThreadId: "source",
  threadId: provider.threadId,
  title: "Review tools",
  projectId: "proj",
  kind: "provider",
  questionId: provider.id,
  requestId: "accepted",
  revision: 1,
};

const native = threadQuestionSchema.parse({
  id: "native",
  threadId: link.threadId,
  revision: 1,
  question: {
    mode: "required",
    prompt: "Where should it go?",
    shortLabel: "Destination",
  },
  state: "open",
  answer: null,
  queuedMessageId: null,
  createdAt: 1,
  updatedAt: 1,
});

const nativeLink: LinkedQuestion = {
  ...link,
  kind: "native",
  questionId: native.id,
};

const resolution = {
  kind: "user_answer" as const,
  answers: { path: { selected: [], freeText: "Proceed" } },
};

function mount(
  snapshot: Partial<ThreadAttentionSnapshot> = {},
  interactions: PendingInteraction[] = [provider],
  compact = false,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(threadAttentionQueryKey, {
    questions: [],
    callbacks: [],
    linkedQuestions: [link],
    ...snapshot,
  });
  client.setQueryData(
    threadPendingInteractionsQueryKey(link.threadId),
    interactions,
  );

  const view = (destination?: "native" | "provider") => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <LinkedQuestions threadId={link.sourceThreadId} />
          {destination === "native" && (
            <NativeThreadAttention threadId={link.threadId} />
          )}
          {destination === "provider" && (
            <ThreadPendingInteractionBanners
              threadId={link.threadId}
              interactions={interactions}
            />
          )}
        </CompactViewportOverrideProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );

  return { client, view, ...render(view()) };
}

afterEach(() => {
  cleanup();
  resetDecisionViewStoreForTests();
  vi.mocked(useServerConnectionState).mockReturnValue("connected");
  localStorage.clear();
  vi.clearAllMocks();
});

it("keeps the same form focused through two reconnects without sending the draft", () => {
  const { rerender, view } = mount();
  const field = screen.getByRole("textbox");
  field.focus();
  fireEvent.change(field, { target: { value: "Still considering" } });

  for (let i = 0; i < 2; i++) {
    vi.mocked(useServerConnectionState).mockReturnValue("reconnecting");
    rerender(view());
    expect(screen.getByText("Reconnecting…")).toBeTruthy();
    expect(document.activeElement).toBe(field);
    vi.mocked(useServerConnectionState).mockReturnValue("connected");
    rerender(view());
    expect(screen.queryByText("Reconnecting…")).toBeNull();
    expect(screen.getByRole("textbox")).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field).toHaveProperty("value", "Still considering");
  }

  expect(sdk.experimental_attention.answerLinked).not.toHaveBeenCalled();
});

it("keeps a mobile provider draft across Later and reopening without a remote Stop", async () => {
  mount({}, [provider], true);

  const open = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Question from Review tools" }),
    );

  open();
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(await dialog.findByRole("textbox"), {
    target: { value: "Mobile draft" },
  });
  expect(dialog.queryByRole("button", { name: /Stop/u })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Later" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sdk.experimental_attention.answerLinked).not.toHaveBeenCalled();
  open();
  expect(
    await within(await screen.findByRole("dialog")).findByRole("textbox"),
  ).toHaveProperty("value", "Mobile draft");
});

it("shows only the exact destination question once, never a permission, self, unrelated request or stale revision", () => {
  const approval = { ...commandApprovalInteraction(), threadId: link.threadId };
  mount(
    {
      linkedQuestions: [
        link,
        link,
        { ...link, questionId: approval.id },
        { ...link, sourceThreadId: "other", questionId: "extra" },
        { ...link, questionId: "extra", revision: 2 },
        { ...link, questionId: "foreign" },
        { ...link, questionId: "closed" },
        { ...link, threadId: "source" },
        { ...nativeLink, revision: 2 },
      ],
      questions: [native],
    },
    [
      approval,
      pendingInteraction({ id: "extra", threadId: link.threadId }),
      pendingInteraction({ id: "foreign" }),
      pendingInteraction({
        id: "closed",
        threadId: link.threadId,
        status: "interrupted",
      }),
      provider,
    ],
  );
  expect(screen.getAllByTestId("linked-provider-question")).toHaveLength(1);
  expect(screen.getByText("Which path should I take?")).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: "From Review tools" })
      .getAttribute("href"),
  ).toContain("destination");
  expect(screen.queryByTestId("linked-native-question")).toBeNull();
  expect(screen.queryByRole("button", { name: /stop|allow|deny/i })).toBeNull();
});

it("shares the draft and submitting state with the destination through a held response, without stopping or replaying", async () => {
  const held = createDeferredPromise<LinkedAnswerResult>();

  const send = vi
    .mocked(sdk.experimental_attention.answerLinked)
    .mockReturnValueOnce(held.promise);

  const slot = mount();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Proceed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(send).not.toHaveBeenCalled();
  slot.rerender(<div />);
  slot.rerender(slot.view());
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByRole("textbox")).toHaveProperty("value", "Proceed");
  slot.rerender(slot.view("provider"));
  const remote = within(screen.getByTestId("linked-provider-question"));
  const original = within(screen.getByTestId("user-question-banner"));
  expect(original.getByRole("textbox")).toHaveProperty("value", "Proceed");
  fireEvent.click(remote.getByRole("button", { name: "Submit answer" }));
  await waitFor(() =>
    expect(original.getByRole("textbox")).toHaveProperty("disabled", true),
  );
  expect(remote.getByRole("status").textContent).toContain("Sending answer");
  fireEvent.click(original.getByRole("button", { name: "Submit answer" }));
  expect(send).toHaveBeenCalledExactlyOnceWith({
    threadId: link.threadId,
    command: {
      kind: "provider",
      sourceThreadId: "source",
      requestId: "accepted",
      interactionId: provider.id,
      resolution,
    },
  });
  expect(sdk.threads.interactions.resolve).not.toHaveBeenCalled();
  await act(async () =>
    held.resolve({
      kind: "provider",
      interaction: { ...provider, resolution, status: "resolving" },
    }),
  );
  await waitFor(() =>
    expect(remote.getByRole("status").textContent).toContain(
      "Awaiting confirmation",
    ),
  );
  expect(remote.getByRole("button", { name: "Submit answer" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(remote.queryByText(/resumed/i)).toBeNull();
  await act(async () => {
    slot.client.setQueryData(
      threadPendingInteractionsQueryKey(link.threadId),
      [],
    );
  });
  await waitFor(() =>
    expect(screen.queryByTestId("linked-provider-question")).toBeNull(),
  );
});

it("checks the persisted provider choice after a lost reply and ignores a replacement interaction", async () => {
  const send = vi
    .mocked(sdk.experimental_attention.answerLinked)
    .mockRejectedValueOnce(new Error("Disconnected"));

  const read = vi
    .mocked(sdk.threads.interactions.get)
    .mockResolvedValueOnce({ ...provider, resolution, status: "resolved" });

  const { client } = mount();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Proceed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit answer" }));
  await waitFor(() =>
    expect(screen.queryByTestId("linked-provider-question")).toBeNull(),
  );
  expect(read).toHaveBeenCalledExactlyOnceWith({
    threadId: link.threadId,
    interactionId: provider.id,
  });
  expect(send).toHaveBeenCalledTimes(1);
  const replacement = { ...provider, id: "replacement" };
  await act(async () => {
    client.setQueryData(threadPendingInteractionsQueryKey(link.threadId), [
      replacement,
    ]);
  });
  expect(screen.queryByTestId("linked-provider-question")).toBeNull();
  await act(async () => {
    client.setQueryData(threadAttentionQueryKey, {
      questions: [],
      callbacks: [],
      linkedQuestions: [{ ...link, questionId: replacement.id }],
    });
  });
  expect(await screen.findByRole("textbox")).toHaveProperty("value", "");
});

it("matches native ID, destination and revision while preserving other destination drafts", async () => {
  const other = {
    ...native,
    id: "other",
    question: {
      ...native.question,
      shortLabel: "Extra",
      prompt: "Unrelated question",
    },
  };

  const slot = mount({
    linkedQuestions: [nativeLink, nativeLink],
    questions: [native, other, { ...native, threadId: "unrelated" }],
  });

  const send = vi
    .mocked(sdk.experimental_attention.answerLinked)
    .mockRejectedValueOnce(new Error("Disconnected"));

  const history = vi
    .mocked(sdk.experimental_attention.history)
    .mockResolvedValueOnce({
      questions: [
        {
          ...native,
          state: "answered",
          answer: { selected: [], freeText: "Office" },
          answeredBy: { kind: "owner" },
        },
      ],
      callbacks: [],
    });

  slot.rerender(slot.view("native"));
  const remote = within(screen.getByTestId("linked-native-question"));
  const original = within(screen.getByTestId("native-question-banner"));
  fireEvent.change(remote.getByRole("textbox"), {
    target: { value: "Office" },
  });
  expect(original.getByRole("textbox")).toHaveProperty("value", "Office");
  fireEvent.click(original.getByRole("button", { name: "Next" }));
  fireEvent.change(original.getByRole("textbox"), {
    target: { value: "Private draft" },
  });
  expect(remote.queryByText("Unrelated question")).toBeNull();
  fireEvent.click(remote.getByRole("button", { name: "Later" }));
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(remote.getByRole("button", { name: "Show details" }));
  fireEvent.click(remote.getByRole("button", { name: "Submit answer" }));
  await waitFor(() =>
    expect(screen.queryByTestId("linked-native-question")).toBeNull(),
  );
  expect(send).toHaveBeenCalledExactlyOnceWith({
    threadId: link.threadId,
    command: {
      kind: "native",
      sourceThreadId: "source",
      requestId: "accepted",
      answers: [
        {
          id: native.id,
          revision: 1,
          answer: { selected: [], freeText: "Office" },
        },
      ],
    },
  });
  expect(history).toHaveBeenCalledExactlyOnceWith({ threadId: link.threadId });
  expect(sdk.experimental_attention.command).not.toHaveBeenCalled();
  expect(original.getByRole("textbox")).toHaveProperty(
    "value",
    "Private draft",
  );
});

it("keeps Skip separate from Later and never restores revoked links after a failed earlier revision", async () => {
  const held = createDeferredPromise<LinkedAnswerResult>();

  const send = vi
    .mocked(sdk.experimental_attention.answerLinked)
    .mockReturnValueOnce(held.promise);

  const { client } = mount({
    questions: [native],
    linkedQuestions: [nativeLink],
  });

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "First" } });
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledExactlyOnceWith({
      threadId: link.threadId,
      command: {
        kind: "native",
        sourceThreadId: "source",
        requestId: "accepted",
        answers: [{ id: native.id, revision: 1, answer: null }],
      },
    }),
  );
  expect(screen.getByRole("textbox")).toHaveProperty("disabled", true);

  const next = {
    ...native,
    revision: 2,
    question: { ...native.question, prompt: "What changed?" },
  };

  await act(async () => {
    client.setQueryData(threadAttentionQueryKey, {
      questions: [next],
      callbacks: [],
      linkedQuestions: [{ ...nativeLink, revision: 2 }],
    });
  });
  await screen.findByText("What changed?");
  expect(screen.getByRole("textbox")).toHaveProperty("disabled", false);
  expect(screen.getByRole("textbox")).toHaveProperty("value", "");
  const revoked = { questions: [next], callbacks: [], linkedQuestions: [] };
  await act(async () => {
    client.setQueryData(threadAttentionQueryKey, revoked);
  });
  await act(async () => held.reject({ status: 403 }));
  await waitFor(() =>
    expect(screen.queryByTestId("linked-native-question")).toBeNull(),
  );
  expect(client.getQueryData(threadAttentionQueryKey)).toEqual(revoked);
  expect(send).toHaveBeenCalledTimes(1);
  expect(sdk.experimental_attention.history).not.toHaveBeenCalled();
});

it("keeps an uncertain answer editable without treating a conflicting resolution as success", async () => {
  const send = vi
    .mocked(sdk.experimental_attention.answerLinked)
    .mockRejectedValueOnce({ status: 409 });

  vi.mocked(sdk.threads.interactions.get).mockResolvedValueOnce({
    ...provider,
    status: "resolved",
    resolution: {
      kind: "user_answer",
      answers: { path: { selected: [], freeText: "Different" } },
    },
  });
  mount();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Proceed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit answer" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Couldn’t confirm the answer",
  );
  expect(screen.getByRole("textbox")).toHaveProperty("value", "Proceed");
  expect(send).toHaveBeenCalledTimes(1);
});
