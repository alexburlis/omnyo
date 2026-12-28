import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { z } from "zod";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_ImageComposer as ImageComposer,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useAppContext,
  useRealtime,
  useRpc,
  useSdk,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Kbd } from "@omnyo/shared-ui/kbd";
import { usePortalScopeProps } from "@omnyo/shared-ui/lib/portal-scope";
import { Notice } from "@omnyo/shared-ui/notice";
import { blockingModalOwnsInput, hasActiveChildLayer } from "./overlay-ownership";
import { MAX_STORED_SNAPSHOTS, type Config, type Target, type rpcContract } from "./contract";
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
import { FolderPicker } from "./folder-picker";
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
  roleLabel,
  sanitizeElementTag,
  selectionSummary,
  walkPickParent,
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
import { pickDefaultTarget } from "./target-ranking";
import "./app.css";

const icon = "self-improvement/improve";

const launchError = z.object({ code: z.string() });

const PANEL_MARGIN_PX = 12;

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
    if (blockingModalOwnsInput(document)) return;
    opener =
      target ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }

  dispatch({ type: "toggle" });

  if (state.kind === "idle") {
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }
}

function buildConfig(
  value: {
    providerId: string;
    model: string;
    reasoningLevel: string;
    serviceTier?: string;
  },
  environmentId: string,
): Config {
  const next: Config = {
    environmentId,
    providerId: value.providerId,
    model: value.model,
    reasoningLevel: value.reasoningLevel,
  };

  if (value.serviceTier && value.serviceTier.length > 0) {
    next.serviceTier = value.serviceTier;
  }

  return next;
}

function isCompleteConfig(config: Config | null): config is Config {
  return Boolean(
    config &&
    config.environmentId.length > 0 &&
    config.providerId.length > 0 &&
    config.model.length > 0 &&
    config.reasoningLevel.length > 0,
  );
}

function configsEqual(a: Config | null, b: Config | null): boolean {
  if (a === b) return true;

  if (a === null || b === null) return false;

  return (
    a.environmentId === b.environmentId &&
    a.providerId === b.providerId &&
    a.model === b.model &&
    a.reasoningLevel === b.reasoningLevel &&
    (a.serviceTier ?? "") === (b.serviceTier ?? "")
  );
}

function resolveInitialConfig(saved: Config | null, targets: Target[]): Config {
  if (saved !== null && targets.some((target) => target.id === saved.environmentId)) {
    return saved;
  }

  const fallback = pickDefaultTarget(targets);

  return buildConfig(
    {
      providerId: saved?.providerId ?? "",
      model: saved?.model ?? "",
      reasoningLevel: saved?.reasoningLevel ?? "medium",
      serviceTier: saved?.serviceTier,
    },
    fallback?.id ?? "",
  );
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
    const existing = state.notes.find((note) => note.element === element);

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

    const selection = captureSelection(element, location.pathname, threadId);
    const snapshot = captureClickSnapshot(element, selection, diagnosticsCollector?.snapshot());
    const id = ++nextId;
    const capture = captureScreenshot(element);
    dispatch({
      type: "pick",
      note: {
        id,
        element,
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

function selectable(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    !target.closest("[data-self-improvement], [data-sidebar-mobile-backdrop]")
  );
}

interface HoverPreview {
  rect: DOMRect;
  label: string;
  size: string;
  depth: number;
}

function describeHoverElement(element: Element, rect: DOMRect, depth: number): HoverPreview {
  const tag = element.tagName.toLowerCase();
  const explicitRole = element.getAttribute("role")?.trim().split(/\s+/)[0];
  const roleWord = explicitRole ? roleLabel(explicitRole.toLowerCase()) : roleLabel(tag);

  let name =
    element.getAttribute("aria-label")?.trim() || element.getAttribute("title")?.trim() || "";

  if (
    !name &&
    element.matches(
      'button, a[href], [role="button"], [role="link"], [role="tab"], [role="menuitem"], h1, h2, h3, h4, h5, h6',
    ) &&
    !element.closest("input, textarea, select, [contenteditable], [data-private], [data-sensitive]")
  ) {
    name = element.textContent?.replace(/\s+/g, " ").trim() ?? "";
  }

  const trimmedName = name.length > 28 ? `${name.slice(0, 27)}…` : name;

  return {
    rect,
    label: trimmedName ? `${roleWord} · ${trimmedName}` : roleWord,
    size: `${Math.round(rect.width)}×${Math.round(rect.height)}`,
    depth,
  };
}

function PickerLayer() {
  const sdk = useSdk();
  const { threadId } = experimental_useAppContext();
  const [hover, setHover] = useState<HoverPreview | null>(null);
  const rawTargetRef = useRef<Element | null>(null);
  const parentDepthRef = useRef(0);
  const altHeldRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };

    const setPickingCursor = (enabled: boolean) => {
      if (enabled) {
        document.documentElement.setAttribute("data-self-improvement-picking", "");
      } else {
        document.documentElement.removeAttribute("data-self-improvement-picking");
      }
    };

    const updateHover = (raw: Element | null, depth: number) => {
      if (altHeldRef.current || !raw || !selectable(raw)) {
        setHover(null);

        return;
      }

      const target = walkPickParent(raw, depth);
      setHover(describeHoverElement(target, target.getBoundingClientRect(), depth));
    };

    const block = (event: Event) => {
      if (altHeldRef.current || blockingModalOwnsInput(document) || !selectable(event.target)) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const resetAlt = () => {
      if (!altHeldRef.current) return;
      altHeldRef.current = false;
      setPickingCursor(true);
    };

    setPickingCursor(true);
    document.addEventListener(
      "pointermove",
      (event) => {
        if (altHeldRef.current || blockingModalOwnsInput(document)) {
          setHover(null);

          return;
        }

        const raw = document.elementFromPoint(event.clientX, event.clientY);

        if (!raw || !selectable(raw)) {
          rawTargetRef.current = null;
          parentDepthRef.current = 0;
          setHover(null);

          return;
        }

        if (rawTargetRef.current !== raw) {
          rawTargetRef.current = raw;
          parentDepthRef.current = 0;
        }

        updateHover(raw, parentDepthRef.current);
      },
      options,
    );
    document.addEventListener("scroll", () => setHover(null), options);

    for (const type of ["pointerdown", "mousedown", "mouseup", "dblclick", "contextmenu"]) {
      document.addEventListener(type, block, options);
    }

    document.addEventListener(
      "pointerup",
      (event) => {
        if (altHeldRef.current || blockingModalOwnsInput(document) || !selectable(event.target)) {
          return;
        }

        block(event);

        if (event.button === 0) {
          const raw = rawTargetRef.current ?? event.target;
          const target = walkPickParent(raw, parentDepthRef.current);
          rawTargetRef.current = null;
          parentDepthRef.current = 0;
          setHover(null);
          pick(target, threadId, sdk);
        }
      },
      options,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (altHeldRef.current || blockingModalOwnsInput(document) || !selectable(event.target)) {
          return;
        }

        block(event);

        if (event.detail === 0) {
          setHover(null);
          pick(pickTarget(event.target), threadId, sdk);
        }
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (blockingModalOwnsInput(document)) return;

        if (event.key === "Alt") {
          altHeldRef.current = true;
          setPickingCursor(false);
          setHover(null);

          return;
        }

        if (event.isComposing) return;

        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          dispatch({ type: "cancel-pick" });

          return;
        }

        if (!altHeldRef.current && rawTargetRef.current) {
          if (event.key === "ArrowUp" || event.key === "[") {
            const current = walkPickParent(rawTargetRef.current, parentDepthRef.current);
            const next = walkPickParent(rawTargetRef.current, parentDepthRef.current + 1);

            if (next !== current) {
              event.preventDefault();
              event.stopImmediatePropagation();
              parentDepthRef.current += 1;
              updateHover(rawTargetRef.current, parentDepthRef.current);
            }
          } else if (event.key === "ArrowDown" || event.key === "]") {
            if (parentDepthRef.current > 0) {
              event.preventDefault();
              event.stopImmediatePropagation();
              parentDepthRef.current -= 1;
              updateHover(rawTargetRef.current, parentDepthRef.current);
            }
          }
        }
      },
      options,
    );
    document.addEventListener(
      "keyup",
      (event) => {
        if (event.key === "Alt") resetAlt();
      },
      options,
    );
    window.addEventListener("blur", resetAlt, { signal: controller.signal });

    return () => {
      controller.abort();
      setPickingCursor(false);
    };
  }, [threadId, sdk]);

  if (!hover) return null;
  const { rect, label, size, depth } = hover;
  const placeBelow = rect.top < 36;

  const tagTop = placeBelow
    ? Math.min(window.innerHeight - 28, rect.bottom + 6)
    : Math.max(8, rect.top - 26);

  const tagLeft = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 260));

  return (
    <>
      <div
        className="self-improvement-outline"
        style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      />
      <div
        aria-hidden
        className="self-improvement-hover-tag"
        style={{ left: tagLeft, top: tagTop }}
      >
        <span className="truncate font-medium">{label}</span>
        <span className="shrink-0 opacity-75">{size}</span>
        {depth > 0 ? <span className="shrink-0 opacity-85">↑{depth}</span> : null}
      </div>
    </>
  );
}

function useDefaults(active: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [defaults, dispatch] = useReducer(transitionDefaults, active, initialDefaultsState);
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);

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

  return { defaults, reload };
}

function PickedElementRing({
  element,
  number,
  highlighted,
}: {
  element: Element;
  number: number;
  highlighted: boolean;
}) {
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
      data-highlighted={highlighted ? "true" : undefined}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    >
      <span>{number}</span>
    </div>
  );
}

function SaveFeedback({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  switch (status.kind) {
    case "idle":
      return null;
    case "saving":
      return (
        <p role="status" className="text-xs text-muted-foreground">
          Saving…
        </p>
      );
    case "saved":
      return (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon
            name="CircleCheck"
            aria-hidden="true"
            className="size-3.5 text-success-foreground"
          />
          Saved
        </p>
      );
    case "failed":
      return (
        <Notice
          tone="error"
          role="status"
          actions={
            <Button type="button" size="xs" variant="soft" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {status.message}
        </Notice>
      );
    default:
      return assertNever(status);
  }
}

function DefaultsForm({
  initial,
  savedConfig,
  targets,
}: {
  initial: Config;
  savedConfig: Config | null;
  targets: Target[];
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [form, dispatch] = useReducer(transitionForm, initial, initialFormState);

  const [hasSaved, setHasSaved] = useState(
    savedConfig !== null && configsEqual(initial, savedConfig),
  );

  const mountedRef = useRef(true);
  const nextRequestId = useRef(0);
  const lastSubmittedRef = useRef<Config | null>(savedConfig);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persist = useCallback(
    async (config: Config) => {
      if (!isCompleteConfig(config)) return;
      const requestId = nextRequestId.current + 1;
      nextRequestId.current = requestId;
      lastSubmittedRef.current = config;

      await submitDefaultsForm(
        (next) => rpc.call("save", next),
        config,
        requestId,
        () => mountedRef.current,
        (event) => {
          if (event.type === "SAVE_OK" && event.requestId === requestId) {
            setHasSaved(true);
          }

          dispatch(event);
        },
      );
    },
    [rpc],
  );

  const handleEdit = useCallback(
    (next: Config, autoSave: boolean) => {
      if (configsEqual(next, form.config)) return;
      dispatch({ type: "EDIT", config: next });

      if (
        autoSave &&
        hasSaved &&
        isCompleteConfig(next) &&
        !configsEqual(next, lastSubmittedRef.current)
      ) {
        void persist(next);
      }
    },
    [form.config, hasSaved, persist],
  );

  return (
    <form
      className="flex max-w-xl flex-col gap-5"
      onSubmit={async (event) => {
        event.preventDefault();

        if (form.status.kind === "saving" || !isCompleteConfig(form.config)) return;
        await persist(form.config);
      }}
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        Customizer sends all your comments to one new chat in this folder with this model.
      </p>
      <div className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-foreground">Chat folder</span>
        <FolderPicker
          variant="field"
          targets={targets}
          value={form.config.environmentId}
          onChange={(environmentId) => handleEdit(buildConfig(form.config, environmentId), true)}
        />
        <span className="text-xs text-muted-foreground">
          In a folder that is not Omnyo&rsquo;s source, the chat is asked to make the change with
          settings, a theme or a plugin.
        </span>
      </div>
      <div className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium text-foreground">Default model</span>
        <ProviderModelPicker
          routing={
            form.config.environmentId
              ? { kind: "environment", environmentId: form.config.environmentId }
              : undefined
          }
          value={form.config}
          onChange={(value) => handleEdit(buildConfig(value, form.config.environmentId), true)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        {!hasSaved ? (
          <Button
            type="submit"
            className="w-fit"
            disabled={form.status.kind === "saving" || !isCompleteConfig(form.config)}
          >
            {form.status.kind === "saving" ? "Saving…" : "Save defaults"}
          </Button>
        ) : null}
        <SaveFeedback
          status={form.status}
          onRetry={() => {
            void persist(form.config);
          }}
        />
      </div>
    </form>
  );
}

function Settings() {
  const { defaults, reload } = useDefaults(true);

  switch (defaults.kind) {
    case "idle":
    case "loading":
      return (
        <p role="status" className="text-sm text-muted-foreground">
          Loading…
        </p>
      );
    case "failed":
      return <LoadError message={defaults.error} retry={reload} />;
    case "loaded":
      if (defaults.targets.length === 0) {
        return (
          <p role="status" className="text-sm text-muted-foreground">
            Add a project folder to Omnyo, then choose it here.
          </p>
        );
      }

      return (
        <div className="flex flex-col gap-4">
          {defaults.warning && <LoadError message={defaults.warning} retry={reload} />}
          <DefaultsForm
            initial={resolveInitialConfig(defaults.config, defaults.targets)}
            savedConfig={defaults.config}
            targets={defaults.targets}
          />
        </div>
      );
    default:
      return assertNever(defaults);
  }
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Notice
      tone="error"
      role="alert"
      actions={
        <Button size="xs" variant="soft" onClick={retry}>
          Retry
        </Button>
      }
    >
      {message}
    </Notice>
  );
}

function NoteEditor({
  projectId,
  note,
  busy,
  config,
  onSubmit,
  disabled,
  count,
}: {
  projectId?: string;
  note: Note;
  busy: boolean;
  config: Config | null;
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
      {screenshot.kind === "capturing" ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
        >
          Capturing preview…
          <Button
            size="xs"
            variant="soft"
            disabled={busy}
            onClick={() => dispatch({ type: "exclude", id: note.id })}
          >
            Skip
          </Button>
        </div>
      ) : failed ? (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          DOM snapshot captured · Paste an image if helpful
        </p>
      ) : null}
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
        />
      </div>
    </>
  );
}

function ReviewFeedback({ action, active }: { action: ReviewAction; active: number }) {
  if (action.kind === "empty" || action.kind === "send" || action.id === active) return null;

  return (
    <div role="status" className="flex items-center justify-between gap-2 px-1 text-xs">
      {action.kind === "comment"
        ? `Add a comment to change #${action.number}.`
        : `Capturing preview #${action.number}…`}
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
  onHoverNote,
}: {
  picker: Extract<PickerState, { kind: "editing" | "sending" }>;
  defaults: DefaultsState;
  config: Config | null;
  onConfig: (config: Config) => void;
  reload: () => void;
  onHoverNote: (id: number | null) => void;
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
  const [savingDefault, setSavingDefault] = useState(false);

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

  const savedConfig = defaults.kind === "loaded" ? defaults.config : null;

  const canSetDefault =
    !busy &&
    !savingDefault &&
    isCompleteConfig(config) &&
    targets.some((item) => item.id === config.environmentId) &&
    !configsEqual(config, savedConfig);

  async function saveAsDefault() {
    if (!config || !canSetDefault) return;
    setSavingDefault(true);

    try {
      await rpc.call("save", config);
      toast.success("Customizer defaults updated.");
      reload();
    } catch {
      toast.error("Couldn’t save defaults. Try again.");
    } finally {
      setSavingDefault(false);
    }
  }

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
          const otherRoute = note.snapshot.selection.pathname !== location.pathname;

          return (
            <div
              key={note.id}
              className="self-improvement-note"
              data-active={active}
              onPointerEnter={() => onHoverNote(note.id)}
              onPointerLeave={() => onHoverNote(null)}
              onFocus={() => onHoverNote(note.id)}
              onBlur={() => onHoverNote(null)}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-1.5 text-left"
                aria-pressed={active}
                disabled={busy}
                ref={active ? selectedRow : undefined}
                onClick={() => dispatch({ type: "edit", id: note.id })}
              >
                <span className="self-improvement-number">{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate font-medium">{title}</span>
                    {context && context !== title && (
                      <span className="truncate text-xs text-muted-foreground">{context}</span>
                    )}
                    {otherRoute ? (
                      <Badge
                        variant="outline"
                        size="sm"
                        className="shrink-0 text-subtle-foreground"
                      >
                        {note.snapshot.selection.pathname}
                      </Badge>
                    ) : null}
                  </span>
                  {!active && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {note.comment.trim() ||
                        (notes.length > 1 ? "Reference only" : "Add a comment")}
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
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border pt-2">
        {defaults.kind === "loading" && (
          <span role="status" className="px-1 text-xs text-muted-foreground">
            Loading folders…
          </span>
        )}
        {defaults.kind === "loaded" && !targets.length && (
          <Button size="xs" variant="soft" onClick={reload}>
            No ready folders · Retry
          </Button>
        )}
        {config && targets.length > 0 && (
          <FolderPicker
            variant="compact"
            targets={targets}
            value={target?.id ?? ""}
            disabled={busy}
            onChange={(environmentId) => changeConfig(buildConfig(config, environmentId))}
          />
        )}
        {config && (
          <ProviderModelPicker
            className="min-w-0 max-w-full"
            disabled={busy}
            routing={
              config.environmentId
                ? { kind: "environment", environmentId: config.environmentId }
                : undefined
            }
            value={config}
            onChange={(value) => changeConfig(buildConfig(value, config.environmentId))}
          />
        )}
        {canSetDefault ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => {
              void saveAsDefault();
            }}
          >
            Set default
          </Button>
        ) : null}
      </div>
    </>
  );
}

interface PanelPosition {
  x: number;
  y: number;
}

function clampPanelPosition(position: PanelPosition, panel: HTMLElement | null): PanelPosition {
  const width = panel?.offsetWidth || 360;
  const height = panel?.offsetHeight || 160;
  const maxX = Math.max(PANEL_MARGIN_PX, window.innerWidth - width - PANEL_MARGIN_PX);
  const maxY = Math.max(PANEL_MARGIN_PX, window.innerHeight - height - PANEL_MARGIN_PX);

  return {
    x: Math.min(Math.max(PANEL_MARGIN_PX, position.x), maxX),
    y: Math.min(Math.max(PANEL_MARGIN_PX, position.y), maxY),
  };
}

function Overlay() {
  const picker = usePicker();
  const active = picker.kind !== "idle";
  const { defaults, reload } = useDefaults(active);
  const [blocked, setBlocked] = useState(false);
  const [choice, setChoice] = useState<Config | null>(null);
  const [hoveredNoteId, setHoveredNoteId] = useState<number | null>(null);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null);
  const scope = usePortalScopeProps("self-improvement");

  useRealtime("config-changed", () => {
    if (active) reload();
  });

  useEffect(() => {
    if (!picker.notes.length) {
      setChoice(null);
      setHoveredNoteId(null);
    }
  }, [picker.notes.length]);

  const config =
    choice ??
    (defaults.kind === "loaded" ? resolveInitialConfig(defaults.config, defaults.targets) : null);

  useLayoutEffect(() => {
    if (!active) return;
    const check = () => setBlocked(blockingModalOwnsInput(document));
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
    if (!position) return;

    const clamp = () => {
      setPosition((current) => (current ? clampPanelPosition(current, panelRef.current) : null));
    };

    window.addEventListener("resize", clamp);

    return () => window.removeEventListener("resize", clamp);
  }, [position]);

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

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;

    if (
      event.target instanceof Element &&
      event.target.closest("button, a, input, select, textarea, [role='button']")
    ) {
      return;
    }

    const panel = panelRef.current;

    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onHeaderPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) return;
    setPosition(
      clampPanelPosition(
        { x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY },
        panelRef.current,
      ),
    );
  };

  const endHeaderDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;

    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const panelStyle = position
    ? { left: position.x, top: position.y, right: "auto", bottom: "auto" }
    : undefined;

  return createPortal(
    <div
      data-omnyo-plugin="self-improvement"
      data-self-improvement=""
      className="self-improvement-picker"
    >
      {picking && !busy && !blocked && <PickerLayer />}
      {!blocked &&
        notes.map((note, index) => (
          <PickedElementRing
            element={note.element}
            number={index + 1}
            highlighted={hoveredNoteId === note.id}
            key={note.id}
          />
        ))}
      <section
        ref={panelRef}
        aria-label="Omnyo Customizer"
        {...scope}
        className="self-improvement-panel omnyo-glass-popover"
        style={panelStyle}
        data-blocked={blocked}
        onKeyDown={(event) => {
          if (
            !busy &&
            !picking &&
            !blocked &&
            !hasActiveChildLayer(document) &&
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
        data-picking={picking}
      >
        <div
          className="self-improvement-header flex items-center gap-1 px-1 text-muted-foreground"
          title="Drag to move · Double-click to reset position"
          onPointerDown={onHeaderPointerDown}
          onPointerMove={onHeaderPointerMove}
          onPointerUp={endHeaderDrag}
          onPointerCancel={endHeaderDrag}
          onDoubleClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button, a, input, select, textarea, [role='button']")
            ) {
              return;
            }

            setPosition(null);
          }}
        >
          <Icon
            name="DragDropHorizontal"
            className="size-3.5 shrink-0 text-subtle-foreground"
            aria-hidden
          />
          <Icon name={icon} className="mr-0.5 size-4 shrink-0" aria-hidden />
          <strong
            role="status"
            className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          >
            {picking
              ? notes.length > 0
                ? "Pick another element"
                : "Pick an element"
              : "Customize Omnyo"}
          </strong>
          {picking ? (
            <span className="hidden items-center gap-1 px-1 text-xs whitespace-nowrap text-muted-foreground md:inline-flex">
              <Kbd variant="soft">↑↓</Kbd> parent · <Kbd variant="soft">⌥</Kbd> interact
            </span>
          ) : notes.length > 1 ? (
            <Badge variant="secondary" size="sm" className="shrink-0">
              {notes.length}
            </Badge>
          ) : null}
          {picking && notes.length > 0 ? (
            <Button
              variant="soft"
              size="xs"
              className="shrink-0"
              onClick={() => dispatch({ type: "cancel-pick" })}
            >
              Done ({notes.length})
            </Button>
          ) : null}
          {!picking ? (
            <Button
              variant="soft"
              size="xs"
              className="shrink-0"
              disabled={busy}
              onClick={() => dispatch({ type: "next" })}
            >
              <Icon name="Target" aria-hidden className="size-3.5" /> Pick
            </Button>
          ) : null}
          {!picking && notes.length > 0 ? (
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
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
          ) : null}
          {!picking && notes.length > 1 ? (
            <Button
              size="icon"
              variant="ghost"
              className="size-7 shrink-0"
              aria-label="Clear all changes"
              disabled={busy}
              onClick={() => dispatch({ type: "clear" })}
            >
              <Icon name="Trash2" aria-hidden className="size-4" />
            </Button>
          ) : null}
          <Button
            size="icon"
            variant="ghost"
            className="size-7 shrink-0"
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
            onHoverNote={setHoveredNoteId}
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
