import { useEffect, useRef, useState } from "react";
import { experimental_ImagePreview as ImagePreview, useSdk } from "@omnyo/plugin-sdk/app";
import type { ProjectImage } from "../contract";

const imageLimit = 4 * 1024 * 1024;

export function imageBytesMatch(bytes: Uint8Array, mimeType: ProjectImage["mimeType"]): boolean {
  if (mimeType === "image/png")
    return (
      bytes.length >= 8 &&
      [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
    );

  if (mimeType === "image/jpeg")
    return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;

  return (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  );
}

type ImageState =
  | { kind: "idle"; key: string }
  | { kind: "loading"; key: string; attempt: number }
  | { kind: "loaded"; key: string; url: string }
  | { kind: "failed"; key: string; error: string; attempt: number };

export function ProjectImagePreview({ image, title }: { image: ProjectImage; title: string }) {
  const sdk = useSdk();
  const element = useRef<HTMLDivElement>(null);
  const activeUrl = useRef<string | null>(null);
  const key = `${image.projectId}:${image.path}:${image.mimeType}`;
  const [state, setState] = useState<ImageState>(() => ({ kind: "idle", key }));
  const current: ImageState = state.key === key ? state : { kind: "idle", key };

  const startLoad = () => {
    setState((previous) => {
      const scoped = previous.key === key ? previous : { kind: "idle" as const, key };

      if (scoped.kind === "idle") return { kind: "loading", key, attempt: 1 };

      if (scoped.kind === "failed") return { kind: "loading", key, attempt: scoped.attempt + 1 };

      return scoped;
    });
  };

  useEffect(() => {
    const target = element.current;

    if (target === null || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setState((previous) => {
          const scoped = previous.key === key ? previous : { kind: "idle" as const, key };

          return scoped.kind === "idle" ? { kind: "loading", key, attempt: 1 } : scoped;
        });
        observer.disconnect();
      }
    });

    observer.observe(target);

    return () => observer.disconnect();
  }, [key]);

  useEffect(() => {
    return () => {
      if (activeUrl.current !== null) {
        URL.revokeObjectURL(activeUrl.current);
        activeUrl.current = null;
      }
    };
  }, [key]);

  const loadingAttempt = current.kind === "loading" ? current.attempt : 0;

  useEffect(() => {
    if (loadingAttempt === 0) return;

    const controller = new AbortController();

    void sdk.projects.attachments
      .read({
        projectId: image.projectId,
        path: image.path,
        signal: controller.signal,
      })
      .then((attachment) => {
        if (controller.signal.aborted) return;

        if (attachment.sizeBytes > imageLimit || attachment.bytes.byteLength > imageLimit)
          throw new Error("The preview exceeds the 4 MB image limit.");

        if (
          attachment.mimeType.split(";")[0]?.trim() !== image.mimeType ||
          !imageBytesMatch(attachment.bytes, image.mimeType)
        )
          throw new Error("The attachment does not match its image format.");

        const url = URL.createObjectURL(
          new Blob([new Uint8Array(attachment.bytes)], { type: image.mimeType }),
        );

        if (activeUrl.current !== null) URL.revokeObjectURL(activeUrl.current);
        activeUrl.current = url;
        setState({ kind: "loaded", key, url });
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setState({
            kind: "failed",
            key,
            error: reason instanceof Error ? reason.message : "The image could not be loaded.",
            attempt: loadingAttempt,
          });
      });

    return () => {
      controller.abort();
    };
  }, [image.projectId, image.path, image.mimeType, key, loadingAttempt, sdk]);

  return (
    <div ref={element} className="min-w-0 space-y-1" data-glance-visual="">
      {image.role === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          {image.role === "before" ? "Before" : "Result"}
        </p>
      )}
      {current.kind === "loaded" ? (
        <ImagePreview
          src={current.url}
          alt={image.alt}
          title={title}
          mimeType={image.mimeType}
          className="max-h-64 max-w-full"
        />
      ) : current.kind === "failed" ? (
        <div role="alert" className="text-sm text-destructive-text">
          <p>{current.error}</p>
          <button type="button" className="underline" onClick={startLoad}>
            Retry image
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="text-sm underline"
          disabled={current.kind === "loading"}
          onClick={startLoad}
        >
          {current.kind === "loading" ? "Loading image…" : "View image"}
        </button>
      )}
    </div>
  );
}
