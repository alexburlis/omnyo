// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render as renderReact,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import {
  createVoiceTranscriptionJob,
  resetVoiceTranscriptionStoreForTest,
} from "@/lib/voice-transcription-store";
import {
  QuestionForm,
  QuestionPreview,
  useAppQuestionFormController,
} from "@/components/ui/question-form";
import {
  QuestionFormActions,
  QuestionFormFrame,
  QuestionNoteField,
  QuestionOptionCards,
  QuestionOptionCompare,
  QuestionStepper,
} from "@omnyo/shared-ui/question-form";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import { ThreadQuestionFormHost } from "./ThreadQuestionFormHost";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { defaultAppSettings } from "@omnyo/domain";

type InteractionPayload = { questions: Question[] };

type InteractionResponse = { answers: Record<string, QuestionAnswer> };

vi.mock("@/hooks/useVoiceInput", () => ({ useVoiceInput: vi.fn() }));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: { ...defaultAppSettings },
      keybindings: [1, 2, 3, 4].map((digit) => ({
        command: `question.select.${digit}`,
        desktopOnly: false,
        shortcut: {
          key: String(digit),
          mod: false,
          meta: false,
          control: false,
          alt: false,
          shift: false,
        },
        when: { all: ["questionOpen"], none: [] },
      })),
    },
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({ getOmnyoDesktopInfo: () => null }));

const pane = vi.hoisted(() => ({ isFocused: true }));

vi.mock("@/views/thread-detail/PaneContext", () => ({
  useOptionalPaneContext: () => pane,
}));

beforeEach(() => {
  pane.isFocused = true;
  vi.mocked(useVoiceInput).mockReturnValue({
    state: "idle",
    microphoneWarning: null,
    isSupported: true,
    unsupportedReason: null,
    stream: null,
    isRecording: false,
    isProcessing: false,
    isListening: false,
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    stopToStoreJob: vi.fn(() => null),
    cancel: vi.fn(),
  });
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(cleanup);

const singleSelect: InteractionPayload = {
  questions: [
    {
      id: "q0",
      prompt: "Which database should we use?",
      shortLabel: "Database",
      multiSelect: false,
      allowFreeText: true,
      options: [
        {
          value: "q0o0",
          label: "Postgres",
          description: "Relational, needs a server.",
          preview: "CREATE TABLE users (id uuid primary key);",
        },
        {
          value: "q0o1",
          label: "SQLite",
          description: "Embedded, zero setup.",
        },
      ],
    },
  ],
};

function render(
  payload: InteractionPayload,
  handlers: {
    submit?: (value: InteractionResponse) => Promise<void>;
    cancel?: () => Promise<void>;
    draftKey?: string;
    threadId?: string;
  } = {},
) {
  return renderReact(
    <TooltipProvider>
      <AppCommandProvider>
        <ThreadQuestionFormHost>
          <QuestionForm
            threadId={handlers.threadId}
            draftKey={handlers.draftKey}
            questions={payload.questions}
            disabled={false}
            cancelDisabled={false}
            onSubmit={(answers) => {
              return handlers.submit?.({ answers });
            }}
            onCancel={() => {
              return handlers.cancel?.();
            }}
          />
        </ThreadQuestionFormHost>
      </AppCommandProvider>
    </TooltipProvider>,
  );
}

function getButtonByText(
  slot: ReturnType<typeof render>,
  text: string,
): HTMLButtonElement {
  const button = slot.getByText(text).closest("button");

  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`${text} is not rendered inside a button`);
  }

  return button;
}

describe("answer note images", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["pick", "paste"])(
    "keeps the choice and note with the image supplied by %s",
    async (action) => {
      const submit = vi.fn();

      const slot = render(
        { questions: [{ ...singleSelect.questions[0]!, additiveNotes: true }] },
        { threadId: "thr_question", submit },
      );

      fireEvent.click(getButtonByText(slot, "SQLite"));
      const note = slot.getByRole("textbox");
      fireEvent.change(note, { target: { value: "Use this screenshot" } });

      const file = new File(["PNG"], "screen.png", { type: "image/png" });
      Object.defineProperty(file, "arrayBuffer", {
        value: async () => new TextEncoder().encode("PNG").buffer,
      });

      const location = vi
        .spyOn(sdk.threads, "storageLocation")
        .mockResolvedValue({
          hostId: "host_answer",
          storageRootPath: "/thread storage",
        });

      vi.spyOn(sdk.files, "mkdir").mockResolvedValue({ ok: true });

      const write = vi.spyOn(sdk.files, "write").mockResolvedValue({
        outcome: "written",
        sha256: "hash",
        sizeBytes: 3,
      });

      if (action === "pick") {
        fireEvent.change(slot.getByLabelText("Choose note images"), {
          target: { files: [file] },
        });
      } else {
        fireEvent.paste(note, { clipboardData: { files: [file] } });
      }

      const button = getButtonByText(slot, "Submit answer");
      expect(button.disabled).toBe(true);
      await waitFor(() => expect(button.disabled).toBe(false));
      expect(location).toHaveBeenCalledWith({ threadId: "thr_question" });
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: "host_answer",
          content: "UE5H",
          rootPath: "/thread storage",
          contentEncoding: "base64",
          path: expect.stringMatching(
            /^\/thread storage\/answer-images\/.+-screen\.png$/,
          ),
        }),
      );
      fireEvent.click(button);
      expect(submit).toHaveBeenCalledWith({
        answers: {
          q0: {
            selected: ["q0o1"],
            freeText: `Use this screenshot\n![screen.png](<${write.mock.calls[0]![0].path}>)`,
          },
        },
      });
    },
  );

  it("holds the reopened answer draft until its image is ready", async () => {
    const options = {
      threadId: "thr_question",
      draftKey: "question-image-remount",
      submit: vi.fn(),
    };

    const slot = render(singleSelect, options);
    const file = new File(["PNG"], "screen.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => new ArrayBuffer(3),
    });
    vi.spyOn(sdk.threads, "storageLocation").mockResolvedValue({
      hostId: "host_answer",
      storageRootPath: "/thread",
    });
    vi.spyOn(sdk.files, "mkdir").mockResolvedValue({ ok: true });
    let finish = () => {};

    vi.spyOn(sdk.files, "write").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ outcome: "written", sha256: "hash", sizeBytes: 3 });
        }),
    );
    fireEvent.change(slot.getByLabelText("Choose note images"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(sdk.files.write).toHaveBeenCalled());
    slot.unmount();
    const reopened = render(singleSelect, options);
    expect(getButtonByText(reopened, "Adding image…").disabled).toBe(true);
    await act(async () => finish());
    fireEvent.click(getButtonByText(reopened, "Submit answer"));
    expect(options.submit).toHaveBeenCalledWith({
      answers: {
        q0: {
          selected: [],
          freeText: expect.stringContaining("![screen.png]"),
        },
      },
    });
  });

  it("preserves the note and reports a failed upload", async () => {
    vi.spyOn(sdk.threads, "storageLocation").mockRejectedValue(
      new Error("Machine offline"),
    );
    const slot = render(singleSelect, { threadId: "thr_question" });
    const note = slot.getByRole("textbox");
    fireEvent.change(note, { target: { value: "Keep this" } });
    fireEvent.paste(note, {
      clipboardData: {
        files: [new File(["PNG"], "screen.png", { type: "image/png" })],
      },
    });
    expect((await slot.findByRole("alert")).textContent).toContain(
      "Machine offline",
    );
    expect(slot.getByDisplayValue("Keep this")).toBe(note);
  });
});

describe("answering a single-select question", () => {
  it("keeps review content visible while changing a decision and submitting notes", async () => {
    const submit = vi.fn(async () => {});
    const context = "Hi Alex,\n\nHere is the complete draft.\n\nBest,\nSam";

    const question: Question = {
      ...singleSelect.questions[0]!,
      context,
      additiveNotes: true,
    };

    const slot = render({ questions: [question] }, { submit });
    const content = await slot.findByText("Here is the complete draft.");

    expect(slot.getByText("Embedded, zero setup.")).toBeTruthy();
    fireEvent.click(getButtonByText(slot, "Postgres"));
    fireEvent.click(getButtonByText(slot, "SQLite"));
    expect(slot.getByText("Here is the complete draft.")).toBe(content);
    expect(getButtonByText(slot, "SQLite").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(slot.queryByText("Add a note or your own answer")).toBeNull();
    fireEvent.change(slot.getByLabelText("Database answer"), {
      target: { value: "Please shorten the second paragraph." },
    });
    await act(async () => {
      fireEvent.click(slot.getByText("Submit answer"));
    });
    expect(submit).toHaveBeenCalledWith({
      answers: {
        q0: {
          selected: ["q0o1"],
          freeText: "Please shorten the second paragraph.",
        },
      },
    });
  });

  it("isolates interactions and ignores corrupt drafts or changed questions", () => {
    const firstKey = "thr_isolation:pint_first";
    const secondKey = "thr_isolation:pint_second";

    try {
      const first = render(singleSelect, { draftKey: firstKey });
      fireEvent.click(getButtonByText(first, "SQLite"));
      first.unmount();
      const second = render(singleSelect, { draftKey: secondKey });
      expect(
        getButtonByText(second, "SQLite").getAttribute("aria-checked"),
      ).toBe("false");
      second.unmount();

      const changed = render(
        {
          questions: [
            { ...singleSelect.questions[0]!, prompt: "A different decision" },
          ],
        },
        { draftKey: firstKey },
      );

      expect(
        getButtonByText(changed, "SQLite").getAttribute("aria-checked"),
      ).toBe("false");
      changed.unmount();
      window.localStorage.setItem(
        `omnyo.question-draft.v1:${firstKey}`,
        "not JSON",
      );
      const corrupt = render(singleSelect, { draftKey: firstKey });
      expect(
        getButtonByText(corrupt, "SQLite").getAttribute("aria-checked"),
      ).toBe("false");
      fireEvent.click(getButtonByText(corrupt, "SQLite"));
      corrupt.unmount();
      const repaired = render(singleSelect, { draftKey: firstKey });
      expect(
        getButtonByText(repaired, "SQLite").getAttribute("aria-checked"),
      ).toBe("true");
      repaired.unmount();
    } finally {
      window.localStorage.removeItem(`omnyo.question-draft.v1:${firstKey}`);
      window.localStorage.removeItem(`omnyo.question-draft.v1:${secondKey}`);
    }
  });

  it("preserves answers across navigation when persistent storage is full", () => {
    const storage = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Storage is full", "QuotaExceededError");
      });

    const draftKey = "thr_quota:pint_quota";

    try {
      const slot = render(singleSelect, { draftKey });
      fireEvent.change(slot.getByLabelText("Database answer"), {
        target: { value: "Keep this answer" },
      });
      slot.unmount();
      const restored = render(singleSelect, { draftKey });
      expect(restored.getByLabelText("Database answer")).toHaveProperty(
        "value",
        "Keep this answer",
      );
      restored.unmount();
    } finally {
      storage.mockRestore();
      window.localStorage.removeItem(`omnyo.question-draft.v1:${draftKey}`);
    }
  });

  it("submits after a number shortcut followed by Enter", () => {
    const submit = vi.fn(async () => undefined);
    const slot = render(singleSelect, { submit });
    fireEvent.keyDown(document.body, { key: "2" });
    expect(getButtonByText(slot, "SQLite").getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Enter",
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does not intercept modified Enter after a shortcut", () => {
    const submit = vi.fn(async () => undefined);
    render(singleSelect, { submit });
    fireEvent.keyDown(document.body, { key: "2" });

    for (const modifier of [
      "shiftKey",
      "ctrlKey",
      "metaKey",
      "altKey",
      "isComposing",
    ]) {
      fireEvent.keyDown(document.activeElement!, {
        key: "Enter",
        [modifier]: true,
      });
    }

    expect(submit).not.toHaveBeenCalled();
  });

  it("leaves free-text Enter available for newlines", () => {
    const submit = vi.fn(async () => undefined);
    const slot = render(singleSelect, { submit });
    fireEvent.keyDown(document.body, { key: "3" });
    const textarea = slot.getByLabelText("Database answer");
    expect(document.activeElement).toBe(textarea);
    fireEvent.change(textarea, { target: { value: "Custom" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("holds the surrounding layout while measuring a growing note", () => {
    const slot = render(singleSelect);
    fireEvent.keyDown(document.body, { key: "3" });
    const textarea = slot.getByLabelText("Database answer");
    const parent = textarea.parentElement!;
    const heldHeights: string[] = [];

    Object.defineProperty(parent, "offsetHeight", {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get: () => {
        heldHeights.push(parent.style.minHeight);

        return 120;
      },
    });

    fireEvent.change(textarea, { target: { value: "A longer note" } });

    expect(heldHeights).toEqual(["200px"]);
    expect(parent.style.minHeight).toBe("");
    expect(textarea.style.height).toBe("120px");
  });

  it("submits the selected option value", () => {
    const submit = vi.fn<(value: InteractionResponse) => Promise<void>>(
      async () => undefined,
    );

    const slot = render(singleSelect, { submit });

    expect(
      slot.getByRole("radiogroup", { name: "Which database should we use?" }),
    ).toBeTruthy();
    fireEvent.click(getButtonByText(slot, "SQLite"));
    fireEvent.click(getButtonByText(slot, "Submit answer"));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0]).toEqual({
      answers: { q0: { selected: ["q0o1"] } },
    } satisfies InteractionResponse);
  });

  it("ignores answer shortcuts in an unfocused pane", () => {
    pane.isFocused = false;
    const slot = render(singleSelect);
    fireEvent.keyDown(window, { key: "1" });
    expect(getButtonByText(slot, "Postgres").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("blocks submission until something is chosen", () => {
    const slot = render(singleSelect);
    const submitButton = getButtonByText(slot, "Submit answer");

    expect(submitButton.disabled).toBe(true);
    fireEvent.click(getButtonByText(slot, "Postgres"));
    expect(submitButton.disabled).toBe(false);
  });

  it("reveals an option preview only while that option is selected", () => {
    const slot = render(singleSelect);
    const preview = "CREATE TABLE users (id uuid primary key);";

    expect(slot.container.textContent).not.toContain(preview);
    fireEvent.click(getButtonByText(slot, "Postgres"));
    expect(slot.container.textContent).toContain(preview);
    expect(
      slot.container.querySelector('[data-question-preview-language="sql"]'),
    ).not.toBeNull();

    fireEvent.click(getButtonByText(slot, "SQLite"));
    expect(slot.container.textContent).not.toContain(preview);
  });

  it("replaces the chosen option with typed text and clears the text when an option is chosen again", async () => {
    const submit = vi.fn<(value: InteractionResponse) => Promise<void>>(
      async () => {
        throw new Error("retry");
      },
    );

    const slot = render(singleSelect, { submit });

    expect(slot.queryByText("Other…")).toBeNull();
    fireEvent.click(getButtonByText(slot, "Postgres"));
    const textarea = slot.getByLabelText("Database answer");
    fireEvent.change(textarea, { target: { value: "DuckDB" } });
    expect(getButtonByText(slot, "Postgres").getAttribute("aria-checked")).toBe(
      "false",
    );
    await act(async () => {
      fireEvent.click(getButtonByText(slot, "Submit answer"));
    });
    expect(submit.mock.calls[0]?.[0]).toEqual({
      answers: { q0: { selected: [], freeText: "DuckDB" } },
    } satisfies InteractionResponse);

    fireEvent.click(getButtonByText(slot, "SQLite"));
    expect(textarea).toHaveProperty("value", "");
    await act(async () => {
      fireEvent.click(getButtonByText(slot, "Submit answer"));
    });
    expect(submit.mock.calls[1]?.[0]).toEqual({
      answers: { q0: { selected: ["q0o1"] } },
    } satisfies InteractionResponse);
  });

  it("focuses the always-visible note with the number after the last option", () => {
    const slot = render(singleSelect);
    const textarea = slot.getByLabelText("Database answer");

    expect(textarea.getAttribute("placeholder")).toBe(
      "Or type your own answer…",
    );
    fireEvent.keyDown(document.body, { key: "3" });
    expect(document.activeElement).toBe(textarea);
    expect(getButtonByText(slot, "Postgres").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("selects an option with its number-key shortcut", () => {
    const submit = vi.fn<(value: InteractionResponse) => Promise<void>>(
      async () => undefined,
    );

    const slot = render(singleSelect, { submit });

    fireEvent.keyDown(window, { key: "2" });
    fireEvent.click(getButtonByText(slot, "Submit answer"));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0]).toEqual({
      answers: { q0: { selected: ["q0o1"] } },
    } satisfies InteractionResponse);
  });

  it("ignores number keys typed into the free-text box", () => {
    const slot = render(singleSelect);
    const textarea = slot.getByLabelText("Database answer");

    fireEvent.keyDown(textarea, { key: "1" });

    expect(getButtonByText(slot, "Postgres").getAttribute("aria-checked")).toBe(
      "false",
    );
  });
});

describe("additive notes", () => {
  it("adds the note to the chosen option without replacing it", async () => {
    const submit = vi.fn(async () => {});

    const slot = render(
      {
        questions: [
          {
            ...singleSelect.questions[0]!,
            additiveNotes: true,
          },
        ],
      },
      { submit },
    );

    fireEvent.click(getButtonByText(slot, "SQLite"));
    expect(slot.queryByText("Add a note or your own answer")).toBeNull();
    expect(slot.queryByText("Remove note")).toBeNull();
    fireEvent.keyDown(document.body, { key: "3" });
    const note = slot.getByRole("textbox", { name: "Database answer" });
    expect(document.activeElement).toBe(note);

    fireEvent.change(note, { target: { value: "Keep it local" } });
    expect(getButtonByText(slot, "SQLite").getAttribute("aria-checked")).toBe(
      "true",
    );
    await act(async () => {
      fireEvent.click(getButtonByText(slot, "Submit answer"));
    });

    expect(submit).toHaveBeenCalledWith({
      answers: { q0: { selected: ["q0o1"], freeText: "Keep it local" } },
    });
  });

  it("submits the option alone once the note is cleared", async () => {
    const submit = vi.fn(async () => {});

    const slot = render(
      { questions: [{ ...singleSelect.questions[0]!, additiveNotes: true }] },
      { submit },
    );

    fireEvent.click(getButtonByText(slot, "SQLite"));
    const note = slot.getByRole("textbox", { name: "Database answer" });
    fireEvent.change(note, { target: { value: "Draft" } });
    fireEvent.change(note, { target: { value: "  " } });
    await act(async () => {
      fireEvent.click(getButtonByText(slot, "Submit answer"));
    });

    expect(submit).toHaveBeenCalledWith({
      answers: { q0: { selected: ["q0o1"] } },
    });
  });
});

describe("multi-select and multi-question flows", () => {
  const multi: InteractionPayload = {
    questions: [
      {
        id: "q0",
        prompt: "Which extras?",
        shortLabel: "Extras",
        multiSelect: true,
        allowFreeText: true,
        options: [
          { value: "q0o0", label: "Metrics", description: "Prometheus." },
          { value: "q0o1", label: "Tracing", description: "OTel." },
        ],
      },
      {
        id: "q1",
        prompt: "Which database?",
        shortLabel: "Database",
        multiSelect: false,
        allowFreeText: true,
        options: [
          { value: "q1o0", label: "Postgres", description: "Server." },
          { value: "q1o1", label: "SQLite", description: "Embedded." },
        ],
      },
    ],
  };

  it.each(["click", "number key"] as const)(
    "advances a single choice after a short beat via %s and retains it when going back",
    (method) => {
      vi.useFakeTimers();

      try {
        const submit = vi.fn(async () => undefined);

        const slot = render(
          {
            questions: multi.questions.map((question) => ({
              ...question,
              shortLabel: "Rule?",
              multiSelect: false,
            })),
          },
          { submit },
        );

        expect(slot.getByText("Rule? 1")).toBeTruthy();
        expect(slot.getByText("Rule? 2")).toBeTruthy();

        if (method === "click")
          fireEvent.click(getButtonByText(slot, "Metrics"));
        else fireEvent.keyDown(document.body, { key: "1" });
        expect(slot.getByText("1 of 2")).toBeTruthy();
        act(() => vi.advanceTimersByTime(1000));
        expect(slot.getByText("2 of 2")).toBeTruthy();
        expect(getButtonByText(slot, "Rule? 1").textContent).toContain(
          "Metrics",
        );
        fireEvent.click(getButtonByText(slot, "Back"));
        expect(
          slot
            .getByRole("radio", { name: "Metrics" })
            .getAttribute("aria-checked"),
        ).toBe("true");
        fireEvent.click(getButtonByText(slot, "Next"));
        fireEvent.click(getButtonByText(slot, "SQLite"));
        act(() => vi.advanceTimersByTime(1000));
        expect(slot.getByText("2 of 2")).toBeTruthy();
        expect(submit).not.toHaveBeenCalled();
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Enter",
        });
        expect(submit).toHaveBeenCalledExactlyOnceWith({
          answers: { q0: { selected: ["q0o0"] }, q1: { selected: ["q1o1"] } },
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["multiple choices", "free text"] as const)(
    "keeps %s on the current question until explicit navigation",
    (method) => {
      vi.useFakeTimers();

      try {
        const slot = render(multi);

        if (method === "multiple choices") {
          fireEvent.click(getButtonByText(slot, "Metrics"));
          fireEvent.keyDown(document.body, { key: "2" });
        } else {
          fireEvent.change(slot.getByLabelText("Extras answer"), {
            target: { value: "A custom answer" },
          });
        }

        act(() => vi.advanceTimersByTime(1000));
        expect(slot.getByText("1 of 2")).toBeTruthy();
        fireEvent.click(getButtonByText(slot, "Next"));
        expect(slot.getByText("2 of 2")).toBeTruthy();
        expect(
          slot.getByRole("button", { name: "Submit 1 answer" }),
        ).toHaveProperty("disabled", true);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("restores partial selections, free text, and the current question after navigation and from saved storage", () => {
    const draftKey = "thr_draft:pint_draft";
    const storageKey = `omnyo.question-draft.v1:${draftKey}`;
    const original = window.localStorage.getItem(storageKey);

    try {
      const slot = render(multi, { draftKey });
      fireEvent.click(getButtonByText(slot, "Metrics"));
      fireEvent.click(getButtonByText(slot, "Tracing"));
      fireEvent.click(getButtonByText(slot, "Next"));
      fireEvent.change(slot.getByLabelText("Database answer"), {
        target: { value: "  DuckDB\nwith extensions  " },
      });
      slot.unmount();

      const restored = render(multi, { draftKey });
      expect(restored.getByText("2 of 2")).toBeTruthy();
      expect(restored.getByLabelText("Database answer")).toHaveProperty(
        "value",
        "  DuckDB\nwith extensions  ",
      );
      fireEvent.click(getButtonByText(restored, "Back"));
      expect(
        getButtonByText(restored, "Metrics").getAttribute("aria-pressed"),
      ).toBe("true");
      expect(
        getButtonByText(restored, "Tracing").getAttribute("aria-pressed"),
      ).toBe("true");
      restored.unmount();

      const saved = window.localStorage.getItem(storageKey);
      expect(saved).not.toBeNull();
      const freshKey = "thr_draft:pint_reloaded";
      window.localStorage.setItem(
        `omnyo.question-draft.v1:${freshKey}`,
        saved!,
      );
      const reloaded = render(multi, { draftKey: freshKey });
      expect(
        getButtonByText(reloaded, "Metrics").getAttribute("aria-pressed"),
      ).toBe("true");
      fireEvent.click(getButtonByText(reloaded, "Next"));
      expect(reloaded.getByLabelText("Database answer")).toHaveProperty(
        "value",
        "  DuckDB\nwith extensions  ",
      );
      reloaded.unmount();
      window.localStorage.removeItem(`omnyo.question-draft.v1:${freshKey}`);
    } finally {
      if (original === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, original);
    }
  });

  it.each(["submit", "cancel"] as const)(
    "retains drafts on failed %s and clears them only after success",
    async (action) => {
      const draftKey = `thr_draft:pint_${action}`;
      const storageKey = `omnyo.question-draft.v1:${draftKey}`;
      const original = window.localStorage.getItem(storageKey);

      try {
        const handler = vi.fn<() => Promise<void>>(async () => {
          throw new Error("offline");
        });

        const slot = render(singleSelect, { draftKey, [action]: handler });
        fireEvent.click(getButtonByText(slot, "SQLite"));
        const buttonLabel = action === "submit" ? "Submit answer" : "Cancel";
        await act(async () =>
          fireEvent.click(getButtonByText(slot, buttonLabel)),
        );
        slot.unmount();
        let finish: () => void = () => {};

        handler.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        );
        const restored = render(singleSelect, { draftKey, [action]: handler });
        expect(
          getButtonByText(restored, "SQLite").getAttribute("aria-checked"),
        ).toBe("true");
        fireEvent.click(getButtonByText(restored, buttonLabel));
        expect(window.localStorage.getItem(storageKey)).not.toBeNull();
        restored.unmount();
        await act(async () => finish());
        expect(window.localStorage.getItem(storageKey)).toBeNull();
        const cleared = render(singleSelect, { draftKey });
        expect(
          getButtonByText(cleared, "SQLite").getAttribute("aria-checked"),
        ).toBe("false");
        cleared.unmount();
      } finally {
        if (original === null) window.localStorage.removeItem(storageKey);
        else window.localStorage.setItem(storageKey, original);
      }
    },
  );

  it.each(["submit", "cancel"] as const)(
    "keeps answers on screen and locks the form after a successful %s",
    async (action) => {
      const draftKey = `thr_draft:pint_settled_${action}`;
      const storageKey = `omnyo.question-draft.v1:${draftKey}`;

      try {
        const slot = render(singleSelect, {
          draftKey,
          [action]: async () => {},
        });

        fireEvent.click(getButtonByText(slot, "SQLite"));
        const buttonLabel = action === "submit" ? "Submit answer" : "Cancel";
        await act(async () =>
          fireEvent.click(getButtonByText(slot, buttonLabel)),
        );
        expect(window.localStorage.getItem(storageKey)).toBeNull();
        expect(
          getButtonByText(slot, "SQLite").getAttribute("aria-checked"),
        ).toBe("true");
        expect(getButtonByText(slot, "Submit answer").disabled).toBe(true);
        expect(getButtonByText(slot, "Cancel").disabled).toBe(true);
      } finally {
        window.localStorage.removeItem(storageKey);
      }
    },
  );

  it("advances and submits multiple questions entirely by keyboard", () => {
    const submit = vi.fn(async () => undefined);
    const slot = render(multi, { submit });
    fireEvent.keyDown(document.body, { key: "1" });
    fireEvent.keyDown(document.activeElement!, { key: "2" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(slot.getByText("2 of 2")).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "2" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      answers: {
        q0: { selected: ["q0o0", "q0o1"] },
        q1: { selected: ["q1o1"] },
      },
    });
  });

  it("keeps several options selected and walks both questions before submitting", () => {
    const submit = vi.fn<(value: InteractionResponse) => Promise<void>>(
      async () => undefined,
    );

    const slot = render(multi, { submit });

    expect(slot.getByText("1 of 2")).toBeTruthy();
    fireEvent.click(getButtonByText(slot, "Metrics"));
    fireEvent.click(getButtonByText(slot, "Tracing"));
    fireEvent.click(getButtonByText(slot, "Next"));

    expect(slot.getByText("2 of 2")).toBeTruthy();
    fireEvent.click(getButtonByText(slot, "Postgres"));
    fireEvent.click(getButtonByText(slot, "Submit 2 answers"));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0]).toEqual({
      answers: {
        q0: { selected: ["q0o0", "q0o1"] },
        q1: { selected: ["q1o0"] },
      },
    } satisfies InteractionResponse);
  });

  it("cancels the request instead of submitting", () => {
    const cancel = vi.fn(async () => undefined);
    const slot = render(multi, { cancel });

    fireEvent.click(getButtonByText(slot, "Cancel"));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe("question answer dictation", () => {
  it("appends a transcript to the latest edited answer without submitting", () => {
    const submit = vi.fn(async () => undefined);
    const slot = render(singleSelect, { submit });
    const input = slot.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Initial" } });
    const recording = vi.mocked(useVoiceInput).mock.calls.at(-1)?.[0];
    fireEvent.click(slot.getByRole("button", { name: "Start voice input" }));
    fireEvent.change(input, { target: { value: "Edited" } });
    act(() => recording?.onTranscript("dictated answer"));
    expect(input).toHaveProperty("value", "Edited dictated answer");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(getButtonByText(slot, "Submit answer"));
    expect(submit).toHaveBeenCalledWith({
      answers: { q0: { selected: [], freeText: "Edited dictated answer" } },
    });
  });

  it("ignores late transcripts after moving to another question", () => {
    const first = singleSelect.questions[0]!;

    const slot = render({
      questions: [
        first,
        { ...first, id: "q1", prompt: "Which cache?", shortLabel: "Cache" },
      ],
    });

    fireEvent.change(slot.getByRole("textbox"), {
      target: { value: "Keep this" },
    });
    const recording = vi.mocked(useVoiceInput).mock.calls.at(-1)?.[0];
    fireEvent.click(getButtonByText(slot, "Next"));
    act(() => recording?.onTranscript("discard this"));
    expect(slot.getByRole("textbox")).toHaveProperty("value", "");
    fireEvent.click(getButtonByText(slot, "Back"));
    expect(slot.getByRole("textbox")).toHaveProperty("value", "Keep this");
  });

  it("blocks navigation and submission while recording, then allows editing and cancelling inline while transcribing", () => {
    const idle = vi.mocked(useVoiceInput)({
      onTranscript: vi.fn(),
      onTranscribe: vi.fn(),
    });

    const stopToStoreJob = vi.fn(
      (jobOptions: { targetKey: string; mode: "draft" | "send" }) =>
        createVoiceTranscriptionJob({
          targetKey: jobOptions.targetKey,
          mode: jobOptions.mode,
          durationMs: 2_000,
          onTranscribe: () => new Promise<string>(() => {}),
        }),
    );

    vi.mocked(useVoiceInput).mockReturnValue({
      ...idle,
      state: "recording",
      isRecording: true,
      isListening: true,
      stopToStoreJob,
    });
    const submit = vi.fn(async () => undefined);
    const slot = render(singleSelect, { submit });
    const input = slot.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Typed answer" } });
    expect(getButtonByText(slot, "Submit answer").disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(submit).not.toHaveBeenCalled();

    vi.mocked(useVoiceInput).mockReturnValue({
      ...idle,
      state: "idle",
      isRecording: false,
      isListening: false,
      stopToStoreJob,
    });
    fireEvent.click(slot.getByRole("button", { name: "Stop and add text" }));
    expect(stopToStoreJob).toHaveBeenCalledOnce();
    expect(getButtonByText(slot, "Submit answer").disabled).toBe(false);
    fireEvent.click(slot.getByRole("button", { name: "Cancel transcription" }));
    expect(
      slot.queryByRole("button", { name: "Cancel transcription" }),
    ).toBeNull();
    resetVoiceTranscriptionStoreForTest();
  });
});

describe("sending", () => {
  it("keeps the answer visible and disabled while it is sent", async () => {
    let finish: () => void = () => {};

    const submit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    const slot = render(singleSelect, { submit });
    fireEvent.click(getButtonByText(slot, "SQLite"));
    fireEvent.change(slot.getByLabelText("Database answer"), {
      target: { value: "Keep it" },
    });
    fireEvent.click(getButtonByText(slot, "Submit answer"));

    expect(slot.getByRole("status").textContent).toContain("Sending answer…");
    expect(slot.getByLabelText("Database answer")).toHaveProperty(
      "disabled",
      true,
    );
    expect(slot.getByLabelText("Database answer")).toHaveProperty(
      "value",
      "Keep it",
    );
    expect(getButtonByText(slot, "Postgres").disabled).toBe(true);
    expect(getButtonByText(slot, "Submit answer").disabled).toBe(true);
    expect(getButtonByText(slot, "Cancel").disabled).toBe(true);
    await act(async () => finish());
    expect(slot.queryByRole("status")).toBeNull();
    expect(submit).toHaveBeenCalledOnce();
  });
});

const comparePayload: InteractionPayload = {
  questions: [
    {
      id: "layout",
      prompt: "Which layout?",
      shortLabel: "Layout",
      multiSelect: false,
      allowFreeText: true,
      options: [
        {
          value: "grid",
          label: "Grid",
          description: "Cards in rows.",
          preview: "GRID PREVIEW",
          recommended: true,
        },
        { value: "list", label: "List", preview: "LIST PREVIEW" },
        { value: "none", label: "Leave it" },
      ],
    },
    {
      id: "timing",
      prompt: "When should it ship?",
      shortLabel: "Timing",
      multiSelect: false,
      allowFreeText: true,
      options: [{ value: "now", label: "Now" }],
    },
  ],
};

function ComposedDecision({
  submit,
}: {
  submit: (answers: Record<string, QuestionAnswer>) => Promise<void>;
}) {
  const { controller } = useAppQuestionFormController({
    questions: comparePayload.questions,
    disabled: false,
    cancelDisabled: false,
    onSubmit: submit,
    onCancel: () => {},
  });

  if (!controller) return null;

  return (
    <QuestionFormFrame controller={controller}>
      <QuestionStepper controller={controller} variant="pills" />
      <section aria-label="Context">
        <QuestionOptionCompare
          controller={controller}
          renderPreview={(preview) => <QuestionPreview preview={preview} />}
        />
      </section>
      <section aria-label="Answer">
        <QuestionOptionCards controller={controller} size="comfortable" />
        <QuestionNoteField controller={controller} size="comfortable" />
        <QuestionFormActions
          controller={controller}
          size="comfortable"
          cancelLabel="Skip all"
        />
      </section>
    </QuestionFormFrame>
  );
}

describe("composing the parts around one controller", () => {
  function renderComposed() {
    const submit = vi.fn(async () => {});

    const slot = renderReact(
      <TooltipProvider>
        <AppCommandProvider>
          <ThreadQuestionFormHost>
            <ComposedDecision submit={submit} />
          </ThreadQuestionFormHost>
        </AppCommandProvider>
      </TooltipProvider>,
    );

    return {
      slot,
      submit,
      context: within(slot.getByRole("region", { name: "Context" })),
      answer: within(slot.getByRole("region", { name: "Answer" })),
    };
  }

  it("keeps the compare grid and the option cards on one selection", () => {
    const { slot, context, answer } = renderComposed();

    const previews = context.getByRole("radiogroup", {
      name: "Option previews",
    });

    expect(within(previews).getAllByRole("radio")).toHaveLength(3);
    expect(context.getByText("GRID PREVIEW")).toBeTruthy();
    expect(context.getByText("No preview")).toBeTruthy();
    expect(answer.queryByText("GRID PREVIEW")).toBeNull();

    fireEvent.click(context.getByRole("radio", { name: "List" }));
    expect(
      answer.getByRole("radio", { name: "List" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(slot.getByText("1 of 2")).toBeTruthy();

    fireEvent.click(answer.getByRole("radio", { name: "Grid, recommended" }));
    expect(
      context
        .getByRole("radio", { name: "Grid, recommended" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      context.getByRole("radio", { name: "List" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("shares answers, steps and the note between parts and submits them together", async () => {
    vi.useFakeTimers();

    try {
      const { slot, submit, context, answer } = renderComposed();
      const listCard = context.getByRole("radio", { name: "List" });

      fireEvent.keyDown(listCard, { key: " " });
      expect(listCard.getAttribute("aria-checked")).toBe("true");
      act(() => vi.advanceTimersByTime(1000));
      expect(slot.getByText("1 of 2")).toBeTruthy();

      fireEvent.keyDown(document.body, { key: "4" });
      const note = answer.getByLabelText("Layout answer");
      expect(document.activeElement).toBe(note);
      fireEvent.change(note, { target: { value: "Only on wide panes" } });
      expect(
        answer
          .getByRole("radio", { name: "List" })
          .getAttribute("aria-checked"),
      ).toBe("false");

      fireEvent.click(answer.getByRole("button", { name: "Next" }));
      expect(slot.getByText("2 of 2")).toBeTruthy();
      expect(
        slot.getByRole("button", { name: "Layout Only on wide panes" }),
      ).toBeTruthy();
      expect(
        context.queryByRole("radiogroup", { name: "Option previews" }),
      ).toBeNull();
      fireEvent.click(answer.getByRole("radio", { name: "Now" }));
      await act(async () => {
        fireEvent.click(
          answer.getByRole("button", { name: "Submit 2 answers" }),
        );
      });
      expect(submit).toHaveBeenCalledExactlyOnceWith({
        layout: { selected: [], freeText: "Only on wide panes" },
        timing: { selected: ["now"] },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
