import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { fittedStyle, MediaSurface } from "./media-surface";

export function ZoomableImage({
  src,
  fullResolutionSrc,
  placeholderSrc,
  alt,
  onClose,
  checkerStyle,
}: {
  checkerStyle: CSSProperties;
  fullResolutionSrc?: string | null;
  placeholderSrc?: string | null;
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const thumbnail = useRef<HTMLImageElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [detail, setDetail] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ratio, setRatio] = useState(0);
  const target = detail && fullResolutionSrc ? fullResolutionSrc : src;
  const preview = loaded ?? placeholderSrc;
  const behind = preview && preview !== target ? preview : null;

  const ready = useCallback(
    (element: HTMLImageElement) => {
      setRatio(element.naturalWidth / element.naturalHeight);
      setLoaded(target);
    },
    [target],
  );

  useLayoutEffect(() => {
    const element = image.current;
    const small = thumbnail.current;

    if (element?.complete && element.naturalWidth) ready(element);
    else if (small?.complete && small.naturalWidth)
      setRatio(small.naturalWidth / small.naturalHeight);
  }, [ready]);

  return (
    <MediaSurface
      kind="image"
      onClose={onClose}
      onDetail={() => setDetail(true)}
    >
      {(view) => (
        <>
          {behind && (
            <img
              ref={thumbnail}
              aria-hidden="true"
              src={behind}
              alt=""
              draggable={false}
              decoding="sync"
              onLoad={(event) => {
                const img = event.currentTarget;
                setRatio(img.naturalWidth / img.naturalHeight);
              }}
              className="absolute"
              style={{ ...checkerStyle, ...fittedStyle(ratio, view) }}
            />
          )}
          <img
            ref={image}
            src={target}
            alt={alt}
            decoding="sync"
            draggable={false}
            onLoad={(event) => ready(event.currentTarget)}
            onError={() => setFailed(target)}
            className={behind ? "pointer-events-none opacity-0" : undefined}
            style={{ ...checkerStyle, ...fittedStyle(ratio, view) }}
          />
          {failed === target ? (
            <span
              className="absolute rounded bg-black/75 p-2 text-white"
              role="alert"
            >
              Image could not load.
            </span>
          ) : (
            !ratio && (
              <span
                className="pointer-events-none absolute text-white"
                aria-live="polite"
              >
                Loading image…
              </span>
            )
          )}
        </>
      )}
    </MediaSurface>
  );
}
