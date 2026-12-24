import { Switch, SwitchIndicator } from "@omnyo/shared-ui/switch";
import { LOCAL_OWNER } from "../access-contract";
import { useCanvasViewer } from "./access-data";
import { useEffect, useId, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_usePluginId,
  experimental_useAppNavigate,
  useComposer,
  useRpc,
  type ComposerPlusMenuItem,
  type PluginComposerApi,
} from "@omnyo/plugin-sdk/app";
import { type CanvasRpcContract } from "../contract";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useCanvasState, type CanvasState } from "./thread-data";
import { addModeMention, hasModeMention, removeModeMention } from "./mode-mention";
import { panelAction } from "./thread-panel-action";

const captions: Record<CanvasState, string> = {
  loading: "Loading…",
  failed: "Canvas could not load. Click to try again.",
  off: "The agent turns it on when a board helps",
  pending: "Starts with your next message",
  on: "On. Turning it off keeps the board.",
};

function CanvasSwitch({
  state,
  error,
  onClick,
}: {
  state: CanvasState;
  error: string | null;
  onClick(): void;
}) {
  const caption = useId();
  const checked = state === "on" || state === "pending";
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    button.current?.focus();
  }, []);

  return (
    <div className="p-1">
      <Switch asChild checked={checked}>
        <button
          ref={button}
          type="button"
          className="cnv-mode-row"
          aria-label="Canvas"
          aria-describedby={caption}
          data-state={error === null ? state : "error"}
          disabled={state === "loading"}
          onClick={onClick}
        >
          <Icon name="GridView" className="w-3.5 h-3.5 flex-none" aria-hidden />
          <span className="flex flex-1 flex-col min-w-0">
            <span className="text-sm">Canvas</span>
            <span id={caption} className="cnv-switch-caption">
              {error ?? captions[state]}
            </span>
          </span>
          <SwitchIndicator checked={checked} />
        </button>
      </Switch>
    </div>
  );
}

function NewChatSwitch({ composer }: { composer: PluginComposerApi }) {
  const pluginId = experimental_usePluginId();
  const on = hasModeMention(composer.draft.mentions, pluginId);

  function toggle() {
    if (on) removeModeMention(composer, pluginId);
    else addModeMention(composer, pluginId);
    composer.experimental_closePopup();
  }

  return <CanvasSwitch state={on ? "pending" : "off"} error={null} onClick={toggle} />;
}

type DisableState = { kind: "idle"; error: string | null } | { kind: "disabling" };

function ChatSwitch({ composer, threadId }: { composer: PluginComposerApi; threadId: string }) {
  const pluginId = experimental_usePluginId();
  const rpc = useRpc<CanvasRpcContract>();
  const navigate = experimental_useAppNavigate();
  const compact = useIsCompactViewport();
  const { state, refresh, accept } = useCanvasState(threadId, composer);
  const [disableState, setDisableState] = useState<DisableState>({ kind: "idle", error: null });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  function toggle() {
    if (disableState.kind === "disabling") return;
    setDisableState({ kind: "idle", error: null });

    if (state === "failed") {
      refresh();

      return;
    }

    if (state === "off") {
      addModeMention(composer, pluginId);
      composer.experimental_closePopup();

      if (!compact) navigate.openThreadPanel(panelAction);

      return;
    }

    if (state === "pending") {
      removeModeMention(composer, pluginId);
      composer.experimental_closePopup();

      return;
    }

    if (state !== "on") return;

    setDisableState({ kind: "disabling" });
    accept({ canvas: false, unseen: false, startedBy: null, movedTo: null });
    removeModeMention(composer, pluginId);
    rpc.call("mode.off", { threadId }).then(
      (mode) => {
        if (!mountedRef.current) return;
        setDisableState({ kind: "idle", error: null });
        accept(mode);
        composer.experimental_closePopup();
      },
      () => {
        if (!mountedRef.current) return;
        setDisableState({ kind: "idle", error: "Canvas could not turn off. Try again." });
        refresh();
      },
    );
  }

  return (
    <CanvasSwitch
      state={state}
      error={disableState.kind === "idle" ? disableState.error : null}
      onClick={toggle}
    />
  );
}

export function CanvasModeMenu() {
  const viewer = useCanvasViewer();
  const composer = useComposer();
  const scope = composer.scope;

  if (viewer === null) return null;

  if (viewer.userId !== LOCAL_OWNER)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        Only the workspace owner can use Canvas in chats for now.
      </p>
    );

  if (scope.kind === "new-thread") return <NewChatSwitch composer={composer} />;

  if (scope.kind === "thread") return <ChatSwitch composer={composer} threadId={scope.threadId} />;

  return null;
}

export const modePopup = { id: "mode", label: "Canvas", component: CanvasModeMenu } as const;

export const modeMenuItem: ComposerPlusMenuItem = {
  id: "mode",
  label: "Canvas",
  icon: "GridView",
  description: "Turn Canvas on or off for this chat",
  run({ composer }) {
    if (!composer.experimental_openPopup(modePopup.id))
      throw new Error("Canvas could not open in this composer.");
  },
};
