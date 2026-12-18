import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { useBrowserDimmingModal } from "../../hooks/useBrowserDimmingModal";
import { usePersistentOverlayFocus } from "./responsive-overlay";
import { fittedStyle, MediaSurface } from "./media-surface";
import { Button } from "./button";
import { Icon } from "./icon";

function pauseOthers(player: HTMLVideoElement) {
  for (const other of player.ownerDocument.querySelectorAll<HTMLVideoElement>(
    "video[data-preview-player]",
  )) {
    if (other !== player && !other.paused) other.pause();
  }
}

function Transport({ player }: { player: HTMLVideoElement }) {
  const [, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const update = () => refresh((n) => n + 1);

    const events = [
      "timeupdate",
      "play",
      "pause",
      "volumechange",
      "durationchange",
    ];

    for (const name of events) player.addEventListener(name, update);

    return () => {
      for (const name of events) player.removeEventListener(name, update);
    };
  }, [player]);
  const duration = Number.isFinite(player.duration) ? player.duration : 0;

  return (
    <span className="absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] mx-auto flex max-w-xl items-center gap-2 rounded-full bg-black/75 px-3 text-white">
      <Button
        variant="ghost"
        onClick={() => {
          if (!player.paused) player.pause();
          else {
            setFailed(false);
            void player.play().catch(() => setFailed(true));
          }
        }}
      >
        {player.paused ? "Play" : "Pause"}
      </Button>
      <input
        type="range"
        min={0}
        max={duration}
        step="any"
        value={player.currentTime}
        className="min-w-0 flex-1"
        aria-label="Seek"
        onChange={(event) => {
          player.currentTime = event.currentTarget.valueAsNumber;
        }}
      />
      <Button
        variant="ghost"
        onClick={() => {
          player.muted = !player.muted;
        }}
      >
        {player.muted ? "Unmute" : "Mute"}
      </Button>
      {failed && <span role="alert">Playback failed.</span>}
    </span>
  );
}

type Preview = { height: number; player: HTMLVideoElement };

export function VideoPreview({
  controls,
  className,
  onError,
  onLoadedMetadata,
  ...props
}: ComponentPropsWithoutRef<"video">) {
  const tap = useRef<{ x: number; y: number } | null>(null);
  const panelRef = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ratio, setRatio] = useState(0);

  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );

  const close = useCallback(() => setPreview(null), []);
  const open = preview !== null;
  const label = props["aria-label"] || props.title || "Video";

  function expand(player: HTMLVideoElement) {
    if (open || player.closest("a[href]")) return;
    pauseOthers(player);
    player.focus({ preventScroll: true });
    setPreview({
      height: panelRef.current?.offsetHeight ?? player.offsetHeight,
      player,
    });

    if (player.readyState < 2 && !player.error) player.preload = "auto";
  }

  useLayoutEffect(() => {
    if (open) panelRef.current?.showPopover?.();
  }, [open]);
  useBrowserDimmingModal(open);
  usePersistentOverlayFocus({ open, panelRef, requestClose: close });

  return (
    <span
      className="block"
      style={preview ? { height: preview.height } : undefined}
    >
      <span
        ref={panelRef}
        popover={
          open && typeof HTMLElement.prototype.showPopover === "function"
            ? "manual"
            : undefined
        }
        data-no-secondary-panel-swipe=""
        data-no-sidebar-swipe=""
        data-media-viewer={open ? "" : undefined}
        role={open ? "dialog" : undefined}
        aria-label={open ? label + " preview" : undefined}
        aria-modal={open || undefined}
        tabIndex={open ? -1 : undefined}
        className={
          open
            ? "fixed inset-0 z-[100] m-0 h-dvh w-full max-h-none max-w-none overflow-hidden border-0 bg-black/95 p-0 text-white outline-none"
            : "flow-root"
        }
        onPointerDown={(event) => {
          if (open) event.stopPropagation();
        }}
        onFocus={(event) => {
          if (open) event.stopPropagation();
        }}
      >
        <MediaSurface active={open} kind="video" onClose={close}>
          {(view) => (
            <>
              <video
                {...props}
                data-preview-player=""
                className={open ? undefined : className}
                style={
                  open
                    ? {
                        ...fittedStyle(ratio, view),
                        borderRadius: 0,
                        margin: 0,
                      }
                    : props.style
                }
                controls={open ? view.scale === 1 : controls}
                playsInline
                tabIndex={0}
                aria-keyshortcuts="Enter"
                onPointerDown={(event) => {
                  tap.current = null;

                  if (open || event.pointerType !== "touch" || !event.isPrimary)
                    return;
                  const player = event.currentTarget;
                  const rect = player.getBoundingClientRect();
                  const controlsHeight = Math.min(48, player.clientHeight / 3);

                  if (
                    controls &&
                    rect.bottom - event.clientY <
                      (controlsHeight * rect.height) / player.clientHeight
                  )
                    return;
                  tap.current = { x: event.clientX, y: event.clientY };
                }}
                onPointerCancel={() => {
                  tap.current = null;
                }}
                onPointerUp={(event) => {
                  const start = tap.current;
                  tap.current = null;

                  if (
                    start &&
                    Math.hypot(
                      event.clientX - start.x,
                      event.clientY - start.y,
                    ) < 8
                  ) {
                    event.preventDefault();
                    expand(event.currentTarget);
                  }
                }}
                onClick={(event) => {
                  if (
                    open ||
                    event.altKey ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.currentTarget.closest("a[href]")
                  )
                    return;
                  event.preventDefault();
                  expand(event.currentTarget);
                }}
                onKeyDown={(event) => {
                  if (!open && event.key === "Enter") {
                    event.preventDefault();
                    expand(event.currentTarget);
                  }
                }}
                onPlay={(event) => pauseOthers(event.currentTarget)}
                onLoadedMetadata={(event) => {
                  const player = event.currentTarget;
                  setRatio(player.videoWidth / player.videoHeight);
                  onLoadedMetadata?.(event);
                }}
                onWaiting={() => setStatus("loading")}
                onLoadedData={() => setStatus("ready")}
                onCanPlay={() => setStatus("ready")}
                onError={(event) => {
                  setStatus("failed");
                  onError?.(event);
                }}
              />
              {open && status === "loading" && (
                <span
                  role="status"
                  className="pointer-events-none absolute text-white"
                >
                  Loading video…
                </span>
              )}
              {status === "failed" && !onError && (
                <span role="alert">Video could not load.</span>
              )}
              {preview && view.scale > 1 && (
                <Transport player={preview.player} />
              )}
            </>
          )}
        </MediaSurface>
        {open && (
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] size-11 rounded-full bg-black/45 text-white"
            aria-label="Close video preview"
            onClick={close}
          >
            <Icon name="X" aria-hidden="true" className="size-5" />
          </Button>
        )}
      </span>
    </span>
  );
}
