import { useEffect, useReducer, useRef, type ReactNode } from "react";
import {
  definePluginApp,
  experimental_useAppContext,
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { rpcContract } from "./server";
import {
  EVENT_KINDS,
  EVENT_LABELS,
  NOTIFICATION_CHANNEL,
  SOUND_IDS,
  SOUND_LABELS,
  THEME_DESCRIPTIONS,
  THEME_IDS,
  THEME_LABELS,
  THEME_SOUNDS,
  matchingTheme,
  themeSoundOptions,
  type ChimeConfig,
  type DeliveryMode,
  type EventKind,
  type SoundId,
  type ThemeId,
} from "./domain";
import { audioActivationStatus, createAudioClient, playClientSound } from "./client-audio";
import { Button } from "@omnyo/shared-ui/button";
import "./app.css";

interface ProjectOption {
  id: string;
  name: string;
}

type SaveState = { kind: "idle" } | { kind: "saving"; requestId: number; savedRev: number };

type SettingsState =
  | { kind: "loading" }
  | { kind: "load_failed"; message: string }
  | {
      kind: "ready";
      config: ChimeConfig;
      projects: ProjectOption[];
      serverAvailable: boolean;
      audioStatus: "active" | "blocked" | "unknown";
      editRev: number;
      save: SaveState;
      feedback: string;
    };

type SettingsEvent =
  | {
      type: "LOAD_SUCCEEDED";
      config: ChimeConfig;
      projects: ProjectOption[];
      serverAvailable: boolean;
    }
  | { type: "LOAD_FAILED"; message: string }
  | { type: "UPDATE_CONFIG"; updater: (current: ChimeConfig) => ChimeConfig }
  | { type: "SAVE_STARTED"; requestId: number }
  | { type: "SAVE_SUCCEEDED"; requestId: number; config: ChimeConfig }
  | { type: "SAVE_FAILED"; requestId: number; message: string }
  | { type: "SET_FEEDBACK"; feedback: string; audioStatus?: "active" | "blocked" };

function assertNever(value: never): never {
  throw new Error(`Unhandled settings state/event: ${JSON.stringify(value)}`);
}

function transitionSettings(state: SettingsState, event: SettingsEvent): SettingsState {
  switch (event.type) {
    case "LOAD_SUCCEEDED":
      return {
        kind: "ready",
        config: event.config,
        projects: event.projects,
        serverAvailable: event.serverAvailable,
        audioStatus: audioActivationStatus(),
        editRev: 0,
        save: { kind: "idle" },
        feedback: "",
      };
    case "LOAD_FAILED":
      return { kind: "load_failed", message: event.message };
    case "UPDATE_CONFIG":
      if (state.kind !== "ready") return state;

      return {
        ...state,
        config: event.updater(state.config),
        editRev: state.editRev + 1,
      };
    case "SAVE_STARTED":
      if (state.kind !== "ready" || state.save.kind === "saving") return state;

      return {
        ...state,
        save: { kind: "saving", requestId: event.requestId, savedRev: state.editRev },
        feedback: "Saving…",
      };
    case "SAVE_SUCCEEDED": {
      if (
        state.kind !== "ready" ||
        state.save.kind !== "saving" ||
        state.save.requestId !== event.requestId
      ) {
        return state;
      }

      if (state.editRev !== state.save.savedRev) {
        return {
          ...state,
          save: { kind: "idle" },
          feedback: "",
        };
      }

      return {
        ...state,
        config: event.config,
        save: { kind: "idle" },
        feedback: "Saved",
      };
    }
    case "SAVE_FAILED":
      if (
        state.kind !== "ready" ||
        state.save.kind !== "saving" ||
        state.save.requestId !== event.requestId
      ) {
        return state;
      }

      return {
        ...state,
        save: { kind: "idle" },
        feedback: event.message,
      };
    case "SET_FEEDBACK":
      if (state.kind !== "ready") return state;

      return {
        ...state,
        audioStatus: event.audioStatus ?? state.audioStatus,
        feedback: event.feedback,
      };
    default:
      return assertNever(event);
  }
}

function parseDeliveryMode(value: string): DeliveryMode | null {
  return value === "client" || value === "server" ? value : null;
}

function parseThemeId(value: string): ThemeId | null {
  return THEME_IDS.find((id) => id === value) ?? null;
}

function parseSoundId(value: string): SoundId | null {
  return SOUND_IDS.find((id) => id === value) ?? null;
}

function SelectChevron() {
  return (
    <svg className="chime-select-chevron" aria-hidden="true" viewBox="0 0 16 16">
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

function SelectShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={`chime-select${className ? ` ${className}` : ""}`}>
      {children}
      <SelectChevron />
    </span>
  );
}

function AudioClient() {
  const pluginId = experimental_usePluginId();
  const { threadId } = experimental_useAppContext();
  const client = useRef<ReturnType<typeof createAudioClient> | null>(null);

  useEffect(() => {
    const next = createAudioClient(pluginId);
    client.current = next;
    return () => {
      client.current = null;
      next.dispose();
    };
  }, [pluginId]);

  useEffect(() => {
    client.current?.setThreadId(threadId);
  }, [threadId]);

  useRealtime(NOTIFICATION_CHANNEL, (payload) => {
    void client.current?.receive(payload);
  });

  return null;
}

function Settings() {
  const pluginId = experimental_usePluginId();
  const rpc = useRpc<typeof rpcContract>();
  const [state, dispatch] = useReducer(transitionSettings, { kind: "loading" });
  const stateRef = useRef(state);
  stateRef.current = state;
  const mountedRef = useRef(true);
  const nextSaveRequestId = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    void rpc
      .call("getConfig")
      .then((result) => {
        if (!mountedRef.current) return;
        dispatch({
          type: "LOAD_SUCCEEDED",
          config: result.config,
          projects: result.projects,
          serverAvailable: result.serverPlaybackAvailable,
        });
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) return;
        dispatch({
          type: "LOAD_FAILED",
          message: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      mountedRef.current = false;
    };
  }, [rpc]);

  if (state.kind === "loading") return <p className="chime-muted">Loading settings…</p>;
  if (state.kind === "load_failed") return <p className="chime-muted">{state.message}</p>;

  const { config, projects, serverAvailable, audioStatus, save: saveState, feedback } = state;

  const updateConfig = (updater: (current: ChimeConfig) => ChimeConfig) => {
    dispatch({ type: "UPDATE_CONFIG", updater });
  };

  const patchEvent = (kind: EventKind, patch: { enabled?: boolean; sound?: SoundId }) => {
    updateConfig((current) => ({
      ...current,
      eventEnabled: {
        ...current.eventEnabled,
        ...(patch.enabled === undefined ? {} : { [kind]: patch.enabled }),
      },
      eventSounds: {
        ...current.eventSounds,
        ...(patch.sound === undefined ? {} : { [kind]: patch.sound }),
      },
    }));
  };

  const save = async () => {
    const current = stateRef.current;
    if (current.kind !== "ready" || current.save.kind === "saving") return;
    const requestId = ++nextSaveRequestId.current;
    const snapshot = current.config;
    dispatch({ type: "SAVE_STARTED", requestId });
    try {
      const result = await rpc.call("updateConfig", snapshot);
      if (!mountedRef.current) return;
      dispatch({ type: "SAVE_SUCCEEDED", requestId, config: result.config });
    } catch (error) {
      if (!mountedRef.current) return;
      dispatch({
        type: "SAVE_FAILED",
        requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const preview = async (soundId: SoundId) => {
    if (config.deliveryMode === "server") {
      try {
        const result = await rpc.call("previewServer", { soundId });
        if (!mountedRef.current) return;
        dispatch({
          type: "SET_FEEDBACK",
          feedback: result.ok ? "Played on the server" : (result.error ?? "Playback failed"),
        });
      } catch (error) {
        if (!mountedRef.current) return;
        dispatch({
          type: "SET_FEEDBACK",
          feedback: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    try {
      await playClientSound(pluginId, soundId, config.volume);
      if (!mountedRef.current) return;
      dispatch({
        type: "SET_FEEDBACK",
        audioStatus: "active",
        feedback: "Client audio enabled",
      });
    } catch {
      if (!mountedRef.current) return;
      dispatch({
        type: "SET_FEEDBACK",
        audioStatus: "blocked",
        feedback:
          "The browser blocked audio. Click this button again after interacting with the page.",
      });
    }
  };

  return (
    <div className="chime-settings">
      <section className="chime-card">
        <div>
          <h3>Playback</h3>
          <p>Short, local sounds for AI turn and attention events.</p>
        </div>
        <label className="chime-row">
          <span>Enable Chime</span>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => {
              const enabled = event.target.checked;
              updateConfig((current) => ({ ...current, enabled }));
            }}
          />
        </label>
        <label className="chime-stack">
          <span>Delivery</span>
          <SelectShell>
            <select
              value={config.deliveryMode}
              onChange={(event) => {
                const deliveryMode = parseDeliveryMode(event.target.value);
                if (deliveryMode) updateConfig((current) => ({ ...current, deliveryMode }));
              }}
            >
              <option value="client">This browser or Omnyo window</option>
              <option value="server" disabled={!serverAvailable}>
                Server audio {serverAvailable ? "(macOS)" : "(unavailable)"}
              </option>
            </select>
          </SelectShell>
        </label>
        <label className="chime-stack">
          <span>Master volume · {Math.round(config.volume * 100)}%</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={config.volume}
            onChange={(event) => {
              const volume = Number(event.target.value);
              updateConfig((current) => ({ ...current, volume }));
            }}
          />
        </label>
        <label className="chime-row">
          <span>Mute the visible thread</span>
          <input
            type="checkbox"
            checked={config.muteVisibleThread}
            onChange={(event) => {
              const muteVisibleThread = event.target.checked;
              updateConfig((current) => ({ ...current, muteVisibleThread }));
            }}
          />
        </label>
        <div className="chime-actions">
          <Button
            type="button"
            variant="outline"
            onClick={() => void preview(config.eventSounds.completed)}
          >
            Enable and test sounds
          </Button>
          <span className="chime-muted">Client audio: {audioStatus}</span>
        </div>
      </section>

      <section className="chime-card">
        <div>
          <h3>Events</h3>
          <p>Choose a coordinated theme, then fine-tune any event.</p>
        </div>
        <div className="chime-theme-row">
          <label className="chime-stack">
            <span>Sound theme</span>
            <SelectShell>
              <select
                aria-label="Sound theme"
                value={matchingTheme(config.eventSounds)}
                onChange={(event) => {
                  const themeId = parseThemeId(event.target.value);
                  if (!themeId) return;
                  updateConfig((current) => ({
                    ...current,
                    eventSounds: { ...THEME_SOUNDS[themeId] },
                  }));
                }}
              >
                {matchingTheme(config.eventSounds) === "custom" && (
                  <option value="custom">Custom</option>
                )}
                {THEME_IDS.map((themeId) => (
                  <option key={themeId} value={themeId}>
                    {THEME_LABELS[themeId]} · {THEME_DESCRIPTIONS[themeId]}
                  </option>
                ))}
              </select>
            </SelectShell>
          </label>
          <Button
            type="button"
            variant="outline"
            onClick={() => void preview(config.eventSounds.completed)}
          >
            Preview completion
          </Button>
        </div>
        <div className="chime-events">
          {EVENT_KINDS.map((kind) => (
            <div className="chime-event" key={kind}>
              <label>
                <input
                  type="checkbox"
                  checked={config.eventEnabled[kind]}
                  onChange={(event) => patchEvent(kind, { enabled: event.target.checked })}
                />
                <span>{EVENT_LABELS[kind]}</span>
              </label>
              <SelectShell className="chime-event-select">
                <select
                  aria-label={`${EVENT_LABELS[kind]} sound`}
                  value={config.eventSounds[kind]}
                  onChange={(event) => {
                    const sound = parseSoundId(event.target.value);
                    if (sound) patchEvent(kind, { sound });
                  }}
                >
                  {THEME_IDS.map((themeId) => (
                    <optgroup key={themeId} label={THEME_LABELS[themeId]}>
                      {themeSoundOptions(themeId).map((soundId) => (
                        <option key={soundId} value={soundId}>
                          {SOUND_LABELS[soundId]}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </SelectShell>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void preview(config.eventSounds[kind])}
              >
                Preview
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section className="chime-card">
        <div>
          <h3>Muted projects</h3>
          <p>New projects remain audible until muted here.</p>
        </div>
        {projects.length === 0 ? (
          <p className="chime-muted">No projects found.</p>
        ) : (
          projects.map((project) => (
            <label className="chime-row" key={project.id}>
              <span>{project.name}</span>
              <input
                type="checkbox"
                checked={config.mutedProjectIds.includes(project.id)}
                onChange={(event) => {
                  const muted = event.target.checked;
                  updateConfig((current) => ({
                    ...current,
                    mutedProjectIds: muted
                      ? [...current.mutedProjectIds, project.id]
                      : current.mutedProjectIds.filter((id) => id !== project.id),
                  }));
                }}
              />
            </label>
          ))
        )}
      </section>

      <div className="chime-savebar">
        <span className="chime-muted" role="status">
          {feedback}
        </span>
        <Button type="button" disabled={saveState.kind === "saving"} onClick={() => void save()}>
          Save settings
        </Button>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "audio-client",
    component: AudioClient,
  });
  app.slots.settingsSection({
    id: "chime-settings",
    title: "Chime settings",
    description: "Control notification sounds without sending message content or analytics.",
    component: Settings,
  });
});
