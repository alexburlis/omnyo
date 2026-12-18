import { ImageLightbox } from "@omnyo/shared-ui/image-lightbox";
import { memo, useEffect, useRef, useState } from "react";
import { observeResize } from "./observer-pool";
import { experimental_usePluginId } from "@omnyo/plugin-sdk/app";
import { mediaManifestSchema, type MediaManifest } from "../media-contract";
import { rememberResolvedManifest, useCanvasCache, type CanvasCache } from "./canvas-cache";

type MediaState =
  | { kind: "loading"; assetId: string; attempt: number }
  | { kind: "ready"; assetId: string; manifest: MediaManifest }
  | { kind: "failed"; assetId: string; attempt: number };

function initialMediaState(cache: CanvasCache, infoUrl: string, assetId: string): MediaState {
  const cached = cache.resolvedManifests.get(infoUrl);

  return cached !== undefined
    ? { kind: "ready", assetId, manifest: cached }
    : { kind: "loading", assetId, attempt: 0 };
}

function readManifest(cache: CanvasCache, url: string, retry: boolean): Promise<MediaManifest> {
  const { manifests, resolvedManifests } = cache;

  if (retry) {
    manifests.delete(url);
    resolvedManifests.delete(url);
  }

  const resolved = resolvedManifests.get(url);

  if (resolved !== undefined) return Promise.resolve(resolved);

  const known = manifests.get(url);

  if (known) return known;

  const pending = fetch(url).then(async (response) => {
    if (!response.ok) throw new Error("The image preview could not load.");

    const parsed = mediaManifestSchema.parse(await response.json());
    rememberResolvedManifest(cache, url, parsed);

    return parsed;
  });

  manifests.set(url, pending);

  while (manifests.size > 128) {
    const oldest = manifests.keys().next().value;

    if (oldest === undefined) break;
    manifests.delete(oldest);
  }

  void pending.catch(() => {
    if (manifests.get(url) === pending) manifests.delete(url);
  });

  return pending;
}

export const ResponsiveMedia = memo(function ResponsiveMedia({
  assetId,
  title,
  zoom,
  onReady,
}: {
  assetId: string;
  title: string;
  zoom: number;
  onReady?(assetId: string): void;
}) {
  const cache = useCanvasCache();
  const pluginId = experimental_usePluginId();
  const base = `/api/v1/plugins/${pluginId}/http`;
  const infoUrl = `${base}/asset-info?id=${assetId}`;
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const anchor = useRef<HTMLAnchorElement>(null);

  const [rawState, setRawState] = useState<MediaState>(() =>
    initialMediaState(cache, infoUrl, assetId),
  );

  const state: MediaState =
    rawState.assetId === assetId ? rawState : initialMediaState(cache, infoUrl, assetId);

  if (state !== rawState) setRawState(state);

  const [width, setWidth] = useState(640);
  const readyListener = useRef(onReady);
  readyListener.current = onReady;
  const attempt = state.kind === "loading" ? state.attempt : -1;

  useEffect(() => {
    if (state.kind === "ready") {
      readyListener.current?.(assetId);

      return;
    }

    if (attempt < 0) return;
    let current = true;

    void readManifest(cache, infoUrl, attempt > 0).then(
      (value) => {
        if (!current) return;
        setRawState({ kind: "ready", assetId, manifest: value });
        readyListener.current?.(assetId);
      },
      () => {
        if (!current) return;
        setRawState({ kind: "failed", assetId, attempt });
        readyListener.current?.(assetId);
      },
    );

    return () => {
      current = false;
    };
  }, [cache, assetId, infoUrl, attempt, state.kind]);

  const readyManifest = state.kind === "ready" ? state.manifest : null;

  useEffect(() => {
    const target = anchor.current;

    if (target === null || readyManifest === null) return;

    const measure = () => {
      if (target.clientWidth > 0) setWidth(target.clientWidth);
    };

    measure();

    return observeResize(target, measure);
  }, [readyManifest]);

  if (state.kind === "failed")
    return (
      <div role="alert">
        Image preview could not load.{" "}
        <button
          type="button"
          className="cnv-button"
          onClick={() => setRawState({ kind: "loading", assetId, attempt: state.attempt + 1 })}
        >
          Retry
        </button>
      </div>
    );

  if (state.kind !== "ready")
    return <div aria-label="Loading image" aria-busy="true" style={{ aspectRatio: "16 / 9" }} />;

  const manifest = state.manifest;

  const preview =
    manifest.variants.find((variant) => variant.width >= 1280) ?? manifest.variants[0];

  const targetWidth = Math.max(1, Math.round(width * zoom));

  return (
    <>
      <a
        ref={anchor}
        aria-haspopup="dialog"
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          setThumbnail(
            event.currentTarget.querySelector("img")?.currentSrc ||
              preview?.url ||
              manifest.originalUrl,
          );
        }}
        href={manifest.originalUrl}
        target="_blank"
        rel="noreferrer"
        style={{ display: "block", cursor: "zoom-in" }}
      >
        <img
          src={preview?.url ?? manifest.originalUrl}
          srcSet={
            manifest.variants.length > 0
              ? manifest.variants.map((variant) => `${variant.url} ${variant.width}w`).join(", ")
              : undefined
          }
          sizes={`${targetWidth}px`}
          width={manifest.width}
          height={manifest.height}
          alt={title}
          draggable={false}
          decoding="async"
          onError={() => setRawState({ kind: "failed", assetId, attempt: 0 })}
          style={{ width: "100%", height: "auto" }}
        />
      </a>
      <ImageLightbox
        imageSrc={thumbnail ? manifest.originalUrl : null}
        placeholderSrc={thumbnail}
        imageAlt={title}
        title={title}
        onClose={() => setThumbnail(null)}
      />
    </>
  );
});
