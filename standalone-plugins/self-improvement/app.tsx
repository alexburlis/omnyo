import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_ImageComposer as ImageComposer,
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
import { foregroundOwnsInput, hasActiveChildLayer } from "./overlay-ownership";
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
  editorImages,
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
  selectionSummary,
} from "./selection";
import {
  captureClickSnapshot,
  createRuntimeDiagnosticsCollector,
  type RuntimeDiagnosticsCollector,
} from "./snapshot";
import { captureScreenshot } from "./screenshot";
import {
  batchRequest,
  destination,
  PreparationError,
  prepareBatch,
  sendFailureMessage,
} from "./submission";
import "./app.css";

const icon = "self-improvement/improve";

const launchError = z.object({ code: z.string() });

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
      note: {
        id,
        element: target,
        snapshot,
        comment: "",
        screenshot: { kind: "capturing" },
        pasted: [],
      },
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

const textFields = "input, textarea, [contenteditable]:not([contenteditable='false'])";

// While a comment is open, text fields on the page stay usable. "Pick next" picks them.
function selectable(target: EventTarget | null, reviewing: boolean): target is Element {
  return (
    target instanceof Element &&
    !target.closest("[data-self-improvement], [data-sidebar-mobile-backdrop]") &&
    !(reviewing && (target.closest(textFields) || hasActiveChildLayer(document)))
  );
}

function PickerLayer({ reviewing }: { reviewing: boolean }) {
  const sdk = useSdk();
  const { threadId } = experimental_useAppContext();
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };

    const block = (event: Event) => {
      if (foregroundOwnsInput(document) || !selectable(event.target, reviewing)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.documentElement.setAttribute(
      "data-self-improvement-picking",
      reviewing ? "reviewing" : "",
    );
    document.addEventListener(
      "pointermove",
      (event) => {
        const target = document.elementFromPoint(event.clientX, event.clientY);
        setRect(selectable(target, reviewing) ? pickTarget(target).getBoundingClientRect() : null);
      },
      options,
    );
    document.addEventListener("scroll", () => setRect(null), options);

    for (const type of ["pointerdown", "mousedown", "mouseup", "dblclick", "contextmenu"])
      document.addEventListener(type, block, options);
    document.addEventListener(
      "pointerup",
      (event) => {
        if (foregroundOwnsInput(document) || !selectable(event.target, reviewing)) return;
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
        if (foregroundOwnsInput(document) || !selectable(event.target, reviewing)) return;
        block(event);

        if (event.detail === 0) pick(event.target, threadId, sdk);
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key !== "Escape" ||
          event.isComposing ||
          foregroundOwnsInput(document) ||
          (reviewing && hasActiveChildLayer(document))
        )
          return;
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
  }, [threadId, sdk, reviewing]);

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
    serviceTier: saved?.serviceTier,
  };
}

function Settings() {
  const { defaults, reload } = useDefaults(true);

  switch (defaults.kind) {
    case "idle":
    case "loading":
      return <p role="status">Loading…</p>;
    case "failed":
      return <LoadError message={defaults.error} retry={reload} />;
    case "loaded":
      if (defaults.targets.length === 0)
        return <p role="status">Add a project folder to Omnyo, then choose it here.</p>;

      return (
        <>
          {defaults.warning && <LoadError message={defaults.warning} retry={reload} />}
          <DefaultsForm
            initial={initialConfig(defaults.config, defaults.targets)}
            targets={defaults.targets}
          />
        </>
      );
    default:
      return assertNever(defaults);
  }
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
    >
      {message}
      <Button size="xs" variant="soft" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}

function NoteEditor({
  projectId,
  note,
  busy,
  config,
  onConfig,
  onSubmit,
  disabled,
  count,
}: {
  projectId?: string;
  note: Note;
  busy: boolean;
  config: Config | null;
  onConfig: (config: Config) => void;
  onSubmit: () => void;
  disabled: boolean;
  count: number;
}) {
  const { pasted, screenshot } = note;

  const images = useMemo(
    () => editorImages({ id: note.id, pasted, screenshot }),
    [note.id, pasted, screenshot],
  );

  const failed = screenshot.kind === "failed" && !pasted.length;

  return (
    <>
      {(screenshot.kind === "capturing" || failed) && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
        >
          {failed ? "Couldn’t capture this element." : "Capturing…"}
          <Button
            size="xs"
            variant="soft"
            disabled={busy}
            onClick={() => dispatch({ type: "exclude", id: note.id })}
          >
            Skip screenshot
          </Button>
        </div>
      )}
      <div className="self-improvement-editor" inert={busy || undefined}>
        <ImageComposer
          target={
            projectId && config
              ? { projectId, providerId: config.providerId, environmentId: config.environmentId }
              : undefined
          }
          value={{ text: note.comment, mentions: note.mentions ?? [], images }}
          onChange={(update) => dispatch({ type: "draft", id: note.id, update })}
          placeholder="What should change?"
          submitTitle={count === 1 ? "Send change" : `Send ${count} changes`}
          busy={busy}
          submitDisabled={disabled}
          onSubmit={onSubmit}
          controls={
            config && (
              <ProviderModelPicker
                className="min-w-32 max-w-full"
                disabled={busy}
                routing={
                  config.environmentId
                    ? { kind: "environment", environmentId: config.environmentId }
                    : undefined
                }
                value={config}
                onChange={(value) => onConfig({ ...value, environmentId: config.environmentId })}
              />
            )
          }
        />
      </div>
    </>
  );
}

function ReviewFeedback({ action, active }: { action: ReviewAction; active: number }) {
  if (action.kind === "empty" || action.kind === "send" || action.id === active) return null;

  return (
    <div role="status" className="flex items-center justify-between gap-2 text-xs">
      {action.kind === "comment"
        ? `Add a comment to change #${action.number}.`
        : action.kind === "failed"
          ? `Screenshot #${action.number} failed.`
          : `Capturing screenshot #${action.number}…`}
      <Button size="xs" variant="soft" onClick={() => dispatch({ type: "edit", id: action.id })}>
        Go to #{action.number}
      </Button>
    </div>
  );
}

function Review({
  picker,
  defaults,
  config,
  onConfig,
  reload,
}: {
  picker: Extract<PickerState, { kind: "editing" | "sending" }>;
  defaults: DefaultsState;
  config: Config | null;
  onConfig: (config: Config) => void;
  reload: () => void;
}) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const { notes } = picker;
  const action = reviewAction(notes);
  const busy = picker.kind === "sending";
  const targets = defaults.kind === "loaded" ? defaults.targets : [];
  const route = destination(config, targets);
  const target = targets.find((item) => item.id === config?.environmentId);
  const activeNote = notes.find((item) => item.id === picker.active);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const prepared = useRef<{
    notes: Note[];
    request: Awaited<ReturnType<typeof prepareBatch>>;
  } | null>(null);

  useEffect(() => {
    prepared.current = null;
    setSendError(null);
  }, [notes]);

  function changeConfig(next: Config) {
    setSendError(null);
    onConfig(next);
  }

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [picker.active]);

  if (!activeNote) throw new Error("Missing active Customizer change.");

  async function send() {
    if (!route || state !== picker || busy || action.kind !== "send") return;
    setSendError(null);
    dispatch({ type: "send" });
    let thread: Awaited<ReturnType<typeof sdk.threads.spawn>>;

    try {
      // A rejected launch can be retried with another model in the same folder.
      // Edits or a different destination require fresh snapshots and uploads.
      const prior = prepared.current;

      const request =
        prior?.notes === notes &&
        prior.request.projectId === route.target.projectId &&
        prior.request.environment.environmentId === route.target.id
          ? batchRequest(route, prior.request.input)
          : await prepareBatch(notes, route, {
              save: (snapshot) => rpc.call("saveSnapshot", snapshot),
              upload: (args) => sdk.projects.attachments.upload(args),
            });

      prepared.current = { notes, request };
      thread = await sdk.threads.spawn(request);
    } catch (error) {
      dispatch({ type: "failed" });
      setSendError(
        error instanceof PreparationError
          ? error.message
          : sendFailureMessage(launchError.safeParse(error).data?.code),
      );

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
          const { name, role, context } = selectionSummary(note.snapshot.selection);
          const title = name ?? role;

          return (
            <div key={note.id} className="self-improvement-note" data-active={active}>
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-1.5 text-left"
                aria-pressed={active}
                disabled={busy}
                ref={active ? selectedRow : undefined}
                onClick={() => dispatch({ type: "edit", id: note.id })}
              >
                <span className="self-improvement-number">{index + 1}</span>
                <span className="min-w-0">
                  <span className="flex items-baseline gap-1.5">
                    <span className="truncate font-medium">{title}</span>
                    {context && context !== title && (
                      <span className="truncate text-xs text-muted-foreground">{context}</span>
                    )}
                  </span>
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
                className="size-7 shrink-0 text-muted-foreground"
                disabled={busy}
                aria-label={`Remove change ${index + 1}`}
                onClick={() => dispatch({ type: "remove", id: note.id })}
              >
                <Icon name="Trash2" className="size-3.5" aria-hidden />
              </Button>
            </div>
          );
        })}
      </div>
      {action.kind === "comment" && action.id === picker.active && activeNote.mentions?.length ? (
        <span role="status" className="px-1 text-xs text-muted-foreground">
          Describe what should change.
        </span>
      ) : (
        <ReviewFeedback action={action} active={picker.active} />
      )}
      <NoteEditor
        projectId={target?.projectId}
        key={activeNote.id}
        note={activeNote}
        count={notes.length}
        busy={busy}
        disabled={!route || action.kind !== "send"}
        onSubmit={send}
        config={config}
        onConfig={changeConfig}
      />
      {sendError && (
        <p role="alert" className="px-1 text-xs text-destructive-text">
          {sendError}
        </p>
      )}
      {defaults.kind === "failed" && <LoadError message={defaults.error} retry={reload} />}
      {defaults.kind === "loaded" && defaults.warning && !target && (
        <LoadError message={defaults.warning} retry={reload} />
      )}
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        {defaults.kind === "loading" && <span role="status">Loading folders…</span>}
        {defaults.kind === "loaded" && !targets.length && (
          <Button size="xs" variant="soft" onClick={reload}>
            No ready folders · Retry
          </Button>
        )}
        {config && targets.length > 0 && (
          <label className="self-improvement-folder" title={target?.path ?? "Choose a chat folder"}>
            <Icon name="Folder" className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">
              {target?.path.split(/[\\/]/).filter(Boolean).at(-1) ??
                target?.name ??
                "Choose folder"}
            </span>
            <Icon name="ChevronDown" className="size-3 shrink-0" aria-hidden />
            <select
              aria-label="Chat folder"
              value={target?.id ?? ""}
              disabled={busy}
              onChange={(event) => changeConfig({ ...config, environmentId: event.target.value })}
            >
              <option disabled value="">
                Choose a chat folder
              </option>
              {targets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.path}
                  {item.name !== item.path ? ` · ${item.name}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto shrink-0"
          disabled={busy}
          onClick={() => dispatch({ type: "next" })}
        >
          <Icon name="Target" aria-hidden className="size-3.5" /> Pick next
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
  const [choice, setChoice] = useState<Config | null>(null);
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

  useEffect(() => {
    if (!picker.notes.length) setChoice(null);
  }, [picker.notes.length]);

  const config =
    choice ?? (defaults.kind === "loaded" ? (defaults.config ?? initialConfig(null, [])) : null);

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

  if (picker.kind === "idle" || scope["data-omnyo-retention-hidden"] !== undefined) return null;
  const { notes } = picker;
  const picking = picker.kind === "picking";
  const busy = picker.kind === "sending";

  return createPortal(
    <div
      data-omnyo-plugin="self-improvement"
      data-self-improvement=""
      className="self-improvement-picker"
    >
      {/* Keep the editor mounted while its portaled model picker or preview owns input. */}
      {!busy && !blocked && <PickerLayer reviewing={!picking} />}
      {!blocked &&
        notes.map((note, index) => (
          <PickedElementRing element={note.element} number={index + 1} key={note.id} />
        ))}
      <section
        aria-label="Omnyo Customizer"
        {...scope}
        className="self-improvement-panel omnyo-glass-popover"
        data-blocked={blocked}
        onKeyDown={(event) => {
          if (
            !busy &&
            !picking &&
            !blocked &&
            event.target instanceof Node &&
            event.currentTarget.contains(event.target) &&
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
        <div className="flex items-center gap-1 px-1 text-muted-foreground">
          <Icon name={icon} className="mr-1 size-4 shrink-0" aria-hidden />
          <strong role="status" className="min-w-0 flex-1 text-sm font-medium text-foreground">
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
              onClick={async () => {
                try {
                  await downloadDraft(picker, config);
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
        {!picking && (
          <Review
            picker={picker}
            defaults={defaults}
            config={config}
            onConfig={setChoice}
            reload={reload}
          />
        )}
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
