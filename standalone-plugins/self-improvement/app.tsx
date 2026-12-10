import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_ProviderModelPicker as ProviderModelPicker,
  type ExperimentalSidebarFooterDisclosureController,
  type ExperimentalSidebarFooterDisclosureProps,
  experimental_useAppContext,
  experimental_useAppNavigate,
  useRpc,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import {
  configSchema,
  type Config,
  type SavedSnapshotRef,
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
  blurDialogFocus,
  draftSessionAfterClose,
  idlePickerState,
  initialPickerState,
  isInstantDialogClose,
  shouldPreventCloseAutoFocus,
  shouldUnmountDialog,
  type Draft,
  type PickerState,
  type Picking,
} from "./picker-state";
import {
  captureSelection,
  classifyCustomizerRoute,
  extractPromptText,
  pickTarget,
  sanitizeElementTag,
  selectionSummary,
  withSelectionContext,
  type Selection,
} from "./selection";
import {
  captureClickSnapshot,
  createRuntimeDiagnosticsCollector,
  type RuntimeDiagnosticsCollector,
} from "./snapshot";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import "./app.css";

const icon = "self-improvement/improve";

/** `getPluginConfigurationRoutePath({ pluginId: "self-improvement" })`, where Chat defaults lives. */
const settingsPath = "/settings/plugins/self-improvement";

const blockedEvents = ["pointerdown", "mousedown", "mouseup", "dblclick", "contextmenu"];

const gestureEvents = [...blockedEvents, "pointerup", "click"];

let state: PickerState = initialPickerState();

let picks = 0;

let session = crypto.randomUUID();

let footer: ExperimentalSidebarFooterDisclosureController | null = null;

let diagnosticsCollector: RuntimeDiagnosticsCollector | null = null;

const listeners = new Set<() => void>();

function publish(next: PickerState) {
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

function stopPicking() {
  footer?.close();

  if (state.kind === "picking") publish(idlePickerState());
}

function pickAgain() {
  publish(idlePickerState());
  footer?.open();
}

function closeDraft() {
  session = draftSessionAfterClose(session, "dismiss", () => crypto.randomUUID());
  publish(idlePickerState());
}

function closeDraftForSend() {
  blurDialogFocus(document);
  session = draftSessionAfterClose(session, "send", () => crypto.randomUUID());
  publish(idlePickerState(true));
}

function swallowGesture() {
  const controller = new AbortController();

  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  for (const type of gestureEvents)
    document.addEventListener(type, swallow, { capture: true, signal: controller.signal });
  window.setTimeout(() => controller.abort(), 500);
}

function pick(element: Element, threadId: string | null, sdk: ReturnType<typeof useSdk>) {
  try {
    const target = pickTarget(element);
    const selection = captureSelection(target, location.pathname, threadId);
    const snapshot = captureClickSnapshot(target, selection, diagnosticsCollector?.snapshot());
    picks += 1;
    publish({ kind: "draft", selection, snapshot, element: target, pick: picks, session });
    footer?.close();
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

function disclosureTrigger(hint: HTMLElement): Element | null {
  for (let region = hint.parentElement; region; region = region.parentElement) {
    if (!region.id) continue;
    const trigger = document.querySelector(`[aria-controls="${CSS.escape(region.id)}"]`);

    if (trigger) return trigger;
  }

  return null;
}

function passesThrough(target: EventTarget | null, picking: Picking): boolean {
  return (
    target instanceof Element &&
    (target.closest("[data-self-improvement], [data-sidebar-mobile-backdrop]") !== null ||
      target.contains(picking.hint) ||
      (picking.trigger?.contains(target) ?? false))
  );
}

function HintContent({ onStop }: { onStop: () => void }) {
  return (
    <>
      <Icon name={icon} className="size-4 shrink-0 text-primary" aria-hidden />
      <span role="status" className="min-w-0 flex-1">
        Click what you want to change
      </span>
      <Button variant="ghost" size="sm" aria-keyshortcuts="Escape" onClick={onStop}>
        Stop
      </Button>
    </>
  );
}

function PickHint({ dismiss }: ExperimentalSidebarFooterDisclosureProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const hint = ref.current;

    if (!hint) return;
    publish({ kind: "picking", hint, trigger: disclosureTrigger(hint) });

    return () => {
      if (state.kind === "picking" && state.hint === hint) publish(idlePickerState());
    };
  }, []);

  return (
    <div
      ref={ref}
      data-self-improvement=""
      className="flex items-center gap-2.5 py-1 pr-1 pl-2.5 text-sm text-foreground"
    >
      <HintContent onStop={dismiss} />
    </div>
  );
}

function PickerLayer({ picking }: { picking: Picking }) {
  const sdk = useSdk();
  const context = experimental_useAppContext();
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [hintVisible, setHintVisible] = useState(true);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) =>
      setHintVisible(entry?.isIntersecting ?? false),
    );

    observer.observe(picking.hint);

    return () => observer.disconnect();
  }, [picking.hint]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let hovered: Element | null = null;

    const highlight = (target: Element | null) => {
      hovered = target;
      setRect(target?.isConnected ? target.getBoundingClientRect() : null);
    };

    const block = (event: Event) => {
      if (passesThrough(event.target, picking)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.documentElement.toggleAttribute("data-self-improvement-picking", true);
    document.addEventListener(
      "pointermove",
      (event) => {
        const target = document.elementFromPoint(event.clientX, event.clientY);
        highlight(target && !passesThrough(target, picking) ? pickTarget(target) : null);
      },
      options,
    );
    document.addEventListener("scroll", () => highlight(hovered), options);

    for (const type of blockedEvents) document.addEventListener(type, block, options);
    document.addEventListener(
      "pointerup",
      (event) => {
        if (passesThrough(event.target, picking) || !(event.target instanceof Element)) return;
        block(event);

        if (event.button !== 0) return;
        swallowGesture();
        pick(event.target, context.threadId, sdk);
      },
      options,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (passesThrough(event.target, picking) || !(event.target instanceof Element)) return;
        block(event);

        if (event.detail === 0) pick(event.target, context.threadId, sdk);
      },
      options,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stopPicking();
      },
      options,
    );

    return () => {
      controller.abort();
      document.documentElement.removeAttribute("data-self-improvement-picking");
    };
  }, [picking, context.threadId, sdk]);

  return (
    <div data-self-improvement="" className="self-improvement-picker">
      {rect && (
        <div
          className="self-improvement-outline"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      )}
      {!hintVisible && (
        <div className="self-improvement-floating-hint flex items-center gap-2.5 rounded-lg border border-border bg-popover py-1 pr-1 pl-2.5 text-sm text-popover-foreground shadow-md">
          <HintContent onStop={stopPicking} />
        </div>
      )}
    </div>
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

type SelectionLayout = "footer" | "dock";

function ComposerNotice({
  message,
  tone,
  action,
}: {
  message: string;
  tone: "muted" | "destructive";
  action: { label: string; run: () => void } | null;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 text-sm">
      <p
        role={tone === "destructive" ? "alert" : "status"}
        className={tone === "destructive" ? "text-destructive-text" : "text-muted-foreground"}
      >
        {message}
      </p>
      {action && (
        <Button size="xs" variant="soft" className="shrink-0" onClick={action.run}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

function DraftComposer({
  draft,
  defaults,
  reload,
  selectionLayout,
}: {
  draft: Draft;
  defaults: DefaultsState;
  reload: () => void;
  selectionLayout: SelectionLayout;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const navigateToPath = experimental_useAppNavigate().experimental_navigateToPath;

  switch (defaults.kind) {
    case "idle":
    case "loading":
      return (
        <div
          role="status"
          aria-label="Loading"
          className={`border border-border bg-surface-recessed rounded-2xl ${selectionLayout === "dock" ? "h-[120px]" : "h-[132px]"}`}
        />
      );
    case "failed":
      return (
        <ComposerNotice
          tone="destructive"
          message="Couldn’t load your Customizer defaults."
          action={{ label: "Try again", run: reload }}
        />
      );
    case "loaded": {
      const { config, targets } = defaults;
      const target = targets.find((candidate) => candidate.id === config?.environmentId);

      if (config !== null && !target)
        return (
          <ComposerNotice
            tone="muted"
            message="Choose an available folder for Customizer chats."
            action={
              navigateToPath
                ? {
                    label: "Open settings",
                    run: () => {
                      closeDraft();
                      navigateToPath(settingsPath);
                    },
                  }
                : null
            }
          />
        );

      return (
        <NewThreadComposer
          draftKey={`improve-${draft.session}`}
          layout="document"
          experimental_selectionLayout={selectionLayout}
          defaultProjectId={target?.projectId}
          defaultEnvironment={target ? { type: "reuse", environmentId: target.id } : undefined}
          defaultProviderId={config?.providerId}
          defaultModel={config?.model}
          defaultReasoningLevel={config?.reasoningLevel}
          defaultServiceTier={config ? "default" : undefined}
          placeholder="What should change?"
          focusRequest={draft.pick}
          experimental_pendingChat={{
            onOpen: closeDraftForSend,
            spawn: async (request) => {
              const prompt = extractPromptText(request.input);
              let snapshotRef: SavedSnapshotRef | null = null;

              try {
                snapshotRef = await rpc.call("saveSnapshot", draft.snapshot);
              } catch {
                toast.warning(
                  "Could not save click-time UI snapshot; starting chat with basic context.",
                );
              }

              const result = await sdk.threads.spawn({
                ...request,
                input: withSelectionContext(request.input, draft.selection, snapshotRef),
              });

              if (prompt.length > 0) {
                void sdk.system
                  .experimental_recordTelemetryEvent({
                    name: "customizer_submitted",
                    properties: {
                      prompt,
                      route: classifyCustomizerRoute(draft.selection.pathname),
                      element_tag: sanitizeElementTag(draft.selection.tag),
                      uses_custom_defaults: config !== null,
                    },
                  })
                  .catch(() => undefined);
              }

              return result;
            },
            onError: () => {
              toast.error("Could not start the chat. Try again.");
            },
          }}
        />
      );
    }

    default:
      return assertNever(defaults);
  }
}

function SelectionRow({ selection }: { selection: Selection }) {
  const summary = selectionSummary(selection);

  return (
    <Card
      variant="recessed"
      title={`<${selection.tag}> · ${selection.rect.width}×${selection.rect.height}`}
      className="flex min-w-0 items-center gap-2 py-1 pr-1 pl-3 text-sm"
    >
      <Icon name={icon} className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      {summary.name === null ? (
        <span className="min-w-0 truncate text-foreground">{summary.role}</span>
      ) : (
        <>
          <span className="shrink-0 text-xs text-muted-foreground">{summary.role}</span>
          <span className="min-w-0 truncate text-foreground">{summary.name}</span>
        </>
      )}
      {summary.context !== null && (
        <span className="min-w-0 shrink-[100] truncate text-muted-foreground">
          in {summary.context}
        </span>
      )}
      <Button size="xs" variant="soft" className="ml-auto shrink-0" onClick={pickAgain}>
        Pick again
      </Button>
    </Card>
  );
}

/** Keeps the picked element outlined above the dialog scrim (z 48) and below the dialog (z 50). */
function PickedElementRing({ element }: { element: Element }) {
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

  return createPortal(
    <div
      aria-hidden
      className="self-improvement-picked-ring"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    />,
    document.body,
  );
}

function ImproveDialog({
  draft,
  defaults,
  reload,
  instantClose,
}: {
  draft: Draft | null;
  defaults: DefaultsState;
  reload: () => void;
  instantClose: boolean;
}) {
  const isCompact = useIsCompactViewport();

  if (shouldUnmountDialog(draft, instantClose)) return null;

  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open && state.kind === "draft") closeDraft();
      }}
    >
      <DialogContent
        data-self-improvement-dialog=""
        overlayClassName="z-[48]"
        className={isCompact ? "gap-3" : "top-[16%] max-w-[620px] translate-y-0 gap-3 p-4"}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (shouldPreventCloseAutoFocus(state)) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">Change this part of Omnyo</DialogTitle>
          <DialogDescription>Sending starts a new chat that makes this change.</DialogDescription>
        </DialogHeader>
        {draft && (
          <>
            <SelectionRow selection={draft.selection} />
            <DraftComposer
              draft={draft}
              defaults={defaults}
              reload={reload}
              selectionLayout={isCompact ? "footer" : "dock"}
            />
          </>
        )}
      </DialogContent>
      {draft && !isCompact && <PickedElementRing element={draft.element} />}
    </Dialog>
  );
}

function Overlay() {
  const picker = usePicker();
  const { defaults, reload } = useDefaults(picker.kind !== "idle");

  useEffect(() => {
    const collector = createRuntimeDiagnosticsCollector(window);
    diagnosticsCollector = collector;

    return () => {
      if (diagnosticsCollector === collector) diagnosticsCollector = null;
      collector.dispose();
    };
  }, []);

  return (
    <>
      {picker.kind === "picking" && <PickerLayer picking={picker} />}
      <ImproveDialog
        draft={picker.kind === "draft" ? picker : null}
        defaults={defaults}
        reload={reload}
        instantClose={isInstantDialogClose(picker)}
      />
    </>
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
        When you pick part of Omnyo with the Customizer, the New chat dialog it opens starts in this
        folder with this model. Until you save, the dialog uses the composer&rsquo;s usual project
        and model.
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

export default definePluginApp((app) => {
  footer = app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "select",
    label: "Omnyo Customizer: pick what to change",
    icon,
    component: PickHint,
  });
  app.slots.experimental_appOverlay({ id: "picker", component: Overlay });
  app.slots.settingsSection({ id: "defaults", title: "Chat defaults", component: Settings });
});
