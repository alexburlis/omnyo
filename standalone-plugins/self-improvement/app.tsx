import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useAppContext,
  experimental_useAppNavigate,
  experimental_useVisibleAppContext,
  useRpc,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@omnyo/shared-ui/button";
import { usePortalScopeProps } from "@omnyo/shared-ui/lib/portal-scope";
import { foregroundOwnsInput } from "./overlay-ownership";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  MAX_STORED_SNAPSHOTS,
  configSchema,
  type Config,
  type Target,
  type rpcContract,
} from "./contract";
import {
  assertNever,
  initialDefaultsState,
  initialFormState,
  loadDefaults,
  submitDefaultsForm,
  transitionDefaults,
  transitionForm,
  type DefaultsState,
  type SaveStatus,
} from "./defaults-state";
import {
  reviewAction,
  transition,
  type Note,
  type PickerState,
  type ReviewAction,
} from "./picker-state";
import { downloadDraft } from "./draft";
import {
  captureSelection,
  classifyCustomizerRoute,
  extractPromptText,
  pickTarget,
  sanitizeElementTag,
  selectionName,
} from "./selection";
import {
  captureClickSnapshot,
  createRuntimeDiagnosticsCollector,
  type RuntimeDiagnosticsCollector,
} from "./snapshot";
import { captureScreenshot } from "./screenshot";
import { destination, PreparationError, prepareBatch } from "./submission";
import "./app.css";

const icon = "self-improvement/improve";

let state: PickerState = { kind: "idle", notes: [] };

let nextId = 0;

let opener: HTMLElement | null = null;

let diagnosticsCollector: RuntimeDiagnosticsCollector | null = null;

const listeners = new Set<() => void>();

function dispatch(event: Parameters<typeof transition>[1]) {
  const next = transition(state, event);

  if (state === next) return;
  state = next;

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function usePicker() {
  return useSyncExternalStore(subscribe, () => state);
}

function toggle(target?: HTMLElement) {
  if (state.kind === "idle") {
    if (foregroundOwnsInput(document)) return;
    opener =
      target ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }

  dispatch({ type: "toggle" });

  if (state.kind === "idle") {
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }
}

function SidebarAction() {
  const picker = usePicker();

  return (
    <Button
      data-self-improvement=""
      variant="ghost"
      size="icon"
      className="self-improvement-action relative size-8 pointer-coarse:size-10"
      aria-label="Customize Omnyo"
      aria-pressed={picker.kind !== "idle"}
      onClick={(event) => toggle(event.currentTarget)}
      disabled={picker.kind === "sending"}
    >
      <span title="Customize Omnyo" className="grid size-full place-items-center">
        <Icon name={icon} className="size-4" aria-hidden />
      </span>
      {picker.notes.length > 0 && (
        <span className="absolute -top-0.5 -right-0.5 rounded-full bg-primary px-1 text-[10px] text-primary-foreground">
          {picker.notes.length}
        </span>
      )}
    </Button>
  );
}

function pick(element: Element, threadId: string | null, sdk: ReturnType<typeof useSdk>) {
  try {
    const target = pickTarget(element);
    const existing = state.notes.find((note) => note.element === target);

    if (existing) {
      dispatch({ type: "edit", id: existing.id });

      return;
    }

    if (state.notes.length >= MAX_STORED_SNAPSHOTS) {
      toast.error(
        `Send or remove a change before picking more than ${MAX_STORED_SNAPSHOTS} elements.`,
      );

      return;
    }

    const selection = captureSelection(target, location.pathname, threadId);
    const snapshot = captureClickSnapshot(target, selection, diagnosticsCollector?.snapshot());
    const id = ++nextId;
    const capture = captureScreenshot(target);
    dispatch({
      type: "pick",
      note: { id, element: target, snapshot, comment: "", screenshot: { kind: "capturing" } },
    });
    void capture.then(
      (url) => dispatch({ type: "capture", id, result: { kind: "ready", url } }),
      () => dispatch({ type: "capture", id, result: { kind: "failed" } }),
    );
    void sdk.system
      .experimental_recordTelemetryEvent({
        name: "customizer_picked",
        properties: {
          route: classifyCustomizerRoute(selection.pathname),
          element_tag: sanitizeElementTag(selection.tag),
        },
      })
      .catch(() => undefined);
  } catch (cause) {
    toast.error(cause instanceof Error ? cause.message : "Could not select this element.");
  }
}

function selectable(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    !target.closest("[data-self-improvement], [data-sidebar-mobile-backdrop]")
  );
}

function PickerLayer() {
  const sdk = useSdk();
  const { threadId } = experimental_useAppContext();
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };

    const block = (event: Event) => {
      if (foregroundOwnsInput(document) || !selectable(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.documentElement.setAttribute("data-self-improvement-picking", "");
    document.addEventListener(
      "pointermove",
      (event) => {
        const target = document.elementFromPoint(event.clientX, event.clientY);
        setRect(selectable(target) ? pickTarget(target).getBoundingClientRect() : null);
      },
      options,
    );
    document.addEventListener("scroll", () => setRect(null), options);

    for (const type of ["pointerdown", "mousedown", "mouseup", "dblclick", "contextmenu"])
      document.addEventListener(type, block, options);
    document.addEventListener(
      "pointerup",
      (event) => {
        if (foregroundOwnsInput(document) || !selectable(event.target)) return;
        block(event);

        if (event.button === 0) {
          setRect(null);
          pick(event.target, threadId, sdk);
        }
      },
      options,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (foregroundOwnsInput(document) || !selectable(event.target)) return;
        block(event);

        if (event.detail === 0) pick(event.target, threadId, sdk);
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || event.isComposing || foregroundOwnsInput(document)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        toggle();
      },
      options,
    );

    return () => {
      controller.abort();
      document.documentElement.removeAttribute("data-self-improvement-picking");
    };
  }, [threadId, sdk]);

  return (
    rect && (
      <div
        className="self-improvement-outline"
        style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      />
    )
  );
}

function useDefaults(active: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [defaults, dispatch] = useReducer(transitionDefaults, active, initialDefaultsState);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!active) {
      dispatch({ type: "DEACTIVATE" });

      return;
    }

    let current = true;

    void loadDefaults(
      () => rpc.call("config", null),
      () => rpc.call("targets", null),
      () => current,
      dispatch,
    );

    return () => {
      current = false;
    };
  }, [active, rpc, attempt]);

  return { defaults, reload: () => setAttempt((count) => count + 1) };
}

function PickedElementRing({ element, number }: { element: Element; number: number }) {
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    let frame = 0;

    const measure = () => {
      frame = 0;
      setRect(element.isConnected ? element.getBoundingClientRect() : null);
    };

    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };

    const controller = new AbortController();
    const observer = new ResizeObserver(schedule);

    observer.observe(element);
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
      signal: controller.signal,
    });
    window.addEventListener("resize", schedule, { signal: controller.signal });
    measure();

    return () => {
      observer.disconnect();
      controller.abort();

      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [element]);

  if (rect === null || (rect.width === 0 && rect.height === 0)) return null;

  return (
    <div
      aria-hidden
      className="self-improvement-outline"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    >
      <span>{number}</span>
    </div>
  );
}

function SaveFeedback({ status }: { status: SaveStatus }) {
  switch (status.kind) {
    case "idle":
    case "saving":
      return null;
    case "saved":
      return (
        <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Icon name="CircleCheck" aria-hidden="true" className="size-4 text-success-foreground" />
          Defaults saved.
        </p>
      );
    case "failed":
      return (
        <p role="status" className="flex items-center gap-1.5 text-sm text-destructive-text">
          <Icon name="AlertCircle" aria-hidden="true" className="size-4" />
          {status.message}
        </p>
      );
    default:
      return assertNever(status);
  }
}

function DefaultsForm({ initial, targets }: { initial: Config; targets: Target[] }) {
  const rpc = useRpc<typeof rpcContract>();
  const [form, dispatch] = useReducer(transitionForm, initial, initialFormState);
  const mountedRef = useRef(true);
  const nextRequestId = useRef(0);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  return (
    <form
      className="flex max-w-xl flex-col gap-5"
      onSubmit={async (event) => {
        event.preventDefault();

        if (form.status.kind === "saving" || form.config.model === "") return;
        const requestId = nextRequestId.current + 1;
        nextRequestId.current = requestId;

        await submitDefaultsForm(
          (config) => rpc.call("save", config),
          form.config,
          requestId,
          () => mountedRef.current,
          dispatch,
        );
      }}
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        Customizer sends all your comments to one new chat in this folder with this model.
      </p>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-foreground">Chat folder</span>
        <span className="relative flex">
          <select
            aria-label="Chat folder"
            className="h-9 w-full cursor-pointer appearance-none truncate rounded-md border border-input bg-background pr-9 pl-3 text-sm text-foreground hover:border-ring/40 focus-visible:border-ring/60 focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-ring/15"
            value={form.config.environmentId}
            onChange={(event) => {
              dispatch({
                type: "EDIT",
                config: { ...form.config, environmentId: event.target.value },
              });
            }}
          >
            {targets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.path}
                {target.name !== target.path ? ` · ${target.name}` : ""}
              </option>
            ))}
          </select>
          <Icon
            name="ChevronDown"
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </span>
        <span className="text-xs text-muted-foreground">
          In a folder that is not Omnyo&rsquo;s source, the chat is asked to make the change with
          settings, a theme or a plugin.
        </span>
      </label>
      <div className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-foreground">Default model</span>
        <ProviderModelPicker
          routing={{ kind: "environment", environmentId: form.config.environmentId }}
          value={form.config}
          onChange={(value) => {
            dispatch({
              type: "EDIT",
              config: configSchema.parse({ ...value, environmentId: form.config.environmentId }),
            });
          }}
        />
      </div>
      <div className="flex items-center gap-3 border-t border-border pt-4">
        <Button
          type="submit"
          className="w-fit"
          disabled={form.status.kind === "saving" || form.config.model === ""}
        >
          {form.status.kind === "saving" ? "Saving…" : "Save defaults"}
        </Button>
        <SaveFeedback status={form.status} />
      </div>
    </form>
  );
}

function initialConfig(saved: Config | null, targets: Target[]): Config {
  if (saved !== null && targets.some((target) => target.id === saved.environmentId)) return saved;

  return {
    environmentId: targets[0]?.id ?? "",
    providerId: saved?.providerId ?? "",
    model: saved?.model ?? "",
    reasoningLevel: saved?.reasoningLevel ?? "medium",
  };
}

function Settings() {
  const { defaults } = useDefaults(true);

  switch (defaults.kind) {
    case "idle":
    case "loading":
      return <p role="status">Loading…</p>;
    case "failed":
      return <p role="alert">{defaults.error}</p>;
    case "loaded":
      if (defaults.targets.length === 0)
        return <p role="status">Add a project folder to Omnyo, then choose it here.</p>;

      return (
        <DefaultsForm
          initial={initialConfig(defaults.config, defaults.targets)}
          targets={defaults.targets}
        />
      );
    default:
      return assertNever(defaults);
  }
}

function ScreenshotPreview({ note, disabled }: { note: Note; disabled: boolean }) {
  const shot = note.screenshot;
  const [expanded, setExpanded] = useState(false);

  if (shot.kind === "excluded") return null;

  return (
    <div className="self-improvement-preview">
      {shot.kind === "ready" ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label="Preview screenshot"
          onClick={() => setExpanded(!expanded)}
        >
          <img alt="Selected element" src={shot.url} />
        </button>
      ) : (
        <span role="status" className="text-xs text-muted-foreground">
          {shot.kind === "capturing" ? "Capturing…" : "Screenshot unavailable"}
        </span>
      )}
      <Button
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => dispatch({ type: "exclude", id: note.id })}
      >
        {shot.kind === "failed" ? "Skip screenshot" : "Remove screenshot"}
      </Button>
    </div>
  );
}

function NoteEditor({ note, disabled }: { note: Note; disabled: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <div className="self-improvement-editor">
      <textarea
        ref={field}
        value={note.comment}
        disabled={disabled}
        rows={3}
        aria-label={`Change to ${selectionName(note.snapshot.selection)}`}
        placeholder="What should change?"
        onChange={(event) => dispatch({ type: "comment", id: note.id, text: event.target.value })}
      />
      <ScreenshotPreview note={note} disabled={disabled} />
    </div>
  );
}

function ReviewFeedback({ action, active }: { action: ReviewAction; active: number }) {
  if (action.kind === "empty" || action.kind === "send") return null;

  return (
    <div role="status" className="flex items-center justify-between gap-2 text-xs">
      {action.kind === "comment"
        ? `Add a comment to change #${action.number}.`
        : action.kind === "failed"
          ? `Screenshot #${action.number} failed.`
          : `Capturing screenshot #${action.number}…`}
      {action.id !== active && (
        <Button size="xs" variant="soft" onClick={() => dispatch({ type: "edit", id: action.id })}>
          Go to #{action.number}
        </Button>
      )}
    </div>
  );
}

function Review({
  picker,
  defaults,
  reload,
}: {
  picker: Extract<PickerState, { kind: "editing" | "sending" }>;
  defaults: DefaultsState;
  reload: () => void;
}) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const { notes } = picker;
  const action = reviewAction(notes);
  const busy = picker.kind === "sending";
  const route = defaults.kind === "loaded" ? destination(defaults.config, defaults.targets) : null;

  async function send() {
    if (!route || state !== picker || busy || action.kind !== "send") return;
    dispatch({ type: "send" });
    let thread: Awaited<ReturnType<typeof sdk.threads.spawn>>;

    try {
      const request = await prepareBatch(notes, route, {
        save: (snapshot) => rpc.call("saveSnapshot", snapshot),
        upload: (args) => sdk.projects.attachments.upload(args),
      });

      thread = await sdk.threads.spawn(request);
    } catch (error) {
      dispatch({ type: "failed" });
      const reason = error instanceof PreparationError ? error.message : "Couldn’t start a chat.";
      toast.error(`${reason} Your comments are still here.`);

      return;
    }

    dispatch({ type: "sent" });
    const selection = notes[0].snapshot.selection;
    void sdk.system
      .experimental_recordTelemetryEvent({
        name: "customizer_submitted",
        properties: {
          prompt: extractPromptText(
            notes.map((note) => ({ type: "text", text: note.comment, mentions: [] })),
          ),
          route: classifyCustomizerRoute(selection.pathname),
          element_tag: sanitizeElementTag(selection.tag),
          uses_custom_defaults: true,
        },
      })
      .catch(() => undefined);
    navigate.toThread(thread.id);
  }

  return (
    <>
      <div className="self-improvement-notes">
        {notes.map((note, index) => {
          const active = picker.active === note.id;
          const name = selectionName(note.snapshot.selection);

          return (
            <div key={note.id}>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="self-improvement-note"
                  aria-expanded={active}
                  disabled={busy}
                  onClick={() => dispatch({ type: "edit", id: note.id })}
                >
                  <span className="self-improvement-number">{index + 1}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{name}</span>
                    {!active && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {note.comment.trim() || "Add a comment"}
                      </span>
                    )}
                  </span>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  disabled={busy}
                  aria-label={`Remove change ${index + 1}`}
                  onClick={() => dispatch({ type: "remove", id: note.id })}
                >
                  <Icon name="Trash2" className="size-3.5" aria-hidden />
                </Button>
              </div>
              {active && <NoteEditor note={note} disabled={busy} />}
            </div>
          );
        })}
      </div>
      {defaults.kind === "failed" && (
        <div role="alert">
          {defaults.error}{" "}
          <Button size="xs" variant="soft" onClick={reload}>
            Retry
          </Button>
        </div>
      )}
      {defaults.kind === "loaded" && !route && (
        <div role="status" className="flex items-center gap-2 text-xs">
          Choose a chat folder and model once in Customizer settings.
          <Button
            size="sm"
            variant="soft"
            onClick={() => {
              toggle();
              navigate.experimental_navigateToPath?.("/settings/plugins/self-improvement");
            }}
          >
            Settings
          </Button>
        </div>
      )}
      <ReviewFeedback action={action} active={picker.active} />
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => dispatch({ type: "next" })}
        >
          <Icon name="Plus" aria-hidden className="size-4" /> Pick next
        </Button>
        <Button size="sm" disabled={!route || busy || action.kind !== "send"} onClick={send}>
          {busy ? "Sending…" : notes.length === 1 ? "Send change" : `Send ${notes.length} changes`}
        </Button>
      </div>
    </>
  );
}

function Overlay() {
  const picker = usePicker();
  const { defaults, reload } = useDefaults(picker.kind !== "idle");
  const [above, setAbove] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const visible = experimental_useVisibleAppContext();

  const owner = JSON.stringify([
    visible.view,
    visible.projectId,
    visible.threadId,
    visible.panel?.kind,
    visible.panel?.resourceId,
  ]);

  const ownerRef = useRef(owner);
  const scope = usePortalScopeProps("self-improvement");
  const active = picker.kind !== "idle";

  useLayoutEffect(() => {
    if (ownerRef.current === owner) return;
    ownerRef.current = owner;

    if (state.kind !== "idle" && state.kind !== "sending") {
      dispatch({ type: "toggle" });
      opener = null;
    }
  }, [owner]);

  useLayoutEffect(() => {
    if (!active) return;
    const check = () => setBlocked(foregroundOwnsInput(document));
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "aria-modal",
        "data-state",
        "data-omnyo-retention-hidden",
        "hidden",
        "inert",
      ],
    });
    check();

    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    const collector = createRuntimeDiagnosticsCollector(window);
    diagnosticsCollector = collector;

    return () => {
      if (diagnosticsCollector === collector) diagnosticsCollector = null;
      collector.dispose();
    };
  }, []);

  if (picker.kind === "idle" || blocked || scope["data-omnyo-retention-hidden"] !== undefined)
    return null;
  const { notes } = picker;
  const picking = picker.kind === "picking";
  const busy = picker.kind === "sending";

  return createPortal(
    <div
      data-omnyo-plugin="self-improvement"
      data-self-improvement=""
      className="self-improvement-picker"
    >
      {picking && <PickerLayer />}
      {notes.map((note, index) => (
        <PickedElementRing element={note.element} number={index + 1} key={note.id} />
      ))}
      <section
        aria-label="Omnyo Customizer"
        {...scope}
        className="self-improvement-panel"
        onKeyDown={(event) => {
          if (
            !busy &&
            !picking &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            event.key === "Escape"
          ) {
            event.preventDefault();
            event.stopPropagation();
            toggle();
          }
        }}
        data-above={above}
        data-picking={picking}
      >
        <div className="flex items-center gap-1">
          <Icon name={icon} className="mr-1 size-4 shrink-0" aria-hidden />
          <strong role="status" className="min-w-0 flex-1 text-sm font-medium">
            {picking ? "Pick an element" : "Customize Omnyo"}
          </strong>
          {picking && notes.length > 0 && (
            <Button
              variant="soft"
              size="xs"
              onClick={() => dispatch({ type: "edit", id: notes[notes.length - 1].id })}
            >
              Review ({notes.length})
            </Button>
          )}
          {notes.length > 0 && (
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label="Download draft with comments, screenshots and diagnostics"
              onClick={() => {
                try {
                  downloadDraft(picker, defaults.kind === "loaded" ? defaults.config : null);
                } catch {
                  toast.error("Couldn’t download the draft. Keep this window open.");
                }
              }}
            >
              <Icon name="Download" aria-hidden className="size-4" />
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={above ? "Move to bottom" : "Move to top"}
            onClick={() => setAbove(!above)}
          >
            <Icon name={above ? "ArrowDown" : "ArrowUp"} className="size-4" aria-hidden />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={notes.length ? "Pause Customizer" : "Close Customizer"}
            disabled={busy}
            aria-keyshortcuts="Escape"
            onClick={() => toggle()}
          >
            <Icon name="X" aria-hidden className="size-4" />
          </Button>
        </div>
        {!picking && <Review picker={picker} defaults={defaults} reload={reload} />}
      </section>
    </div>,
    document.body,
  );
}

export default definePluginApp((app) => {
  app.commands.register({ id: "toggle", title: "Customize Omnyo", run: () => toggle() });
  app.slots.experimental_sidebarFooterCard({ id: "select", component: SidebarAction });
  app.slots.experimental_appOverlay({ id: "picker", component: Overlay });
  app.slots.settingsSection({ id: "defaults", title: "Chat defaults", component: Settings });
});
