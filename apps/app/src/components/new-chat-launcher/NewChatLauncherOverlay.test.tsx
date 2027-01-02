// @vitest-environment jsdom

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import {
  MemoryRouter,
  useNavigate,
  type NavigateFunction,
  type NavigateOptions,
} from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyboardCommandId } from "@omnyo/domain";
import { createPendingChat } from "@/lib/pending-chat-creations";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import type { LauncherComposerProps } from "./LauncherComposer";
import { NewChatLauncherOverlay } from "./NewChatLauncherOverlay";
import { newChatLauncherAtom, openNewChatLauncher } from "./new-chat-launcher";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn<
    (command: KeyboardCommandId, target: EventTarget | null) => boolean
  >(() => false),
  getShortcutCommand: vi.fn<
    (
      event: KeyboardEvent,
      commands: readonly KeyboardCommandId[],
    ) => KeyboardCommandId | null
  >(() => null),
  toastError: vi.fn(),
  insertTypedText: vi.fn(),
  preloadLauncher: vi.fn(async () => {}),
  launcherLoaded: true,
  editorReady: true,
  portalEditor: false,
  lastProps: null as LauncherComposerProps | null,
}));

vi.mock("./LazyLauncherComposer", () => {
  const LazyLauncherComposer = (props: LauncherComposerProps) => {
    mocks.lastProps = props;
    props.promptBoxRef.current = {
      focusEnd: vi.fn(),
      clearEditor: vi.fn(),
      captureHeightForLayoutChange: vi.fn(),
      insertTextAtCursor: vi.fn(),
      insertTypedText: mocks.insertTypedText,
      sendVoiceTranscript: vi.fn(),
      getTextBeforeCursor: vi.fn(),
      playVoiceCompletionTransition: vi.fn(async () => {}),
      openAttachmentPicker: vi.fn(),
      applyPromptAction: vi.fn(),
    };

    return mocks.editorReady ? (
      <>
        <textarea aria-label="Launcher editor" />
        {mocks.portalEditor
          ? createPortal(
              <div role="dialog" aria-label="Other dialog">
                <textarea aria-label="Other dialog editor" />
              </div>,
              document.body,
            )
          : null}
      </>
    ) : (
      <div>Loading the launcher</div>
    );
  };

  return {
    LazyLauncherComposer: Object.assign(LazyLauncherComposer, {
      isLoaded: () => mocks.launcherLoaded,
      preloadWhenIdle: mocks.preloadLauncher,
    }),
  };
});

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({
    dispatch: mocks.dispatch,
    getShortcutCommand: mocks.getShortcutCommand,
  }),
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: mocks.toastError },
}));

function NavigatorProbe({
  onNavigate,
}: {
  onNavigate: (navigate: NavigateFunction) => void;
}) {
  const navigate = useNavigate();

  useEffect(() => {
    onNavigate(navigate);
  }, [navigate, onNavigate]);

  return null;
}

function renderOverlay(initialPath = "/projects/proj_omnyo/threads/thr_abc") {
  const store = createStore();
  let navigate: NavigateFunction = () => {};

  const wrapper = ({ children }: { children: ReactNode }) => (
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={[initialPath]}>
        <NavigatorProbe onNavigate={(next) => (navigate = next)} />
        {children}
      </MemoryRouter>
    </JotaiProvider>
  );

  render(<NewChatLauncherOverlay />, { wrapper });

  act(() => store.set(newChatLauncherAtom, openNewChatLauncher));

  return {
    store,
    navigate: (path: string, options?: NavigateOptions) =>
      act(() => void navigate(path, options)),
  };
}

async function startedPendingChat(realThreadId: string): Promise<string> {
  const pending = createPendingChat({
    queueOwner: {},
    request: {
      projectId: "proj_omnyo",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "full",
      environment: { type: "reuse", environmentId: "env_omnyo" },
      executionInputSources: { providerId: "explicit", model: "explicit" },
      input: [{ type: "text", text: "first chat", mentions: [] }],
    },
    create: async () =>
      makeThreadResponse({ id: realThreadId, projectId: "proj_omnyo" }),
    send: vi.fn(),
    renderer: () => null,
    prepare: async () => {},
  });

  await pending.completion;

  return pending.id;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.lastProps = null;
  mocks.launcherLoaded = true;
  mocks.editorReady = true;
  mocks.portalEditor = false;
});

describe("NewChatLauncherOverlay", () => {
  it("keeps the dialog named without a visible header or close button", () => {
    renderOverlay();

    const dialog = screen.getByRole("dialog", { name: "New chat" });
    expect(dialog.querySelector("header")).toBeNull();
    expect(screen.getByText("New chat").classList.contains("sr-only")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Close new chat" })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Launcher editor" }),
    ).not.toBeNull();
  });

  it("ignores Escape during composition", () => {
    const { store } = renderOverlay();
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Launcher editor" }),
      {
        key: "Escape",
        isComposing: true,
      },
    );
    expect(store.get(newChatLauncherAtom).open).toBe(true);
  });

  it("closes when the backdrop is clicked", () => {
    const { store } = renderOverlay();
    fireEvent.click(document.querySelector(".omnyo-new-chat-backdrop")!);
    expect(store.get(newChatLauncherAtom).open).toBe(false);
  });

  it("uses frosted glass styling without the SVG displacement lens", () => {
    renderOverlay();
    const dialog = screen.getByRole("dialog", { name: "New chat" });
    expect(dialog.classList.contains("new-chat-glass")).toBe(true);
    expect(
      dialog.querySelectorAll("#omnyo-new-chat-pane feDisplacementMap"),
    ).toHaveLength(0);
    expect(
      dialog.querySelector("svg[aria-hidden=true] #omnyo-new-chat-pane"),
    ).toBeNull();
  });

  it("opens non-modally without hiding the app root or locking body scroll", () => {
    renderOverlay();
    const dialog = screen.getByRole("dialog", { name: "New chat" });
    const appRoot = document.body.firstElementChild;

    expect(dialog).not.toBeNull();
    expect(appRoot?.getAttribute("aria-hidden")).toBeNull();
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(document.body.style.overflow).toBe("");
    expect(document.querySelector(".omnyo-new-chat-backdrop")).not.toBeNull();
  });

  it("leaves room for the composer's popups, which open outside its box", () => {
    renderOverlay();

    const { classList } = screen.getByRole("dialog", { name: "New chat" });

    expect(classList.contains("overflow-visible")).toBe(true);
    expect(classList.contains("overflow-y-auto")).toBe(false);
  });

  it("closes on Escape from the editor", () => {
    const { store } = renderOverlay();
    const editor = screen.getByRole("textbox", { name: "Launcher editor" });

    fireEvent.keyDown(editor, { key: "Escape" });

    expect(store.get(newChatLauncherAtom).open).toBe(false);
  });

  it("closes when the route changes", () => {
    const { store, navigate } = renderOverlay();

    navigate("/settings");

    expect(store.get(newChatLauncherAtom).open).toBe(false);
  });

  it("stays open when the chat underneath finishes starting", async () => {
    const pendingId = await startedPendingChat("thr_started");

    const { store, navigate } = renderOverlay(
      `/projects/proj_omnyo/threads/${pendingId}`,
    );

    navigate("/projects/proj_omnyo/threads/thr_started", { replace: true });

    expect(store.get(newChatLauncherAtom).open).toBe(true);

    navigate("/settings");

    expect(store.get(newChatLauncherAtom).open).toBe(false);
  });

  it("still closes when the route leaves a starting chat for another chat", async () => {
    const pendingId = await startedPendingChat("thr_started_elsewhere");

    const { store, navigate } = renderOverlay(
      `/projects/proj_omnyo/threads/${pendingId}`,
    );

    navigate("/projects/proj_omnyo/threads/thr_other");

    expect(store.get(newChatLauncherAtom).open).toBe(false);
  });

  it("refocuses instead of closing when ⌘N is pressed inside it", () => {
    const { store } = renderOverlay();
    const before = store.get(newChatLauncherAtom).focusRequest;
    const backdrop = document.querySelector(".omnyo-new-chat-backdrop");
    expect(backdrop?.classList.contains("omnyo-spotlight-backdrop")).toBe(true);

    mocks.getShortcutCommand.mockReturnValueOnce("thread.new");
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Launcher editor" }),
      {
        key: "n",
        metaKey: true,
      },
    );

    expect(store.get(newChatLauncherAtom)).toEqual({
      open: true,
      focusRequest: before + 1,
    });
    expect(document.querySelector(".omnyo-new-chat-backdrop")).toBe(backdrop);
  });

  it.each([
    "modelPicker.toggle",
    "modelPicker.cycleModel",
    "modelPicker.cycleModelBackward",
    "modelPicker.cycleProvider",
    "modelPicker.cycleProviderBackward",
    "modelPicker.cycleReasoning",
    "modelPicker.cycleReasoningBackward",
  ] satisfies readonly KeyboardCommandId[])(
    "runs a configured %s shortcut once inside the launcher",
    (command) => {
      const { store } = renderOverlay();
      const before = store.get(newChatLauncherAtom);

      const editor = screen.getByRole("textbox", {
        name: "Launcher editor",
      });

      mocks.getShortcutCommand.mockImplementationOnce((event, commands) =>
        event.key === "e" &&
        event.altKey &&
        event.ctrlKey &&
        commands.includes(command)
          ? command
          : null,
      );
      mocks.dispatch.mockReturnValueOnce(true);

      const unhandled = fireEvent.keyDown(editor, {
        key: "e",
        altKey: true,
        ctrlKey: true,
      });

      expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(command, editor);
      expect(unhandled).toBe(false);
      expect(store.get(newChatLauncherAtom)).toBe(before);
    },
  );

  it("leaves an unavailable picker shortcut for the editor to handle", () => {
    const { store } = renderOverlay();
    const before = store.get(newChatLauncherAtom);
    const editor = screen.getByRole("textbox", { name: "Launcher editor" });
    const onKeyDown = vi.fn();

    editor.addEventListener("keydown", onKeyDown);
    mocks.getShortcutCommand.mockImplementationOnce((_event, commands) =>
      commands.includes("modelPicker.cycleReasoning")
        ? "modelPicker.cycleReasoning"
        : null,
    );

    const unhandled = fireEvent.keyDown(editor, { key: "t", altKey: true });

    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(
      "modelPicker.cycleReasoning",
      editor,
    );
    expect(unhandled).toBe(true);
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(store.get(newChatLauncherAtom)).toBe(before);
  });

  it("leaves shortcuts in another portaled dialog to that dialog", () => {
    mocks.portalEditor = true;

    renderOverlay();

    const unhandled = fireEvent.keyDown(
      screen.getByLabelText("Other dialog editor"),
      { key: "t", altKey: true },
    );

    expect(mocks.getShortcutCommand).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(unhandled).toBe(true);
  });

  it("offers to reopen when a chat it started fails without opening", () => {
    const { store } = renderOverlay();

    act(() => mocks.lastProps?.onClose("submitted"));
    act(() => mocks.lastProps?.onUnopenedFailure(new Error("create failed")));

    expect(store.get(newChatLauncherAtom).open).toBe(false);
    expect(mocks.toastError).toHaveBeenCalledWith("Couldn't start the chat.", {
      action: { label: "Reopen", onClick: expect.any(Function) },
    });

    const [, options] = mocks.toastError.mock.calls[0] ?? [];

    act(() => options.action.onClick());

    expect(store.get(newChatLauncherAtom).open).toBe(true);
  });

  it("keeps keys typed before the editor is ready and inserts them once it takes focus", () => {
    mocks.editorReady = false;

    const { store } = renderOverlay();
    const dialog = screen.getByRole("dialog", { name: "New chat" });

    for (const key of ["a", "b", "x", "Backspace", "c"]) {
      fireEvent.keyDown(dialog, { key });
    }

    mocks.editorReady = true;
    act(() => store.set(newChatLauncherAtom, openNewChatLauncher));

    const editor = screen.getByRole("textbox", { name: "Launcher editor" });

    editor.setAttribute("contenteditable", "true");
    fireEvent.focus(editor);

    expect(mocks.insertTypedText).toHaveBeenCalledExactlyOnceWith("abc");
  });
  it("lets go of focus when it closes because the started chat opened", () => {
    renderOverlay();
    const editor = screen.getByRole("textbox", { name: "Launcher editor" });

    editor.focus();
    expect(document.activeElement).toBe(editor);

    act(() => mocks.lastProps?.onClose("opened"));

    expect(document.activeElement).toBe(document.body);
  });

  it("preloads LazyLauncherComposer after critical loads settle when not yet loaded", async () => {
    mocks.launcherLoaded = false;

    const raf = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback(0);

        return 0;
      });

    try {
      renderOverlay();
      await act(async () => {});
      expect(mocks.preloadLauncher).toHaveBeenCalledOnce();
    } finally {
      raf.mockRestore();
    }
  });

  it("skips preloading LazyLauncherComposer when already loaded", async () => {
    mocks.launcherLoaded = true;
    renderOverlay();
    await act(async () => {});
    expect(mocks.preloadLauncher).not.toHaveBeenCalled();
  });
});
