import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Inspector } from "./inspector";
import type { NotificationDemo } from "./notifications";
import {
  DEFAULTS,
  composerSample,
  workspaceExample,
  type ComposerSample,
  changedKeys,
  encodeSettings,
  decodeSettings,
  handoff,
  toastSample,
  type Settings,
} from "./settings";
import "./playground.css";

const devices = [
  { id: "desktop", label: "Desktop", icon: "AppWindow" },
  { id: "laptop", label: "1280 × 720", icon: "Laptop" },
  { id: "phone", label: "Phone", icon: "Smartphone" },
] as const;

type Device = (typeof devices)[number]["id"];

type CopyAction = "agent" | "link";

type ToastPreview = { demo: NotificationDemo; replay: number };

function designURL(
  settings: Settings,
  device: Device,
  demo: NotificationDemo,
  composer: ComposerSample,
  current: boolean,
  example: string,
) {
  const url = new URL(location.href);
  const design = encodeSettings(settings);

  if (current) url.searchParams.set("view", "current");
  else url.searchParams.delete("view");
  url.searchParams.set("design", design || "v1");

  if (composer === "inbox" && example) url.searchParams.set("case", example);
  else url.searchParams.delete("case");

  if (composer === "chat") url.searchParams.delete("composer");
  else url.searchParams.set("composer", composer);

  if (demo === "clear") url.searchParams.delete("toast");
  else url.searchParams.set("toast", demo);

  if (design || device !== (window.innerWidth < 680 ? "phone" : "desktop"))
    url.searchParams.set("device", device);
  else url.searchParams.delete("device");

  return url.href;
}

function previewSize(
  device: Device,
  bounds: { width: number; height: number },
) {
  switch (device) {
    case "laptop":
      return {
        width: 1280,
        height: 720,
        scale: Math.min(1, bounds.width / 1280, bounds.height / 720),
      };
    case "phone":
      return {
        width: Math.min(390, bounds.width),
        height: Math.min(bounds.height, 844),
        scale: 1,
      };
    case "desktop": {
      const width = Math.max(960, bounds.width);
      const scale = Math.min(bounds.width / width, bounds.height / 580);

      return { width, height: Math.floor(bounds.height / (scale || 1)), scale };
    }
  }
}

function CurrentFrame({
  current,
  width,
  height,
  scale,
}: {
  current: boolean;
  width: number;
  height: number;
  scale: number;
}) {
  const container = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const slot = container.current;

    if (!slot) return;

    // INVARIANT: Moving the live frame with appendChild would reload its document and discard the conversation.
    let frame = document.getElementById("playground-sample");

    if (!(frame instanceof HTMLIFrameElement)) {
      frame = document.createElement("iframe");
      frame.id = "playground-sample";
      frame.setAttribute("src", "./current.html");
      slot.append(frame);
    } else if (frame.parentElement !== slot) {
      slot.moveBefore(frame, null);
    }

    frame.title = current ? "Omnyo preview" : "Current app";
    frame.style.width = width + "px";
    frame.style.height = height + "px";
    frame.style.transform = "scale(" + scale + ")";
  }, [current, width, height, scale]);

  return <div ref={container} hidden={!current} />;
}

function Viewport({
  example,
  switched,
  current,
  standalone,
  device,
  composer,
  compactLayout,
  settings,
  replay,
  toast,
  glanceToggle,
  sidebarToggle,
}: {
  example: string;
  current: boolean;
  switched: boolean;
  standalone: boolean;
  device: Device;
  composer: ComposerSample;
  compactLayout: boolean;
  settings: Settings;
  replay: number;
  toast: ToastPreview;
  glanceToggle: number;
  sidebarToggle: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const scene = useRef<HTMLIFrameElement>(null);

  const design = [
    encodeSettings(settings),
    replay,
    toast.demo,
    toast.replay,
    glanceToggle,
    sidebarToggle,
    composer,
    compactLayout ? "compact" : "original",
    example,
  ].join(":");

  useEffect(() => {
    function publishDesign() {
      scene.current?.contentWindow?.postMessage(
        { type: "playground-design", design },
        "*",
      );
    }

    function ready(event: MessageEvent) {
      if (
        event.source === scene.current?.contentWindow &&
        event.data === "playground-ready"
      )
        publishDesign();
    }

    window.addEventListener("message", ready);
    publishDesign();

    return () => window.removeEventListener("message", ready);
  }, [design]);

  const [bounds, resize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const box = ref.current;

    if (!box) return;

    const observer = new ResizeObserver(([entry]) => {
      if (
        entry &&
        entry.contentRect.width >= 1 &&
        entry.contentRect.height >= 1
      )
        resize({
          width: Math.floor(entry.contentRect.width),
          height: Math.floor(entry.contentRect.height),
        });
    });

    observer.observe(box);

    return () => observer.disconnect();
  }, []);

  const { width, height, scale } = previewSize(device, bounds);

  return (
    <div className="lab-area" ref={ref}>
      {scale > 0 && width > 0 && (
        <div
          className="lab-frame"
          data-device={device}
          style={{ width: width * scale, height: height * scale }}
        >
          {(current || switched) && (
            <CurrentFrame
              current={current}
              width={width}
              height={height}
              scale={scale}
            />
          )}
          {(!current || switched) && (
            <iframe
              hidden={current}
              title={current ? "Prototype" : "Omnyo preview"}
              src={
                standalone
                  ? "?scene=1"
                  : "?story=start-here--sandbox&theme=dark&mode=preview&frame=playground"
              }
              ref={scene}
              data-design={design}
              style={{ width, height, transform: "scale(" + scale + ")" }}
            />
          )}
        </div>
      )}
    </div>
  );
}

type CopyStatus =
  | { kind: "idle" }
  | { kind: "copied"; action: CopyAction }
  | { kind: "manual"; text: string };

const revision = import.meta.env["VITE_PLAYGROUND_REVISION"];

function ConnectionStatus() {
  const [status, setStatus] = useState(
    revision || import.meta.hot ? "Connecting" : "Static build",
  );

  useEffect(() => {
    if (!revision) return;
    let timer: number;
    let active: AbortController | undefined;

    function pause() {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
    }

    async function check() {
      if (document.hidden || active) return;
      const controller = new AbortController();
      active = controller;

      try {
        const response = await fetch("./playground-revision", {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        });

        if (!response.ok) throw new Error("Preview unavailable");
        const state = await response.json();

        if (controller.signal.aborted) return;

        if (state.revision !== revision && state.status === "Live") {
          location.reload();

          return;
        }

        setStatus(state.status);
      } catch {
        if (controller.signal.aborted) return;
        setStatus("Disconnected");
      }

      active = undefined;
      timer = window.setTimeout(check, 4000);
    }

    function visibilityChanged() {
      pause();

      if (!document.hidden) void check();
    }

    document.addEventListener("visibilitychange", visibilityChanged);
    void check();

    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      pause();
    };
  }, []);

  useEffect(() => {
    const hot = import.meta.hot;

    if (!hot) return;
    const offline = () => setStatus("Disconnected");
    const timeout = window.setTimeout(offline, 5000);

    const ready = () => {
      window.clearTimeout(timeout);
      setStatus("Live");
    };

    hot.on("playground:ready", ready);
    hot.on("vite:ws:disconnect", offline);
    hot.send("playground:check");

    return () => {
      window.clearTimeout(timeout);
      hot.off("playground:ready", ready);
      hot.off("vite:ws:disconnect", offline);
    };
  }, []);

  return (
    <span
      className="lab-connection"
      role="status"
      data-state={status}
      title={
        status === "Live"
          ? "Automatically reloads after local edits"
          : status === "Updating"
            ? "Rebuilding the local preview"
            : "Live updates are unavailable"
      }
    >
      {status}
    </span>
  );
}

export function Playground({ standalone = false }: { standalone?: boolean }) {
  const [switched, setSwitched] = useState(false);

  const [current, setCurrent] = useState(
    () =>
      standalone && document.documentElement.hasAttribute("data-start-current"),
  );

  const [settings, setSettings] = useState(() =>
    decodeSettings(new URLSearchParams(location.search).get("design")),
  );

  const [toast, showToast] = useState<ToastPreview>(() => ({
    demo: toastSample(new URLSearchParams(location.search).get("toast")),
    replay: 1,
  }));

  const [device, setDevice] = useState<Device>(() => {
    const saved = new URLSearchParams(location.search).get("device");

    return (
      devices.find(({ id }) => id === saved)?.id ??
      (window.innerWidth < 680 ? "phone" : "desktop")
    );
  });

  const [example, setExample] = useState(() =>
    workspaceExample(new URLSearchParams(location.search).get("case")),
  );

  const [composer, setComposer] = useState(() =>
    (current ||
      new URLSearchParams(location.search).get("view") === "prototype") &&
    !new URLSearchParams(location.search).has("composer")
      ? "inbox"
      : composerSample(new URLSearchParams(location.search).get("composer")),
  );

  const [original, compare] = useState(false);
  const [replay, play] = useState(0);
  const [glanceToggle, setGlanceToggle] = useState(0);
  const [sidebarToggle, setSidebarToggle] = useState(0);
  const [status, notify] = useState<CopyStatus>({ kind: "idle" });
  const edited = changedKeys(settings).length > 0;

  useEffect(() => {
    if (standalone)
      history.replaceState(
        history.state,
        "",
        designURL(settings, device, toast.demo, composer, current, example),
      );
  }, [standalone, settings, device, toast.demo, composer, current, example]);

  useEffect(() => {
    if (status.kind !== "copied") return;
    const timeout = window.setTimeout(() => notify({ kind: "idle" }), 1800);

    return () => window.clearTimeout(timeout);
  }, [status]);

  function update(next: Settings) {
    compare(false);
    notify({ kind: "idle" });
    setSettings(next);
  }

  async function copy(action: CopyAction) {
    const text =
      action === "agent"
        ? handoff(settings)
        : designURL(settings, device, toast.demo, composer, current, example);

    try {
      await navigator.clipboard.writeText(text);
      notify({ kind: "copied", action });
    } catch {
      notify({ kind: "manual", text });
    }
  }

  const copied = status.kind === "copied" ? status.action : null;

  return (
    <main className="lab" data-current={current || undefined}>
      <header className="lab-top">
        <h1>
          <span className="lab-logo">
            <Icon name="SlidersHorizontal" aria-hidden />
          </span>
          Design playground
          {standalone && <ConnectionStatus />}
        </h1>
        {standalone && (
          <div className="lab-devices lab-views" role="group" aria-label="View">
            {(["Current app", "Prototype", "Studies"] as const).map((view) => (
              <Button
                key={view}
                variant="ghost"
                size="sm"
                aria-pressed={
                  current
                    ? view === "Current app"
                    : view === (composer === "inbox" ? "Prototype" : "Studies")
                }
                onClick={() => {
                  const live = view === "Current app";

                  if (view === "Prototype") setComposer("inbox");

                  if (view === "Studies" && composer === "inbox")
                    setComposer("chat");

                  if (live !== current) setSwitched(true);
                  setCurrent(live);
                  notify({ kind: "idle" });
                }}
              >
                {view}
              </Button>
            ))}
          </div>
        )}
        <div className="lab-actions" aria-live="polite">
          <Button
            variant="ghost"
            aria-label="Copy link"
            onClick={() => void copy("link")}
          >
            <Icon name={copied === "link" ? "Check" : "Link"} aria-hidden />
            <span className="lab-link-label">
              {copied === "link" ? "Copied" : "Copy link"}
            </span>
          </Button>
          {!current && (
            <Button
              onClick={() => void copy("agent")}
              aria-label="Copy for agent"
              disabled={!edited}
            >
              <Icon name={copied === "agent" ? "Check" : "Copy"} aria-hidden />
              {copied === "agent" ? "Copied" : "Copy for agent"}
            </Button>
          )}
        </div>
      </header>
      {status.kind === "manual" && (
        <div className="lab-manual">
          <label htmlFor="lab-copy">
            Clipboard unavailable. Select and copy the text.
          </label>
          <textarea
            id="lab-copy"
            autoFocus
            readOnly
            value={status.text}
            onFocus={(event) => event.target.select()}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close copy field"
            onClick={() => notify({ kind: "idle" })}
          >
            <Icon name="X" aria-hidden />
          </Button>
        </div>
      )}
      <div className="lab-body">
        <div className="lab-workspace">
          <div className="lab-bar">
            <div
              className="lab-devices"
              role="group"
              aria-label="Preview device"
            >
              {devices.map(({ id: item, label, icon }) => (
                <Button
                  variant="ghost"
                  size="sm"
                  key={item}
                  aria-label={label}
                  onClick={() => {
                    setDevice(item);
                    notify({ kind: "idle" });
                  }}
                  aria-pressed={device === item}
                >
                  <Icon name={icon} aria-hidden />
                  <span>{label}</span>
                </Button>
              ))}
            </div>
            {current ? (
              <div className="lab-actions">
                <span className="lab-source-note">
                  Local checkout · Sample data
                </span>
                {device === "phone" && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="Sidebar"
                    onClick={() =>
                      document
                        .querySelector<HTMLIFrameElement>(
                          'iframe[title="Omnyo preview"]',
                        )
                        ?.contentWindow?.postMessage("playground-sidebar", "*")
                    }
                  >
                    <Icon name="PanelLeft" aria-hidden />
                  </Button>
                )}
              </div>
            ) : (
              <div className="lab-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Original"
                  aria-pressed={original}
                  disabled={
                    !edited && (composer === "chat" || composer === "inbox")
                  }
                  onClick={() => compare(!original)}
                >
                  {original ? "Showing original" : "Original"}
                </Button>
                {device === "phone" && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="Sidebar"
                    onClick={() => setSidebarToggle((v) => v + 1)}
                  >
                    <Icon name="PanelLeft" aria-hidden />
                    <span>Sidebar</span>
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Toggle Glance"
                  disabled={composer === "empty"}
                  onClick={() => setGlanceToggle((v) => v + 1)}
                >
                  <Icon name="ListTodo" aria-hidden />
                  <span>Toggle Glance</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Replay menu"
                  onClick={() => play((v) => v + 1)}
                >
                  <Icon name="Play" aria-hidden />
                  <span>Replay menu</span>
                </Button>
              </div>
            )}
          </div>
          <Viewport
            example={example}
            switched={switched}
            current={current}
            standalone={standalone}
            device={device}
            composer={composer}
            compactLayout={!original && composer !== "chat"}
            settings={original ? DEFAULTS : settings}
            replay={replay}
            toast={toast}
            glanceToggle={glanceToggle}
            sidebarToggle={sidebarToggle}
          />
        </div>
        {!current && (
          <Inspector
            example={example}
            onExample={setExample}
            settings={settings}
            update={update}
            composer={composer}
            onComposer={(next) => {
              play(0);
              setGlanceToggle(0);
              setSidebarToggle(0);
              setComposer(next);
              setExample("");
              compare(false);
              notify({ kind: "idle" });
            }}
            sample={toast.demo}
            onToggleGlance={() => setGlanceToggle((v) => v + 1)}
            onToast={(demo) => {
              showToast((previous) => ({ demo, replay: previous.replay + 1 }));
              notify({ kind: "idle" });
            }}
          />
        )}
      </div>
    </main>
  );
}
